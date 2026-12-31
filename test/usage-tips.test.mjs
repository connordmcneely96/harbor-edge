import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeUsage, DAY_MS, TOP_LIMIT } from '../scripts/usage-tips.mjs';

test('empty file says no record', () => {
  const res = analyzeUsage([], { now: () => 1700000000000 });
  assert.equal(res.status, 'nothing_found');
  assert.equal(res.summary, 'No record.');
});

test('missing vs unreadable input are distinct', () => {
  assert.equal(analyzeUsage(null).status, 'not_on_record');
  assert.equal(analyzeUsage('bad-data').status, 'could_not_read');
});

test('runs with no numbers are listed as not known, never 0', () => {
  const res = analyzeUsage([{ agent: 'a', routine: 'r1', start: 1000, result: 'ok' }]);
  assert.equal(res.unknownNumbers, 1);
  assert.equal(res.heaviest[0].tokens, null);
  assert.equal(res.heaviest[0].tokensLabel, 'not known');
  assert.equal(res.heaviest[0].steps, null);
  assert.equal(res.heaviest[0].stepsLabel, 'not known');
});

test('six quiet days is not seven; seven quiet days is flagged with pause', () => {
  const base = Date.parse('2026-12-01T10:00:00Z');
  const six = Array.from({ length: 6 }, (_, i) => ({
    agent: 'a',
    routine: 'quiet',
    start: base + i * DAY_MS,
    result: 'nothing',
  }));
  assert.ok(!analyzeUsage(six).tips.some((t) => t.kind === 'idle_seven_days'));

  const seven = Array.from({ length: 7 }, (_, i) => ({
    agent: 'a',
    routine: 'quiet',
    start: base + i * DAY_MS,
    result: 'nothing',
    tokens: 100,
  }));
  const res = analyzeUsage(seven);
  const tip = res.tips.find((t) => t.kind === 'idle_seven_days');
  assert.ok(tip);
  assert.ok(/pause/i.test(tip.tip));
  assert.ok(!/delete/i.test(tip.tip));
});

test('a routine that found something once is not idle', () => {
  const base = Date.parse('2026-12-01T10:00:00Z');
  const runs = Array.from({ length: 7 }, (_, i) => ({
    agent: 'a',
    routine: 'checker',
    start: base + i * DAY_MS,
    result: i === 3 ? 'found 1 issue' : 'nothing',
  }));
  assert.ok(!analyzeUsage(runs).tips.some((t) => t.kind === 'idle_seven_days'));
});

test('heaviest is capped at five and detects unused tools, reread pages, restarts, and batching', () => {
  const runs = [
    ...Array.from({ length: 6 }, (_, i) => ({
      agent: 'a',
      routine: `r${i}`,
      start: 1000 + i,
      tokens: (i + 1) * 100,
      result: 'ok',
    })),
    { agent: 'a', routine: 'msg', start: 2000, trigger: 'message', result: 'ok', pages: ['https://x.test/p'], link: 'issue/1' },
    { agent: 'a', routine: 'msg', start: 2001, trigger: 'message', result: 'ok', pages: ['https://x.test/p'], link: 'issue/1' },
    { agent: 'a', routine: 'msg', start: 2002, trigger: 'message', result: 'ok', pages: ['https://x.test/p'] },
  ];
  const res = analyzeUsage(runs, { enabledTools: ['unused-tool'] });
  assert.equal(res.heaviest.length, TOP_LIMIT);
  assert.ok(res.tips.some((t) => t.kind === 'per_message_run'));
  assert.ok(res.tips.some((t) => t.kind === 'reread_same_page'));
  assert.ok(res.tips.some((t) => t.kind === 'restarted_job'));
  assert.ok(res.tips.some((t) => t.kind === 'unused_tool'));
});

test('review: not known is never idle, never a saving and never a total; text fits a phone', async () => {
  const { analyzeUsage, usageText } = await import('../scripts/usage-tips.mjs');
  const D = 86_400_000, day = (i, x) => ({ routine: 'r', start: i * D, tokens: 10, ...x });
  const kinds = (runs) => analyzeUsage(runs).tips.map((t) => t.kind);
  assert.deepEqual(kinds(Array.from({ length: 8 }, (_, i) => day(i, {}))), []);
  assert.ok(kinds(Array.from({ length: 7 }, (_, i) => day(i, { result: 'nothing' }))).includes('idle_seven_days'));
  assert.ok(!kinds([...Array.from({ length: 7 }, (_, i) => day(i, { result: 'nothing' })), day(9, { result: 'found one' })]).includes('idle_seven_days'));
  const part = analyzeUsage([day(0, { result: 'a' }), day(1, { tokens: undefined, result: 'b' })]);
  assert.equal(part.heaviest[0].tokensLabel, 'at least 10');
  const many = analyzeUsage(Array.from({ length: 60 }, (_, i) => ({ routine: 'r' + (i % 20), start: 0, steps: 50, result: 'x' })));
  assert.ok(usageText(many).split('\n').length <= 14);
});
