import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readSteps,
  judge,
  phoneList,
  findMissingCommands,
  evaluateBody,
  EXIT_GOOD,
  EXIT_MISSING_OR_THIN,
  EXIT_COULD_NOT_READ,
} from '../scripts/qa-steps.mjs';

test('good PR testing section passes', () => {
  const body = `## Summary
Fixes post scheduling.

## How to test
1. Open the calendar view and click Schedule -> confirm the modal opens with the selected date.
2. Enter a message and press Save -> verify the post appears in the queue and survives refresh.
`;
  const res = evaluateBody(body, { now: () => 1700000000000 });
  assert.equal(res.checkedAt, 1700000000000);
  assert.equal(res.judgment.verdict, 'good');
  assert.equal(res.exitCode, EXIT_GOOD);
  assert.equal(res.parsed.steps.length, 2);
});

test('empty template and placeholders count as none', () => {
  const body = `## Testing
- [ ]
- N/A
- TBD
- todo
<!-- describe how you tested -->
Describe how you tested this change.
`;
  const parsed = readSteps(body);
  assert.equal(parsed.steps.length, 0);
  const j = judge(parsed);
  assert.equal(j.verdict, 'none');
  assert.equal(j.exitCode, EXIT_MISSING_OR_THIN);
});

test('Testing philosophy is not a QA heading', () => {
  const body = `## Testing philosophy
1. Open the app -> expect joy.
`;
  const parsed = readSteps(body);
  assert.equal(parsed.status, 'nothing_found');
  assert.equal(parsed.heading, null);
});

test('steps inside a code block do not count', () => {
  const body = `## QA
\`\`\`md
1. Open the page -> verify it renders.
\`\`\`
`;
  const parsed = readSteps(body);
  assert.equal(parsed.steps.length, 0);
  assert.equal(judge(parsed).verdict, 'none');
});

test('one-line fix with thin step is flagged too_thin', () => {
  const body = `## Verification
1. Works locally.
`;
  const j = judge(readSteps(body));
  assert.equal(j.verdict, 'too_thin');
  assert.equal(j.exitCode, EXIT_MISSING_OR_THIN);
});

test('two QA headings uses the first and says so', () => {
  const body = `## QA
1. Open the inbox and click Refresh -> confirm new items appear.

## Testing
1. Should not replace the first section -> ignore.
`;
  const parsed = readSteps(body);
  assert.equal(parsed.duplicateHeading, true);
  assert.ok(parsed.note.includes('used the first'));
  assert.equal(parsed.steps.length, 1);
  assert.ok(parsed.steps[0].text.includes('Refresh'));
});

test('phoneList marks steps that need a computer', () => {
  const parsed = readSteps(`## How to verify
1. Open the app on your phone and tap Settings -> verify toggle saves.
2. Run npm run typecheck in terminal -> expect exit code 0.
`);
  const list = phoneList(parsed);
  const lines = list.split('\n');
  assert.ok(!lines[0].includes('[computer]'));
  assert.ok(lines[1].includes('[computer]'));
});

test('reports missing package.json scripts', () => {
  const parsed = readSteps(`## Test plan
1. Run npm run typecheck and npm run imaginary -> expect pass.
`);
  const res = findMissingCommands(parsed, { typecheck: 'tsc --noEmit' });
  assert.equal(res.status, 'checked');
  assert.deepEqual(res.missing, ['imaginary']);
  const noPkg = findMissingCommands(parsed, null);
  assert.equal(noPkg.status, 'not_on_record');
});

test('unreadable body gives exit code 2', () => {
  const res = evaluateBody(null);
  assert.equal(res.judgment.verdict, 'could_not_read');
  assert.equal(res.exitCode, EXIT_COULD_NOT_READ);
});

test('review: comments over lines, points under a step, longer fences, and flags', () => {
  assert.equal(judge(readSteps('## Testing\n<!--\n1. Open the page, it should show a list\n-->\n')).verdict, 'none');
  const p = readSteps('## QA\n1. Open the app\n   - Expected: the list shows\n2. Tap Save\n   It should say saved');
  assert.equal(p.steps.length, 2); assert.equal(judge(p).verdict, 'good');
  assert.equal(readSteps('## QA\n````\n```\n1. Open it, it should show\n```\n````\n').steps.length, 0);
  assert.equal(judge(readSteps('## QA\n- Verify all the tests pass')).verdict, 'too_thin');
  assert.deepEqual(findMissingCommands(['Run npm run -s typecheck. It passes', 'npm test', 'npm run nope.'], { typecheck: 'x' }).missing, ['nope', 'test']);
});
