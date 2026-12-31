// #491 (runway 26, part 1): five questions a week on what we saved.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildQuestions,
  grade,
  makeQuestion,
  MAX_PHONE_LINES,
  next,
  pickNotes,
  WEEK_MS,
  weekText,
  type SavedNote,
} from "../src/knowledge-quiz.ts";

const T0 = Date.UTC(2026, 11, 14, 12, 0, 0);

function sampleNotes(count: number): SavedNote[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `n-${i + 1}`,
    what: `Note ${i + 1}`,
    whatFor: `Purpose ${i + 1}`,
    keyFact: `alpha beta gamma ${i + 1}`,
    link: `https://example.test/n-${i + 1}`,
  }));
}

test("proof: a private note never reaches the other person", () => {
  const notes: SavedNote[] = [
    { id: "pub", what: "Shared", keyFact: "everyone reads this", link: "/pub" },
    { id: "priv", what: "Secret", keyFact: "only alice reads this", link: "/priv", private: true, owner: "alice" },
  ];
  const forBob = pickNotes(notes, {}, T0, "bob");
  assert.deepEqual(forBob.notes.map((n) => n.id), ["pub"]);
  assert.equal(forBob.skippedPrivateCount, 1);
  const forAlice = pickNotes(notes, {}, T0, "alice");
  assert.deepEqual(forAlice.notes.map((n) => n.id).sort(), ["priv", "pub"]);
});

test("proof: four notes give four questions and weekText stays <= 14 lines", () => {
  const picked = pickNotes(sampleNotes(4), {}, T0);
  assert.equal(picked.notes.length, 4);
  const { questions, skippedCount } = buildQuestions(picked.notes);
  assert.equal(questions.length, 4);
  assert.equal(skippedCount, 0);
  const text = weekText(questions);
  assert.match(text, /4 questions.*fewer than 5/i);
  assert.ok(text.split("\n").length <= MAX_PHONE_LINES);
});

test("proof: an empty answer is wrong, not can't tell", () => {
  const q = makeQuestion({ id: "q1", what: "Cache rule", keyFact: "revalidate every hour", link: "/q1" })!;
  const empty = grade(" ", q);
  assert.equal(empty.result, "wrong");
  assert.equal(empty.needsMark, false);
  const partial = grade("revalidate", q);
  assert.equal(partial.result, "can't tell");
  assert.equal(partial.needsMark, true);
  assert.equal(partial.answer, "revalidate every hour");
});

test("proof: asking twice in the same week gives the same five", () => {
  const notes = sampleNotes(8);
  const first = pickNotes(notes, {}, T0, "connor");
  assert.equal(first.notes.length, 5);
  const second = pickNotes(notes, first.history, T0 + 1000, "connor");
  assert.deepEqual(second.notes.map((n) => n.id), first.notes.map((n) => n.id));
});

test("proof: a note that was deleted is dropped and counted", () => {
  const notes: SavedNote[] = [
    ...sampleNotes(3),
    { id: "gone", what: "Old", keyFact: "deleted fact", deleted: true },
  ];
  const picked = pickNotes(notes, {}, T0);
  assert.equal(picked.deletedCount, 1);
  assert.equal(picked.notes.some((n) => n.id === "gone"), false);
});

test("next schedule: wrong 1w, right 2w -> 4w -> 8w, never same note two weeks in a row", () => {
  let h = {};
  const r1 = next(h, "n-1", "right", T0);
  assert.equal(r1.intervalWeeks, 2);
  h = r1.history;
  const r2 = next(h, "n-1", "right", T0 + 2 * WEEK_MS);
  assert.equal(r2.intervalWeeks, 4);
  h = r2.history;
  const r3 = next(h, "n-1", "right", T0 + 6 * WEEK_MS);
  assert.equal(r3.intervalWeeks, 8);
  h = r3.history;
  const rWrong = next(h, "n-1", "wrong", T0 + 14 * WEEK_MS);
  assert.equal(rWrong.intervalWeeks, 1);

  const nextWeek = pickNotes(sampleNotes(2), next({}, "n-1", "wrong", T0).history, T0 + WEEK_MS);
  assert.deepEqual(nextWeek.notes.map((n) => n.id), ["n-2"]);
  assert.equal(nextWeek.skippedRecentCount, 1);
});

test("break cases: empty input, bad input, incomplete note, odd characters", () => {
  assert.equal(pickNotes(null, {}, T0).status, "could not read");
  assert.equal(pickNotes([], {}, T0).status, "nothing found");
  assert.equal(pickNotes(sampleNotes(1), {}, NaN).status, "could not read");
  assert.equal(makeQuestion({ id: "bare", what: "Only title" }), null);
  const odd = makeQuestion({ id: "odd\n1‮", what: "Title\nLine", keyFact: "fact‮ value" });
  assert.ok(odd);
  assert.doesNotMatch(odd.noteId, /[\n‮]/);
});

// Review of #534.
import * as quiz from "../src/knowledge-quiz.ts";
test("review: a right answer rests until its date, then comes back", () => {
  const T = Date.UTC(2026, 11, 27, 12), notes = [{ id: "a", what: "A", keyFact: "Harbor runs on Cloudflare" }];
  const h1 = quiz.next({}, notes[0]!, "right", T).history, h2 = quiz.next(h1, notes[0]!, "right", T + 2 * quiz.WEEK_MS).history; // now four weeks
  const at = (w: number) => quiz.pickNotes(notes, h2, T + w * quiz.WEEK_MS).notes.length;
  assert.deepEqual([at(3), at(4), at(5), at(6)], [0, 0, 0, 1]);
});
test("review: a wrong number or a lost 'not' is never graded right; words outside a to z count", () => {
  const q = quiz.makeQuestion({ id: "a", what: "Limit", keyFact: "The free plan does not allow more than 5 builds each day" })!;
  assert.equal(quiz.grade("free plan does not allow more than 5 builds each day", q).result, "right");
  assert.equal(quiz.grade("free plan does not allow more than 50 builds each day", q).result, "can't tell");
  assert.equal(quiz.grade("free plan does allow more than 5 builds each day", q).result, "can't tell");
  assert.ok(quiz.makeQuestion({ id: "b", what: "Ж", keyFact: "Гавань открыта" }));
});
