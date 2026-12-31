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

import { mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { run } from '../scripts/rounds.mjs';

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


const dir = () => mkdtempSync(join(tmpdir(), 'rounds-'));
const NOW = () => 1700000000000;
const add = (f, round, extra = []) => run(['add', f, '--json', JSON.stringify(round), ...extra], { now: NOW });

test('start, add, brief round trip; start never overwrites', () => {
  const f = join(dir(), 'log.md');
  assert.equal(run(['start', f]).code, 0);
  assert.equal(run(['start', f]).code, 5);
  assert.equal(add(f, { workedOn: 'a', next: 'b' }).code, 0);
  const b = run(['brief', f]);
  assert.equal(b.code, 0);
  assert.match(b.out, /Latest round #1: a/);
});

test('three answers stay three: missing file, empty log, damaged log', () => {
  const d = dir();
  assert.equal(run(['brief', join(d, 'none.md')]).code, 3);
  const empty = join(d, 'e.md');
  writeFileSync(empty, '');
  assert.equal(run(['brief', empty]).code, 4);
  assert.equal(run(['best', empty]).code, 4);
  const bad = join(d, 'bad.md');
  writeFileSync(bad, '<!-- ROUND_START -->\n```json\n{oops');
  assert.equal(run(['brief', bad]).code, 2);
  assert.equal(run(['brief', d]).code, 2); // a directory could not be read, is not "missing"
});

test('damaged log is never touched by add', () => {
  const f = join(dir(), 'bad.md');
  const junk = '# x\n<!-- ROUND_START -->\n```json\n{oops\n';
  writeFileSync(f, junk);
  const r = add(f, { workedOn: 'a' });
  assert.equal(r.code, 2);
  assert.equal(readFileSync(f, 'utf8'), junk);
});

test('two agents adding at once: the second is told to read again', () => {
  const f = join(dir(), 'log.md');
  run(['start', f]);
  add(f, { workedOn: 'one' });
  // both read 1 round, both add with --expect 1
  assert.equal(add(f, { workedOn: 'A' }, ['--expect', '1']).code, 0);
  const second = add(f, { workedOn: 'B' }, ['--expect', '1']);
  assert.equal(second.code, 5);
  assert.match(second.out, /read again|brief again/i);
  assert.equal(parseLedger(readFileSync(f, 'utf8')).rounds.length, 2);
});

test('real parallel processes never damage the log or leave temp files', async () => {
  const d = dir();
  const f = join(d, 'log.md');
  run(['start', f]);
  const script = new URL('../scripts/rounds.mjs', import.meta.url).pathname;
  const codes = await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((res) => {
    const p = spawn(process.execPath, [script, 'add', f, '--json', JSON.stringify({ workedOn: `w${i}` })]);
    p.on('close', res);
  })));
  const ok = codes.filter((c) => c === 0).length;
  assert.ok(ok >= 1);
  assert.ok(codes.every((c) => c === 0 || c === 5));
  const p = parseLedger(readFileSync(f, 'utf8'));
  assert.equal(p.status, 'ok');
  assert.equal(p.rounds.length, ok);
  assert.deepEqual(readdirSync(d), ['log.md']);
});

test('a note with a code fence and an end mark stays whole', () => {
  const f = join(dir(), 'log.md');
  run(['start', f]);
  const note = 'keep this ```js\nx\n``` and <!-- ROUND_END --> and <!-- ROUND_START --> as is';
  assert.equal(add(f, { workedOn: 'w', feedback: [{ text: note }] }).code, 0);
  assert.equal(add(f, { workedOn: 'w2' }).code, 0);
  const p = parseLedger(readFileSync(f, 'utf8'));
  assert.equal(p.status, 'ok');
  assert.equal(p.rounds[0].feedback[0].text, note);
});

test('close-note closes only an exact, known note and needs proof', () => {
  const f = join(dir(), 'log.md');
  run(['start', f]);
  add(f, { workedOn: 'w', feedback: [{ text: 'make it blue' }] });
  assert.match(run(['brief', f]).out, /Open feedback: make it blue/);
  assert.equal(run(['close-note', f, 'make it red', '--proof', 'x'], { now: NOW }).code, 4);
  assert.equal(run(['close-note', f, 'make it blue'], { now: NOW }).code, 64);
  assert.equal(run(['close-note', f, 'make it blue', '--proof', 'screenshot'], { now: NOW }).code, 0);
  assert.doesNotMatch(run(['brief', f]).out, /Open feedback/);
});

test('empty input, bad json, bad expect add nothing', () => {
  const f = join(dir(), 'log.md');
  run(['start', f]);
  assert.equal(run(['add', f], { stdin: '  ', now: NOW }).code, 64);
  assert.equal(run(['add', f, '--json', '{nope'], { now: NOW }).code, 64);
  assert.equal(run(['add', f, '--json', '[]'], { now: NOW }).code, 64);
  assert.equal(add(f, {}, ['--expect', 'x']).code, 64);
  assert.equal(run(['frob', f]).code, 64);
  assert.equal(run(['add']).code, 64);
  assert.equal(parseLedger(readFileSync(f, 'utf8')).status, 'nothing_found');
});

test('stdin works through the real command; a name with odd characters', () => {
  const d = join(dir(), 'sp ace', 'ünï "q" $x.md');
  const script = new URL('../scripts/rounds.mjs', import.meta.url).pathname;
  assert.equal(spawnSync(process.execPath, [script, 'start', d]).status, 0);
  const r = spawnSync(process.execPath, [script, 'add', d], { input: JSON.stringify({ workedOn: 'ñ 🚢', next: 'go' }) });
  assert.equal(r.status, 0, String(r.stderr));
  assert.match(spawnSync(process.execPath, [script, 'brief', d]).stdout.toString(), /ñ 🚢/);
});

test('a lock left behind is reported, the log stays as it was', () => {
  const f = join(dir(), 'log.md');
  run(['start', f]);
  writeFileSync(`${f}.lock`, '');
  const before = readFileSync(f, 'utf8');
  assert.equal(add(f, { workedOn: 'a' }).code, 5);
  assert.equal(readFileSync(f, 'utf8'), before);
  assert.ok(existsSync(`${f}.lock`));
});

test('the clock is read once, here: pure part gets the time passed in', () => {
  const f = join(dir(), 'log.md');
  run(['start', f]);
  let calls = 0;
  run(['add', f, '--json', '{"workedOn":"a"}'], { now: () => (calls++, 42) });
  assert.equal(calls, 1);
  assert.equal(parseLedger(readFileSync(f, 'utf8')).rounds[0].at, 42);
});

test('correction keeps raw and corrected; bad numbers stay null, never 0; decisions and not-checked show', () => {
  const r = addRound('', { workedOn: 'w', correction: { raw: 70, estimate: 80 }, decisions: ['used A\nnot B', ' '], notChecked: ['phone'] }, 1);
  assert.deepEqual(r.round.correction, { raw: 70, estimate: 80, corrected: 80 });
  assert.deepEqual(r.round.decisions, ['used A not B']);
  const bad = addRound('', { workedOn: 'w', correction: { raw: 'x', estimate: NaN } }, 1);
  assert.equal(bad.round.correction, null);
  const part = addRound('', { workedOn: 'w', correction: { raw: 70 } }, 1);
  assert.deepEqual(part.round.correction, { raw: 70, estimate: null, corrected: null });
  const b = brief(r.text);
  assert.match(b, /Correction: ours 70, person's estimate 80, corrected 80/);
  assert.match(b, /Decided without asking \(1\): used A not B/);
  assert.match(b, /Not checked: phone/);
  assert.match(brief(part.text), /estimate not on record/);
});

test('brief from 200 rounds with many notes and long text is still at most 14 lines', () => {
  let text = '';
  for (let i = 0; i < 200; i++) {
    text = addRound(text, {
      workedOn: `w${i}\nmore`, next: 'n\nm', notChecked: ['a\nb'], decisions: ['d\ne'],
      correction: { raw: 1, estimate: 2 }, checkerScores: [50 + (i % 40), 51 + (i % 40)],
      feedback: [{ text: `note ${i}\nline two` }, { text: `note ${i}\nline two` }], commit: `c${i}`,
    }, i).text;
  }
  const out = brief(text);
  assert.ok(out.split('\n').length <= 14, out);
  assert.match(out.split('\n')[0], /^Open feedback: note 0 \/ line two/);
});
