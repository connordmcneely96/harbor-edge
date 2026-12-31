import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planChecks,
  run,
  EXIT_OK,
  EXIT_COULD_NOT_RUN,
  EXIT_FIX_NOW,
  MAX_OUTPUT_LINES,
} from '../scripts/after-edit.mjs';

test('empty input returns zero checks and passes cleanly', async () => {
  const plan = planChecks([], { existingTests: [], now: () => 1700000000000 });
  assert.equal(plan.checks.length, 0);
  assert.equal(plan.skipped.length, 0);
  assert.equal(plan.plannedAt, 1700000000000);
  const res = await run(plan, async () => {
    throw new Error('should not be called');
  });
  assert.equal(res.exitCode, EXIT_OK);
  assert.equal(res.status, 'nothing_to_check');
});

test('broken JSON gives exit code 2 with line number', async () => {
  const plan = planChecks(
    [{ path: 'config/bad.json', content: '{\n "a": 1,\n "b": \n}' }],
    { existingTests: [] },
  );
  const res = await run(plan, async () => ({ exitCode: 0 }));
  assert.equal(res.exitCode, EXIT_FIX_NOW);
  assert.equal(res.file, 'config/bad.json');
  assert.ok(typeof res.line === 'number' && res.line >= 1);
  assert.ok(res.output[0].includes('Invalid JSON'));
});

test('unreadable JSON gives exit code 1 (could not run)', async () => {
  const plan = planChecks(
    [{ path: 'config/unreadable.json', readError: 'EACCES' }],
    { existingTests: [] },
  );
  const res = await run(plan, async () => ({ exitCode: 0 }));
  assert.equal(res.exitCode, EXIT_COULD_NOT_RUN);
  assert.equal(res.status, 'could_not_run');
  assert.ok(res.output[0].includes('Could not read'));
});

test('missing tool gives exit code 1, never 0', async () => {
  const plan = planChecks(['scripts/tool.sh'], { existingTests: [] });
  const res = await run(plan, async () => {
    const err = new Error('spawn bash ENOENT');
    err.code = 'ENOENT';
    throw err;
  });
  assert.equal(res.exitCode, EXIT_COULD_NOT_RUN);
  assert.equal(res.status, 'could_not_run');
  assert.ok(res.output[0].includes('Missing tool'));
});

test('files with spaces and quotes in their names use array args safely', async () => {
  const oddName = `scripts/my 'odd' "file" name.mjs`;
  const plan = planChecks([oddName], { existingTests: [] });
  assert.equal(plan.checks.length, 1);
  assert.deepEqual(plan.checks[0].args, ['--check', oddName]);
  const res = await run(plan, async (check) => {
    assert.deepEqual(check.args, ['--check', oddName]);
    return { exitCode: 0, stdout: '' };
  });
  assert.equal(res.exitCode, EXIT_OK);
});

test('no matching test says so, and distinguishes not_on_record from nothing_found', () => {
  const planWithIndex = planChecks(['scripts/alpha.mjs'], { existingTests: ['test/other.test.mjs'] });
  assert.ok(planWithIndex.notes.some((n) => n.includes('No matching test found for scripts/alpha.mjs')));
  const planWithoutIndex = planChecks(['scripts/alpha.mjs'], {});
  assert.ok(planWithoutIndex.notes.some((n) => n.includes('Test index not on record for scripts/alpha.mjs')));
});

test('deleted, renamed, and outside-repo files are left out and reported', () => {
  const plan = planChecks([
    { path: 'scripts/gone.mjs', status: 'deleted' },
    { path: 'scripts/moved.mjs', status: 'renamed', renamedFrom: 'scripts/old.mjs' },
    '../outside.mjs',
    '/etc/passwd',
  ], { root: '/repo', existingTests: [] });
  assert.equal(plan.checks.length, 0);
  assert.equal(plan.skipped.length, 4);
  assert.deepEqual(
    plan.skipped.map((s) => s.reason),
    ['deleted', 'renamed', 'outside_repo', 'outside_repo'],
  );
});

test('stops at first real failure and caps output at 20 lines', async () => {
  const plan = planChecks(['scripts/a.mjs', 'scripts/b.mjs'], { existingTests: [] });
  const called = [];
  const longErr = Array.from({ length: 40 }, (_, i) => `scripts/a.mjs:${i + 1}: error line ${i + 1}`).join('\n');
  const res = await run(plan, async (check) => {
    called.push(check.file);
    return { exitCode: 1, stderr: longErr };
  });
  assert.deepEqual(called, ['scripts/a.mjs']);
  assert.equal(res.exitCode, EXIT_FIX_NOW);
  assert.equal(res.file, 'scripts/a.mjs');
  assert.equal(res.line, 1);
  assert.equal(res.output.length, MAX_OUTPUT_LINES);
});

test('duplicate events for the same file only plan the check once', () => {
  const plan = planChecks(['src/a.ts', 'src/a.ts', 'src/b.ts'], { existingTests: [] });
  assert.equal(plan.checks.filter((c) => c.kind === 'typecheck').length, 1);
});

test('missing runner returns exit code 1 when checks are planned', async () => {
  const plan = planChecks(['scripts/a.mjs'], { existingTests: [] });
  const res = await run(plan, null);
  assert.equal(res.exitCode, EXIT_COULD_NOT_RUN);
});

test('review: a failing test that says "not found" is a failure, an unreadable list is not fine, and nothing checked is said', async () => {
  const { planChecks, run } = await import('../scripts/after-edit.mjs');
  const plan = planChecks(['src/a.ts'], { files: ['test/a.test.ts'] });
  assert.ok(plan.checks.find((c) => c.kind === 'test-file').args.includes('./test/hooks.mjs'));
  assert.equal((await run(plan, () => ({ exitCode: 1, stderr: 'AssertionError: user not found' }))).exitCode, 2);
  assert.equal((await run(planChecks(null), () => ({ exitCode: 0 }))).exitCode, 1);
  assert.equal((await run(planChecks([]), () => ({ exitCode: 0 }))).status, 'nothing_to_check');
  assert.equal(planChecks(['-e.mjs']).checks[0].args[1], './-e.mjs');
});
