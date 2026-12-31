import test from 'node:test';
import assert from 'node:assert/strict';
import {
  faults,
  runOne,
  report,
  MIN_COUNTED_FOR_SCORE,
} from '../scripts/planted-faults.mjs';

test('empty input produces no faults and nothing_found report', () => {
  assert.deepEqual(faults(''), []);
  assert.equal(report([]).status, 'nothing_found');
  assert.equal(report(null).status, 'not_on_record');
});

test('comments and strings are never changed', () => {
  const src = [
    '// if (a === b) return true;',
    '/* x <= 10 */',
    'const msg = "true === false && !ok";',
    'const tpl = `a > 5`;',
  ].join('\n');
  assert.deepEqual(faults(src), []);
});

test('test that checks nothing catches none; source stays byte for byte identical', async () => {
  const src = 'export function ok(x) {\n  if (x >= 10) return true;\n  return false;\n}\n';
  const snapshot = src;
  const list = faults(src, { file: 'ok.js', max: 6 });
  assert.ok(list.length > 0);
  const results = [];
  for (const f of list) {
    results.push(await runOne(f, async () => ({ exitCode: 0 })));
  }
  assert.equal(src, snapshot);
  const rep = report(results);
  assert.equal(rep.caught, 0);
  assert.equal(rep.notCaught, list.length);
  assert.equal(rep.score, null);
});

test('good test catches all six faults', async () => {
  const src = [
    'export function check(x, flag) {',
    '  if (x >= 10) return true;',
    '  if (!flag) return false;',
    '  return [1, 2];',
    '}',
  ].join('\n');
  const list = faults(src, { file: 'check.js', max: 6 });
  assert.equal(list.length, 6);
  const results = [];
  for (const f of list) {
    results.push(await runOne(f, async () => ({ exitCode: 1 })));
  }
  const rep = report(results);
  assert.equal(rep.caught, 6);
  assert.equal(rep.notCaught, 0);
});

test('fault that loops forever is stopped and marked did_not_count, never caught', async () => {
  const src = 'export const a = 1 === 1;\n';
  const [f] = faults(src, { file: 'loop.js', max: 1 });
  const res = await runOne(
    f,
    async () => new Promise(() => {}),
    { timeoutMs: 30 },
  );
  assert.equal(res.status, 'did_not_count');
  assert.equal(res.reason, 'timed_out');
});

test('score is computed only when at least 10 faults counted', () => {
  const mk = (status, i) => ({
    status,
    fault: { file: 'a.js', line: i + 1, before: 'a', after: 'b' },
  });
  const nine = Array.from({ length: MIN_COUNTED_FOR_SCORE - 1 }, (_, i) => mk('caught', i));
  assert.equal(report(nine).score, null);
  const ten = Array.from({ length: MIN_COUNTED_FOR_SCORE }, (_, i) => mk(i === 0 ? 'not_caught' : 'caught', i));
  const rep = report(ten);
  assert.equal(rep.score, 0.9);
  // not_caught appears first in report text.
  assert.ok(rep.text.split('\n')[1].startsWith('[not_caught]'));
});

test('missing target text returns did_not_count', async () => {
  const res = await runOne(
    { originalSource: 'hello', start: 0, end: 5, before: 'world', after: 'x', mutatedSource: 'x' },
    async () => ({ exitCode: 1 }),
  );
  assert.equal(res.status, 'did_not_count');
  assert.equal(res.reason, 'target_missing');
});

test('review: a test that is red from the start catches nothing, a quote in a pattern hides no code, and a stuck run is told to stop', async () => {
  const { faults, runAll, runOne } = await import('../scripts/planted-faults.mjs');
  assert.equal((await runAll('const a = 1 > 2;', async () => ({ exitCode: 1 }))).status, 'could_not_run');
  const ok = await runAll('const a = 1 > 2;', async (s) => ({ exitCode: s === 'const a = 1 > 2;' ? 0 : 1 }));
  assert.ok(ok.status === 'ok' && ok.results.length && ok.results.every((r) => r.status === 'caught'));
  const src = 'const r = /[\'"]/;\nconst ok = a === b;\n';
  assert.ok(faults(src).some((f) => f.before === '===' && f.line === 2));
  let told = false;
  const r = await runOne(faults(src)[0], (_s, o) => new Promise(() => o.signal.addEventListener('abort', () => { told = true; })), { timeoutMs: 20 });
  assert.equal(r.reason, 'timed_out');
  assert.equal(told, true);
});
