// Runway 156, part 1: questions for a person, asked together.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addAsk, asksPerMerge, batch, batchText, markSent, readAnswers, type Ask, type AskInput, type Rules } from "../src/ask-batch.ts";

const CT = "America/Chicago";
const at = (h: number, m = 0) => Date.UTC(2026, 11, 29, h + 6, m); // winter: UTC-6
const rules = (o: Partial<Rules> = {}): Rules => ({ tz: CT, sendTimes: [9 * 60, 17 * 60], nearMs: 3_600_000, ...o });
const mk = (q: string, o: Partial<AskInput> = {}): AskInput => ({ by: "grok", question: q, answers: ["yes", "no"], suggested: 0, why: "safer", ...o });
function build(...xs: AskInput[]): Ask[] {
  let list: Ask[] = [];
  for (const x of xs) { const r = addAsk(list, x); assert.equal(r.ok, true); list = r.list; }
  return list;
}
const ids = (m: Ask[][]) => m.map((x) => x.map((a) => a.question));

describe("addAsk", () => {
  test("two agents, one question, one ask with both names", () => {
    const list = build(mk("Ship it?", { by: "Grok", stuck: ["a"] }), mk("  ship IT ?? ", { by: "gemini", stuck: ["b"], stopsWork: true, deadline: 50 }), mk("Ship it?", { by: "GROK", deadline: 20 }));
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].by, ["Grok", "gemini"]);
    assert.deepEqual(list[0].stuck, ["a", "b"]);
    assert.equal(list[0].stopsWork, true);
    assert.equal(list[0].deadline, 20);
  });
  test("does not change the list it was given", () => {
    const a = build(mk("One?")); const copy = JSON.parse(JSON.stringify(a));
    addAsk(a, mk("One?", { by: "x" })); addAsk(a, mk("Two?"));
    assert.deepEqual(a, copy);
  });
  test("bad asks are refused with a reason, and the list is kept", () => {
    const base = build(mk("Keep?"));
    const bads: Partial<AskInput>[] = [{ answers: ["only"] }, { answers: ["a", "b", "c", "d", "e"] }, { answers: ["a", ""] }, { answers: ["a", "A"] }, { suggested: 2 }, { suggested: -1 }, { suggested: 0.5 }, { why: " " }, { by: "" }, { question: "?!" }, { deadline: NaN }, { stuck: "x" as never }, { stopsWork: "yes" as never }];
    for (const b of bads) { const r = addAsk(base, mk("Other?", b)); assert.equal(r.ok, false, JSON.stringify(b)); assert.equal(r.list.length, 1); }
    assert.equal(addAsk(base, null as never).ok, false);
  });
  test("two to four answers are fine; odd characters stay", () => {
    for (const n of [2, 3, 4]) assert.equal(addAsk([], mk("Q" + n, { answers: ["a", "b", "c", "d"].slice(0, n) })).ok, true);
    const r = addAsk([], mk("Café ☕ \"quoted\" <b>?\n2. forged", { by: "ünï\ncode 🚀" })); assert.equal(r.ok, true);
    assert.doesNotMatch(batchText(r.list), /\n2\. forged/);
  });
});

describe("batch", () => {
  test("an empty list sends nothing", () => {
    const r = batch([], at(12), rules()); assert.ok(r.ok && !r.messages.length && !r.held.length && !r.waiting.length);
  });
  test("stops-work and near-deadline asks go alone at once, others wait for the set time", () => {
    const list = build(mk("calm?"), mk("blocked?", { stopsWork: true }), mk("soon?", { deadline: at(12, 30) }), mk("later?", { deadline: at(20) }));
    const r = batch(list, at(12), rules({ lastBatchAt: at(9, 5) }));
    assert.ok(r.ok);
    assert.deepEqual(ids(r.messages), [["soon?"], ["blocked?"]]);
    assert.deepEqual(r.waiting.map((a) => a.question), ["calm?", "later?"]);
  });
  test("a deadline exactly at the edge is near; one millisecond past it is not; an overdue one is", () => {
    const list = build(mk("edge?", { deadline: at(13) }), mk("past edge?", { deadline: at(13) + 1 }), mk("overdue?", { deadline: at(11) }));
    const r = batch(list, at(12), rules({ lastBatchAt: at(9, 5) })); assert.ok(r.ok);
    assert.deepEqual(ids(r.messages), [["overdue?"], ["edge?"]]);
    assert.deepEqual(r.waiting.map((a) => a.question), ["past edge?"]);
  });
  test("at the set time the rest go together, most stuck first; the seventh waits and is counted", () => {
    const list = build(...Array.from({ length: 7 }, (_, i) => mk(`q${i}?`, { stuck: Array.from({ length: i }, (_, j) => `w${j}`) })));
    const r = batch(list, at(9, 1), rules()); assert.ok(r.ok);
    assert.equal(r.messages.length, 1);
    assert.deepEqual(r.messages[0].map((a) => a.question), ["q6?", "q5?", "q4?", "q3?", "q2?", "q1?"]);
    assert.equal(r.waiting.length, 1); assert.equal(r.waiting[0].question, "q0?");
  });
  test("once sent for this set time, the rest wait for the next; a restart sends nothing twice", () => {
    const list = build(mk("a?"), mk("b?"));
    const first = batch(list, at(9, 1), rules()); assert.ok(first.ok && first.messages.length === 1);
    const sent = markSent(list, first.ok ? first.messages[0].map((a) => a.id) : [], at(9, 1));
    const again = batch(sent, at(9, 2), rules({ lastBatchAt: at(9, 1) })); assert.ok(again.ok && !again.messages.length && !again.waiting.length);
    const more = addAsk(sent, mk("c?")).list;
    const hold = batch(more, at(12), rules({ lastBatchAt: at(9, 1) })); assert.ok(hold.ok && !hold.messages.length && hold.waiting.length === 1);
    const next = batch(more, at(17), rules({ lastBatchAt: at(9, 1) })); assert.ok(next.ok && ids(next.messages).join() === "c?");
    const edge = batch(more, at(16, 59), rules({ lastBatchAt: at(9, 1) })); assert.ok(edge.ok && !edge.messages.length);
  });
  test("before the first set time of the day, the evening one from yesterday still counts if nothing went out", () => {
    const list = build(mk("a?"));
    const r = batch(list, at(8), rules()); assert.ok(r.ok && r.messages.length === 1);
    const done = batch(list, at(8), rules({ lastBatchAt: at(-5) /* yesterday 19:00 */ })); assert.ok(done.ok && !done.messages.length);
  });
  test("quiet hours hold everything except urgent, across midnight too", () => {
    const list = build(mk("calm?"), mk("blocked?", { stopsWork: true }), mk("fire?", { stuck: ["x"] }));
    const q = { from: 22 * 60, to: 7 * 60 };
    const r = batch(list, at(23), rules({ quiet: q, urgent: (a) => a.question === "fire?" })); assert.ok(r.ok);
    assert.equal(r.quiet, true);
    assert.deepEqual(ids(r.messages), [["fire?"]]);
    assert.deepEqual(r.held.map((a) => a.question), ["calm?", "blocked?"]);
    const edgeIn = batch(list, at(22), rules({ quiet: q })); assert.ok(edgeIn.ok && edgeIn.quiet && !edgeIn.messages.length);
    const edgeOut = batch(list, at(7), rules({ quiet: q })); assert.ok(edgeOut.ok && !edgeOut.quiet && edgeOut.messages.length >= 1);
    const day = batch(list, at(12), rules({ quiet: { from: 9 * 60, to: 17 * 60 } })); assert.ok(day.ok && day.quiet);
  });
  test("bad rules are an error, never an empty send", () => {
    const list = build(mk("a?"));
    for (const bad of [rules({ tz: "Mars/Base" }), rules({ tz: "" }), rules({ sendTimes: [] }), rules({ sendTimes: [1440] }), rules({ quiet: { from: 5, to: 5 } }), rules({ nearMs: -1 }), rules({ nearMs: NaN }), rules({ lastBatchAt: NaN })]) assert.equal(batch(list, at(12), bad).ok, false);
    assert.equal(batch(list, NaN, rules()).ok, false);
  });
  test("two asks at the same moment keep their order", () => {
    const r = batch(build(mk("x?", { stopsWork: true }), mk("y?", { stopsWork: true })), at(12), rules()); assert.ok(r.ok);
    assert.deepEqual(ids(r.messages), [["x?"], ["y?"]]);
  });
});

describe("batchText and readAnswers", () => {
  const asks = build(mk("First?", { answers: ["red", "blue"], suggested: 1, why: "cheaper" }), mk("Second?", { answers: ["on", "off", "auto"] }), mk("Third?"));
  test("numbered questions, lettered answers, suggestion and why shown", () => {
    const t = batchText(asks);
    assert.match(t, /^1\. First\?\n {3}a\) red\n {3}b\) blue \(suggested: cheaper\)/);
    assert.match(t, /\n\n2\. Second\?/); assert.match(t, /c\) auto/); assert.equal(batchText([]), "");
  });
  test('"1b, 2a" is read', () => {
    const r = readAnswers("1b, 2a", asks);
    assert.deepEqual(r.readings, [{ id: asks[0].id, state: "answered", choice: 1, letter: "b" }, { id: asks[1].id, state: "answered", choice: 0, letter: "a" }, { id: asks[2].id, state: "no answer" }]);
    assert.deepEqual(readAnswers("1B 2.c and 3)a", asks).readings.map((x) => x.state), ["answered", "answered", "answered"]);
  });
  test('"yes" to three questions is not understood', () => {
    for (const t of ["yes", "yes yes yes", "ok!"]) assert.deepEqual(readAnswers(t, asks).readings.map((x) => x.state), ["not understood", "not understood", "not understood"]);
  });
  test("unclear parts are never guessed", () => {
    const s = (t: unknown) => readAnswers(t, asks).readings.map((x) => x.state);
    assert.deepEqual(s("1b 2d"), ["answered", "not understood", "no answer"]); // no fourth answer on ask 2
    assert.deepEqual(s("1a 1b"), ["not understood", "no answer", "no answer"]);
    assert.deepEqual(s("1a 1a"), ["answered", "no answer", "no answer"]);
    assert.deepEqual(s("1b 2"), ["answered", "not understood", "no answer"]);
    assert.deepEqual(s("1bb"), ["not understood", "no answer", "no answer"]);
    assert.deepEqual(s("1b maybe"), ["answered", "not understood", "not understood"]);
    assert.deepEqual(s("9a"), ["no answer", "no answer", "no answer"]); assert.deepEqual(readAnswers("9a", asks).unread, ["9"]);
    for (const bad of [null, undefined, 5, {}]) assert.deepEqual(s(bad), ["not understood", "not understood", "not understood"]);
  });
  test("an empty reply is no answer, not not-understood", () => {
    assert.deepEqual(readAnswers("   ", asks).readings.map((x) => x.state), ["no answer", "no answer", "no answer"]);
    assert.deepEqual(readAnswers("1a", []).readings, []);
  });
});

describe("asksPerMerge", () => {
  const sent = markSent(build(mk("a?"), mk("b?"), mk("c?"), mk("d?")), build(mk("a?"), mk("b?"), mk("c?")).map((a) => a.id), at(9));
  test("asks per merged pull request", () => { assert.equal(asksPerMerge(sent, 3), 1); assert.equal(asksPerMerge(sent, 6), 0.5); assert.equal(asksPerMerge([], 4), 0); });
  test("no merges is a word, unreadable input is another, never 0", () => {
    assert.equal(asksPerMerge(sent, 0), "no merges yet"); assert.equal(asksPerMerge([], 0), "no merges yet");
    for (const m of [-1, 1.5, NaN, Infinity, "3", null, undefined]) assert.equal(asksPerMerge(sent, m), "could not read");
    assert.equal(asksPerMerge(null, 3), "could not read");
  });
});
