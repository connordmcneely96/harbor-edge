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

  // A right answer is not asked two weeks running (it rests until its date); a wrong one comes back in a week (fault fixed in part 2).
  const nextWeek = pickNotes(sampleNotes(2), next({}, "n-1", "right", T0).history, T0 + WEEK_MS);
  assert.deepEqual(nextWeek.notes.map((n) => n.id), ["n-2"]);
  assert.equal(nextWeek.skippedRecentCount, 1);
  const back = pickNotes(sampleNotes(2), next({}, "n-1", "wrong", T0).history, T0 + WEEK_MS);
  assert.deepEqual(back.notes.map((n) => n.id), ["n-2", "n-1"]); // never asked first, then the wrong one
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

// ── #616 (runway 26, part 2): the quiz on its own, with a store, rows and a post passed in ──
import { centralSunday, notesFromRows, quizCommand, runQuiz, sundayPost, SUNDAY_LINE, type ItemRow, type QuizDeps, type QuizStore, type QuizWho } from "../src/knowledge-quiz.ts";

const mem = (m = new Map<string, unknown>()): QuizStore & { m: Map<string, unknown> } => ({ m, get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v) });
const card = (i: number, extra: Partial<ItemRow> = {}): ItemRow => ({
  id: `c${i}`, url: `https://example.test/c${i}`, title: `T${i}`, status: "posted", origin_space: null,
  card: JSON.stringify({ title: `Card ${i}`, summary: "a long summary that is never asked", insights: [`Rule ${i}: keep alpha${i} below limit${i} always`] }), ...extra,
});
const who = (id: string, o: Partial<QuizWho> = {}): QuizWho => ({ id, agent: false, admin: true, spaceId: "team", spacePrivate: false, ...o });
const deps = (rows: ItemRow[] | null | (() => Promise<ItemRow[] | null>), store = mem(), now = T0): QuizDeps => ({ store, now, rows: typeof rows === "function" ? rows : async () => rows });
const cards = (n: number) => Array.from({ length: n }, (_, i) => card(i + 1));

test("quiz: start asks one question at a time from an insight, never the summary", async () => {
  const r = await runQuiz(deps(cards(6)), who("a"), { op: "start" }, "e1");
  assert.match(r, /5 questions this week/);
  assert.match(r, /Question 1 of 5: What is the key fact in "Card 1"\?/);
  assert.doesNotMatch(r, /summary|Question 2/);
});

test("proof: two people answering at once don't mix, and one person's repeated event counts once", async () => {
  const store = mem(), d = deps(cards(6), store);
  await Promise.all([runQuiz(d, who("a"), { op: "start" }, "s1"), runQuiz(d, who("b"), { op: "start" }, "s2")]);
  const ans = "Rule 1: keep alpha1 below limit1 always";
  const [ra, rb, ra2] = await Promise.all([
    runQuiz(d, who("a"), { op: "answer", text: ans }, "x1"),
    runQuiz(d, who("b"), { op: "answer", text: "no idea" }, "x2"),
    runQuiz(d, who("a"), { op: "answer", text: ans }, "x1"), // redelivered
  ]);
  assert.match(ra, /^Right\./); assert.match(rb, /^Not quite/); assert.equal(ra2, ra);
  const sa = JSON.parse(store.m.get("quiz:sess:a") as string), sb = JSON.parse(store.m.get("quiz:sess:b") as string);
  assert.deepEqual([sa.right, sa.wrong, sa.idx], [1, 0, 1]);
  assert.deepEqual([sb.right, sb.wrong, sb.idx], [0, 1, 1]);
});

test("proof: asking twice in a week gives the same five, even after a restart", async () => {
  const store = mem(), first = await runQuiz(deps(cards(9), store), who("a"), { op: "start" }, "1");
  const again = await runQuiz(deps(cards(9), mem(new Map(store.m))), who("a"), { op: "start" }, "2"); // a fresh process with the saved record
  assert.match(again, /Still going \(0 of 5 done\)/);
  assert.equal(again.split("\n").pop(), first.split("\n").pop());
  const hist = JSON.parse(store.m.get("quiz:hist:a") as string);
  assert.equal(Object.values(hist.weeklyPicks)[0]!.length, 5);
  // Even with the session lost and a new card saved that would sort first, the kept five are the five.
  const kept = new Map(store.m); kept.delete("quiz:sess:a");
  const third = await runQuiz(deps([card(0), ...cards(9)], mem(kept)), who("a"), { op: "start" }, "3");
  assert.equal(third.split("\n").slice(-2)[0], first.split("\n").slice(-2)[0]);
});

test("proof: a note deleted mid-week is dropped and counted; all deleted ends the week", async () => {
  const store = mem();
  await runQuiz(deps(cards(2), store), who("a"), { op: "start" }, "1");
  const r = await runQuiz(deps([card(1, { status: "deleted" }), card(2)], store), who("a"), { op: "answer", text: "x" }, "2");
  assert.match(r, /Not quite.*That's the week: 0 right, 1 wrong\..*1 note was dropped/s);
  assert.match(await runQuiz(deps([card(1, { status: "deleted" })], mem()), who("z"), { op: "start" }, "3"), /Nothing found.*1 deleted/);
});

test("proof: an agent can't take the quiz, and nothing is stored", async () => {
  const store = mem();
  for (const c of [{ op: "start" }, { op: "answer", text: "x" }, { op: "weekly", on: true }] as const) assert.match(await runQuiz(deps(cards(3), store), who("bot", { agent: true }), c), /can't take it/);
  assert.equal(store.m.size, 0);
});

test("proof: the Sunday post goes out once, whatever races or restarts", async () => {
  const store = mem(), sun = Date.UTC(2026, 11, 27, 17, 0), posts: string[] = []; // Sun 27 Dec 11:00 Central
  assert.equal(await sundayPost({ store, now: sun, post: async (l) => void posts.push(l), lost: () => false }), "off");
  await runQuiz(deps(cards(1), store), who("a"), { op: "weekly", on: true });
  const go = (s = store, now = sun) => sundayPost({ store: s, now, post: async (l) => { await new Promise((r) => setTimeout(r, 5)); posts.push(l); }, lost: () => false });
  const out = await Promise.all([go(), go(), go()]);
  assert.deepEqual(out.sort(), ["already", "already", "posted"]);
  assert.equal(await go(mem(new Map(store.m))), "already"); // restart
  assert.equal(await go(store, sun + 3 * 3600_000), "already");
  assert.deepEqual(posts, [SUNDAY_LINE]);
  assert.equal(await go(store, sun + 7 * 86_400_000), "posted"); // next Sunday
});

test("clock edges: Sunday is Texas's, from 10:00, in winter and summer", () => {
  assert.equal(centralSunday(Date.UTC(2026, 11, 27, 15, 59, 59)), null); // 09:59:59 CST
  assert.equal(centralSunday(Date.UTC(2026, 11, 27, 16, 0, 0)), "2026-12-27");
  assert.equal(centralSunday(Date.UTC(2026, 11, 28, 5, 59, 59)), "2026-12-27"); // 23:59:59 CST still Sunday
  assert.equal(centralSunday(Date.UTC(2026, 11, 28, 6, 0, 0)), null); // Monday
  assert.equal(centralSunday(Date.UTC(2026, 5, 28, 15, 0, 0)), "2026-06-28"); // 10:00 CDT
  assert.equal(centralSunday(Date.UTC(2026, 5, 28, 14, 59, 59)), null);
  assert.equal(centralSunday(NaN), null);
});

test("a failed Sunday post gives the day back; a lost answer keeps it; a throw never escapes", async () => {
  const store = mem(), sun = Date.UTC(2026, 11, 27, 17), on = mem(new Map([["quiz:weekly", true]]));
  const boom = async () => { throw new Error("down"); };
  assert.equal(await sundayPost({ store: on, now: sun, post: boom, lost: () => false }), "failed");
  assert.equal(await sundayPost({ store: on, now: sun, post: async () => {}, lost: () => false }), "posted");
  assert.equal(await sundayPost({ store: mem(new Map([["quiz:weekly", true]])), now: sun, post: boom, lost: () => true }), "failed");
  assert.equal(await sundayPost({ store: { get: boom, put: boom }, now: sun, post: boom, lost: () => false }), "failed");
  void store;
});

test("three answers: could not read, nothing found, and none are never the same", async () => {
  assert.match(await runQuiz(deps(null), who("a"), { op: "start" }), /Could not read the saved cards.*not the same as having none/);
  assert.match(await runQuiz(deps([]), who("a"), { op: "start" }), /^Nothing found/);
  assert.match(await runQuiz(deps(async () => { throw new Error("db down"); }), who("a"), { op: "start" }), /Could not read or save/);
  assert.match(await runQuiz(deps([card(1, { card: "{not json" })]), who("a"), { op: "start" }), /1 card could not be read/);
  assert.match(await runQuiz(deps([]), who("a"), { op: "weekly", on: null }), /off/);
  assert.match(await runQuiz({ ...deps([]), store: { get: async () => { throw new Error("x"); }, put: async () => {} } }, who("a"), { op: "weekly", on: null }), /Could not read or save/);
});

test("too little in a note is skipped and said; empty input is not graded", async () => {
  const thin = card(9, { card: JSON.stringify({ title: "Thin", summary: "only a summary", insights: [] }) });
  const r = await runQuiz(deps([card(1), thin]), who("a"), { op: "start" });
  assert.match(r, /1 question this week\. 1 note skipped: not enough in it/);
  const st = mem();
  await runQuiz(deps([card(1)], st), who("a"), { op: "start" });
  assert.match(await runQuiz(deps([card(1)], st), who("a"), { op: "answer", text: "  " }), /Say your answer/);
  assert.equal(JSON.parse(st.m.get("quiz:sess:a") as string).idx, 0); // not counted
  assert.match(await runQuiz(deps([card(1)], mem()), who("q"), { op: "answer", text: "x" }), /No question is waiting/);
});

test("can't tell shows the answer, the person decides, then the link; wrong comes back in a week", async () => {
  const store = mem(), d = deps([card(1), card(2)], store);
  await runQuiz(d, who("a"), { op: "start" }, "1");
  const t = await runQuiz(d, who("a"), { op: "answer", text: "can't tell" }, "2");
  assert.match(t, /Answer: Rule 1.*\nSource: https:\/\/example.test\/c1\nYou decide/);
  assert.match(await runQuiz(d, who("a"), { op: "mark", result: "wrong" }, "3"), /Marked wrong\. It comes back in a week\.\nSource: https:\/\/example.test\/c1/);
  assert.match(await runQuiz(d, who("a"), { op: "mark", result: "right" }, "4"), /Nothing is waiting to be marked/);
  const h = JSON.parse(store.m.get("quiz:hist:a") as string);
  assert.equal(h.entries.c1.lastResult, "wrong");
  assert.equal(h.entries.c1.dueAt - h.entries.c1.lastAskedAt, WEEK_MS);
});

test("proof: a private card is asked only to its owner, in their own private Space", async () => {
  const rows = [card(1), card(2, { origin_space: "alice-space" })];
  const ask = async (id: string, o: Partial<QuizWho>) => runQuiz(deps(rows), who(id, o), { op: "start" });
  assert.match(await ask("alice", { spaceId: "alice-space", spacePrivate: true }), /2 questions/);
  assert.match(await ask("bob", { spaceId: "bob-space", spacePrivate: true }), /1 question this week.*1 private/s);
  assert.match(await ask("alice", { spaceId: "team", spacePrivate: false }), /1 question this week/); // shared Space: never
  assert.match(await ask("alice", { spaceId: "alice-space", spacePrivate: null }), /1 question this week/); // can't tell: treated as shared
  // never into a shared Sunday line
  assert.doesNotMatch(SUNDAY_LINE, /Card|example/);
});

test("odd names: a note called __proto__ and control characters keep their own record", async () => {
  const bidi = String.fromCharCode(0x202e), store = mem(), r = [card(1, { id: "__proto__" }), card(2, { id: `x${bidi}\n1` })], me = who(`we${bidi}ird/`);
  await runQuiz(deps(r, store), me, { op: "start" });
  const a = await runQuiz(deps(r, store), me, { op: "answer", text: "Rule 1: keep alpha1 below limit1 always" });
  assert.match(a, /^Right\./);
  const hist = JSON.parse(store.m.get("quiz:hist:weird/") as string);
  assert.ok(Object.prototype.hasOwnProperty.call(hist.entries, "__proto__")); // kept, not lost to the prototype
});

test("fault fixed: weeks start Sunday, so a Wednesday evening is the same week as Thursday, and Sunday's post means a new five", () => {
  const a = pickNotes(sampleNotes(3), {}, Date.UTC(2026, 11, 23, 23), "r"); // Wed 23 Dec 23:00 UTC
  const b = pickNotes(sampleNotes(3), a.history, Date.UTC(2026, 11, 24, 1), "r"); // Thu 01:00 UTC
  assert.equal(a.weekId, b.weekId);
  assert.notEqual(pickNotes([], {}, Date.UTC(2026, 11, 27, 0)).weekId, pickNotes([], {}, Date.UTC(2026, 11, 26, 23)).weekId);
});

test("parsing: quiz commands", () => {
  assert.deepEqual(quizCommand("quiz"), { op: "start" });
  assert.deepEqual(quizCommand("answer: revalidate hourly"), { op: "answer", text: "revalidate hourly" });
  assert.deepEqual(quizCommand("Can't tell"), { op: "answer", text: "can't tell" });
  assert.deepEqual(quizCommand("quiz weekly on"), { op: "weekly", on: true });
  assert.equal(quizCommand("quiz me about trains"), null);
  assert.equal(quizCommand(""), null);
  assert.equal(notesFromRows([{ id: "" }, { id: "k", card: null }], who("a")).unreadable, 1);
});
test("review: a record that can't be read stops the quiz and is not wiped", async () => {
  const m = new Map<string, unknown>([["quiz:hist:p1", "{broken"]]);
  const d = { store: { get: async (k: string) => m.get(k), put: async (k: string, v: unknown) => void m.set(k, v) }, now: Date.UTC(2026, 11, 30), rows: async () => [] };
  assert.match(await runQuiz(d, { id: "p1", agent: false, admin: false, spaceId: "S", spacePrivate: false }, { op: "start" }), /Could not read or save/);
  assert.equal(m.get("quiz:hist:p1"), "{broken");
});
