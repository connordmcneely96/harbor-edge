import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addRound,
  median,
  best,
  brief,
  parseLedger,
  MAX_BRIEF_LINES,
} from '../scripts/rounds-ledger.mjs';

test('two checkers 60 and 90 ask for a third', () => {
  const m = median([60, 90]);
  assert.equal(m.status, 'disagree');
  assert.equal(m.needMore, true);
  assert.equal(m.spread, 30);
});

test('one checker is not a median', () => {
  const m = median([85]);
  assert.equal(m.status, 'not_enough_checkers');
  assert.equal(m.value, null);
  assert.equal(m.needMore, true);
});

test('builder self-score is excluded from median and best', () => {
  const m = median([
    { role: 'builder', score: 100 },
    { role: 'checker', score: 70 },
  ]);
  assert.equal(m.status, 'not_enough_checkers');
  const r1 = addRound('', {
    workedOn: 'round 1', why: 'baseline', changed: ['a.js'], commit: 'abc111',
    builderScore: 100, checkerScores: [60, 65], next: 'improve',
  }, 1700000000000);
  const r2 = addRound(r1.text, {
    workedOn: 'round 2', why: 'polish', changed: ['a.js'], commit: 'def222',
    builderScore: 50, checkerScores: [80, 84], next: 'ship',
  }, 1700000001000);
  const b = best(r2.text);
  assert.equal(b.commit, 'def222');
  assert.equal(b.bestScore, 82);
});

test('damaged ledger is not overwritten', () => {
  const damaged = '<!-- ROUND_START -->\n```json\n{ broken\n```\n<!-- ROUND_END -->\n';
  const res = addRound(damaged, { workedOn: 'new' }, 1700000000000);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'could_not_read');
  assert.equal(res.text, damaged);
});

test('person note stays open in brief until a proof is linked, in exact words', () => {
  const exactWords = 'Button overlaps text on small phone screen.';
  const r1 = addRound('', {
    workedOn: 'layout', why: 'mobile', changed: ['ui.css'], commit: '111',
    checkerScores: [70, 72], feedback: [{ text: exactWords, proof: null }], next: 'fix overlap',
  }, 1);
  const b1 = brief(r1.text);
  assert.ok(b1.split('\n')[0].includes(exactWords));
  assert.ok(b1.split('\n').length <= MAX_BRIEF_LINES);

  const r2 = addRound('', {
    workedOn: 'layout', why: 'mobile', changed: ['ui.css'], commit: '222',
    checkerScores: [80, 82], feedback: [{ text: exactWords, proof: 'screenshot-mobile.png' }],
    next: 'done',
  }, 2);
  const b2 = brief(r2.text);
  assert.ok(!b2.includes(exactWords));
});

test('regression recommends go back or fix first', () => {
  const r1 = addRound('', { workedOn: 'good', commit: 'aaa', checkerScores: [88, 90] }, 1);
  const r2 = addRound(r1.text, { workedOn: 'worse', commit: 'bbb', checkerScores: [60, 62] }, 2);
  const b = best(r2.text);
  assert.equal(b.commit, 'aaa');
  assert.equal(b.recommendation, 'go back or fix first');
});

test('empty vs missing vs damaged are distinct states', () => {
  assert.equal(parseLedger('').status, 'nothing_found');
  assert.equal(parseLedger(null).status, 'not_on_record');
  assert.equal(parseLedger('garbage').status, 'could_not_read');
});

test('review: odd words, repeats, a third checker and many notes', () => {
  const add = (t, r) => { const x = addRound(t, r, 1); assert.ok(x.ok, x.error); return x.text; };
  let t = add('', { workedOn: 'a <!-- ROUND_END --> ``` b', round: 7, checkerScores: [80, 82], feedback: [{ text: 'make it\nbigger' }], measurements: [{ label: 'x', value: 1, source: 'measured' }] });
  assert.equal(parseLedger(t).rounds[0].workedOn, 'a <!-- ROUND_END --> ``` b');
  assert.equal(parseLedger(t).rounds[0].round, 1);
  assert.equal(parseLedger(t).rounds[0].measurements[0].source, 'by_eye');
  assert.equal(median([{ by: 'A', score: 90 }, { by: 'a', score: 91 }]).status, 'not_enough_checkers');
  assert.equal(median([{ score: 900 }, { score: 90 }]).status, 'not_enough_checkers');
  assert.deepEqual([median([60, 90, 80]).status, median([60, 90, 80]).value], ['ok', 80]);
  t = add(t, { workedOn: 'c', checkerScores: [60, 99] });
  assert.equal(best(t).best.round, 1);
  assert.match(brief(t), /^Open feedback: make it \/ bigger/);
  t = add(t, { workedOn: 'd', next: 'ship', feedback: [{ text: 'make it\nbigger', proof: 'https://x.y/1' }] });
  assert.ok(!brief(t).includes('Open feedback'));
  t = add(t, { workedOn: 'e', next: 'ship it', feedback: Array.from({ length: 30 }, (_, i) => ({ text: `note ${i}` })) });
  assert.equal(brief(t).split('\n').length, MAX_BRIEF_LINES); assert.match(brief(t), /Next: ship it/);
  assert.equal(parseLedger(t.replace('"round": 2', '"round": 9')).status, 'could_not_read');
  assert.equal(parseLedger(t + '# tail').status, 'could_not_read');
});
