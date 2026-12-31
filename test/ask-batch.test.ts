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
  test("part 2 fix: a deadline past the Date range is refused, so batchText cannot throw", () => {
    assert.equal(addAsk([], mk("far?", { deadline: 1e20 })).ok, false);
    assert.equal(addAsk([], mk("edge?", { deadline: 8.64e15 })).ok, true);
    assert.doesNotThrow(() => batchText(build(mk("edge?", { deadline: 8.64e15 }))));
  });
});

// ───────────────────────── Part 2 ─────────────────────────
import { DatabaseSync } from "node:sqlite";
import { askBlocked, askRate, ensureAsks, fileAndSend, fileAsk, hearAskReply, offerOf, sendDue, slotKey, type AskPorts, type Source } from "../src/ask-batch.ts";
import type { AttemptSql } from "../src/attempts.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
const mem = () => { const sql = wrap(new DatabaseSync(":memory:")); ensureAsks(sql); return sql; };
const ports = (over: Partial<AskPorts> = {}, people: Record<string, boolean | null> = { ann: true, bot: false }) => {
  const posts: { space: string; root: string | null; body: string }[] = [], pings: { title: string; body: string; alone: boolean; private: boolean }[] = [];
  const p: AskPorts = {
    post: async (space, root, body) => { posts.push({ space, root, body }); return `m${posts.length}`; },
    ping: async (x) => { pings.push(x); },
    teamSpace: async () => "T",
    isPerson: async (id) => (id in people ? people[id]! : null),
    ...over,
  };
  return { p, posts, pings };
};
const OFFER = (q: string, extra = "") => `${q} a) yes b) no (suggested: b because it is safer)${extra}`;
const origin = (space: string, root: string, priv = false): Source => ({ space, root, private: priv });
const reply = (body: string, o: Record<string, unknown> = {}) => ({ messageId: "r" + Math.random(), authorId: "ann", body, spaceId: "T", threadRootId: "m1", ...o });
const stateOf = (sql: AttemptSql, q = "") => sql.exec("SELECT id, state, sent_at FROM asks ORDER BY rowid").toArray().filter((r) => String(r.id).includes(q));

describe("offerOf: only a question that really has answers", () => {
  test("lettered answers with a suggestion and its reason are read; stop-all-work and a deadline too", () => {
    const o = offerOf("Which key? a) old b) new c) none (suggested: b because it is shorter) stops all work. Deadline: 2026-12-31T12:00:00Z")!;
    assert.deepEqual([o.question, o.answers, o.suggested, o.why, o.stopsWork, o.deadline], ["Which key?", ["old", "new", "none"], 1, "because it is shorter", true, Date.UTC(2026, 11, 31, 12)]);
  });
  test("free words, no suggestion, out-of-order or empty letters are null, never guessed", () => {
    for (const t of ["Which key should I use?", "Which key? a) old b) new", "Which key? b) old a) new (suggested: a because x)", "Which key? a) only (suggested: a because x)", "Which key? a) old b) (suggested: a because x)", "Which key? a) old b) new (suggested: c because x)", "Which key? a) old b) new (suggested: a)", "", null, 5, {}]) assert.equal(offerOf(t), null, String(t));
  });
});

describe("part 2: sending", () => {
  test("free words keep their own ping: nothing is stored, nothing is made up", async () => {
    const sql = mem(), { p, posts, pings } = ports();
    assert.equal(await askBlocked(sql, p, origin("s", "r"), { by: "Grok", task: "t", question: "Which key should I use?" }, at(9)), false);
    assert.deepEqual([stateOf(sql).length, posts.length, pings.length], [0, 0, 0]);
  });
  test("a calm question waits for 8:00, 12:00 or 17:00 and then goes once, with one ping", async () => {
    const sql = mem(), { p, posts, pings } = ports();
    assert.equal(await askBlocked(sql, p, origin("s", "r"), { by: "Grok", task: "t", question: OFFER("Ship it?") }, at(9, 40)), true);
    assert.equal(posts.length, 0);
    await sendDue(sql, p, at(10)); assert.equal(posts.length, 0);
    await sendDue(sql, p, at(11, 59)); assert.equal(posts.length, 0);
    await sendDue(sql, p, at(12)); assert.equal(posts.length, 1);
    assert.deepEqual([posts[0].space, posts[0].root], ["T", null]);
    assert.match(posts[0].body, /1\. Ship it\?/); assert.equal(pings.length, 1); assert.equal(pings[0].alone, false);
    await sendDue(sql, p, at(12, 5)); await sendDue(sql, p, at(17)); assert.equal(posts.length, 1);
  });
  test("the grace edge: 12:30 still sends, 12:31 waits for 17:00", async () => {
    const a = mem(), pa = ports(); await askBlocked(a, pa.p, origin("s", "r"), { by: "g", task: "", question: OFFER("Q?") }, at(8));
    await sendDue(a, pa.p, at(12, 30)); assert.equal(pa.posts.length, 1);
    const b = mem(), pb = ports(); await askBlocked(b, pb.p, origin("s", "r"), { by: "g", task: "", question: OFFER("Q?") }, at(8));
    await sendDue(b, pb.p, at(12, 31)); assert.equal(pb.posts.length, 0); await sendDue(b, pb.p, at(17, 1)); assert.equal(pb.posts.length, 1);
  });
  test("one that stops all work, or is due within two hours, rings at once and alone; 2 h + 1 ms does not", async () => {
    const sql = mem(), { p, posts, pings } = ports();
    await askBlocked(sql, p, origin("s", "1"), { by: "g", task: "", question: OFFER("Stuck?", " It stops all work.") }, at(10, 17));
    await askBlocked(sql, p, origin("s", "2"), { by: "g", task: "", question: OFFER("Soon?", " Deadline: 2026-12-29T14:17:00Z") }, at(10, 17)); // 10:17 CST = 16:17Z; deadline 14:17Z is past
    assert.equal(posts.length, 2); assert.ok(pings.every((x) => x.alone));
    const edge = at(10, 17) + 2 * 3_600_000, ok = fileAsk(sql, origin("s", "3"), { ...mk("Edge?"), deadline: edge }, at(10, 17)), late = fileAsk(sql, origin("s", "4"), { ...mk("Late?"), deadline: edge + 1 }, at(10, 17));
    assert.ok(ok.ok && late.ok); await sendDue(sql, ports().p, at(10, 17), { aloneOnly: true });
    const sent = stateOf(sql).map((r) => [String(r.id), r.sent_at !== null]);
    assert.deepEqual(sent, [["stuck", true], ["soon", true], ["edge", true], ["late", false]]);
  });
  test("at most six in the set-time message; the seventh goes at the next time", async () => {
    const sql = mem(), { p, posts } = ports();
    for (let i = 0; i < 7; i++) await askBlocked(sql, p, origin("s", "r" + i), { by: "g", task: "", question: OFFER(`Question number ${i}?`) }, at(9));
    await sendDue(sql, p, at(12)); assert.equal(posts.length, 1); assert.equal((posts[0].body.match(/^\d\. /gm) ?? []).length, 6); assert.match(posts[0].body, /1 more wait/);
    await sendDue(sql, p, at(17)); assert.equal(posts.length, 2); assert.match(posts[1].body, /^[^\n]*\(1\)/);
  });
  test("two agents asking one question make one line", async () => {
    const sql = mem(), { p, posts } = ports();
    await askBlocked(sql, p, origin("s", "1"), { by: "Grok", task: "a", question: OFFER("Ship it?") }, at(9));
    await askBlocked(sql, p, origin("s", "2"), { by: "Gemini", task: "b", question: OFFER("  SHIP it?? ") }, at(9));
    await sendDue(sql, p, at(12)); assert.equal(posts.length, 1);
    assert.equal((posts[0].body.match(/^\d\. /gm) ?? []).length, 1);
    assert.match(posts[0].body, /Stuck until answered: a; b/);
    assert.equal(sql_origins(sql), 2);
  });
  test("the same time slot after a restart sends once, even when the last-sent time was lost", async () => {
    const sql = mem(), one = ports(); await askBlocked(sql, one.p, origin("s", "1"), { by: "g", task: "", question: OFFER("First?") }, at(9));
    await sendDue(sql, one.p, at(12)); assert.equal(one.posts.length, 1);
    await askBlocked(sql, one.p, origin("s", "2"), { by: "g", task: "", question: OFFER("Second?") }, at(12, 10));
    const again = ports(); await sendDue(sql, again.p, at(12, 15)); assert.equal(again.posts.length, 0); // remembered
    sql.exec("DELETE FROM ask_meta WHERE k LIKE 'last:%'"); await sendDue(sql, again.p, at(12, 20)); assert.equal(again.posts.length, 0); // forgotten: the slot claim still holds
    await sendDue(sql, again.p, at(17, 2)); assert.equal(again.posts.length, 1); assert.match(again.posts[0].body, /Second\?/);
  });
  test("two events at once send one message", async () => {
    const sql = mem(), { p, posts } = ports({ teamSpace: async () => { await Promise.resolve(); return "T"; } });
    await askBlocked(sql, p, origin("s", "1"), { by: "g", task: "", question: OFFER("Q?") }, at(9));
    await Promise.all([sendDue(sql, p, at(12)), sendDue(sql, p, at(12)), sendDue(sql, p, at(12, 1))]); assert.equal(posts.length, 1);
    const s2 = mem(), q = ports({ teamSpace: async () => { await Promise.resolve(); return "T"; } });
    await Promise.all([askBlocked(s2, q.p, origin("s", "1"), { by: "a", task: "", question: OFFER("Hot?", " stops all work") }, at(9)), askBlocked(s2, q.p, origin("s", "2"), { by: "b", task: "", question: OFFER("Hot?", " stops all work") }, at(9))]);
    assert.equal(q.posts.length, 1);
  });
  test("a post that fails leaves the ask unsent for the next tick; a ping that fails never undoes a post", async () => {
    const sql = mem(); let n = 0; const flaky = ports({ post: async () => { if (n++ === 0) throw new Error("down"); return "m9"; } });
    await askBlocked(sql, flaky.p, origin("s", "1"), { by: "g", task: "", question: OFFER("Q?") }, at(9));
    await sendDue(sql, flaky.p, at(12)); assert.equal(stateOf(sql)[0].sent_at, null);
    await sendDue(sql, flaky.p, at(12, 5)); assert.notEqual(stateOf(sql)[0].sent_at, null);
    const s2 = mem(), deaf = ports({ ping: async () => { throw new Error("no phone"); } });
    await askBlocked(s2, deaf.p, origin("s", "1"), { by: "g", task: "", question: OFFER("Hot?", " stops all work") }, at(9));
    assert.equal(deaf.posts.length, 1); assert.notEqual(stateOf(s2)[0].sent_at, null);
  });
  test("a broken table or database never throws to the caller", async () => {
    const dead: AttemptSql = { exec: () => { throw new Error("disk"); } }, { p } = ports();
    assert.equal(fileAsk(dead, origin("s", "r"), mk("Q?"), at(9)).ok, false);
    assert.equal(await askBlocked(dead, p, origin("s", "r"), { by: "g", task: "", question: OFFER("Q?") }, at(9)), false);
    assert.ok("error" in (await sendDue(dead, p, at(12))));
    assert.equal(await hearAskReply(dead, reply("1a"), p, at(12)), "failed");
    assert.equal(askRate(dead, 3, at(12)), "could not read");
  });
  test("odd characters: no @, no secrets, no markup reach the message", async () => {
    const sql = mem(), { p, posts } = ports();
    await askBlocked(sql, p, origin("s", "r"), { by: "@claude 🚀\n\"x\"", task: "t@ask", question: `Café ☕ @claude "run" <b>ghp_${"a".repeat(30)}</b>? a) @LLD Agent go b) \`no\` (suggested: a because @all)` }, at(9));
    await sendDue(sql, p, at(12)); assert.equal(posts.length, 1); assert.doesNotMatch(posts[0].body, /@|ghp_|<b>|`/); assert.match(posts[0].body, /Café ☕/);
  });
});
function sql_origins(sql: AttemptSql): number { return Number(sql.exec("SELECT COUNT(*) AS n FROM ask_origins").toArray()[0].n); }

describe("part 2: private Spaces", () => {
  test("a private Space's question goes only into that Space, never #team, and its ping has no words", async () => {
    const sql = mem(), { p, posts, pings } = ports();
    await askBlocked(sql, p, origin("PRIV", "r", true), { by: "Claude", task: "secret plan", question: OFFER("Tell Kurt about the layoffs?") }, at(9));
    await askBlocked(sql, p, origin("T", "r2"), { by: "Grok", task: "", question: OFFER("Tell Kurt about the layoffs?") }, at(9)); // same words in the team: its own ask
    await sendDue(sql, p, at(12));
    assert.equal(posts.length, 2);
    const priv = posts.find((x) => x.space === "PRIV")!, team = posts.find((x) => x.space === "T")!;
    assert.match(priv.body, /layoffs/); assert.doesNotMatch(team.body, /secret plan/);
    assert.equal(posts.filter((x) => x.space !== "PRIV" && /secret plan/.test(x.body)).length, 0);
    const pp = pings.find((x) => x.private)!; assert.doesNotMatch(JSON.stringify(pp), /layoffs|secret plan|Kurt/);
    assert.equal(pings.length, 2);
  });
  test("a private ask without its Space is refused, not sent to the team", () => {
    assert.equal(fileAsk(mem(), { private: true }, mk("Q?"), at(9)).ok, false);
  });
  test("a private ask's answer goes back to the private thread only", async () => {
    const sql = mem(), { p, posts } = ports();
    await askBlocked(sql, p, origin("PRIV", "pr", true), { by: "Claude", task: "", question: OFFER("Private Q?") }, at(9));
    await sendDue(sql, p, at(12));
    assert.equal(await hearAskReply(sql, reply("1a", { spaceId: "PRIV", threadRootId: "m1" }), p, at(12, 3)), "answered");
    assert.deepEqual(posts.slice(1).map((x) => [x.space, x.root]), [["PRIV", "pr"]]);
  });
});

describe("part 2: replies", () => {
  const sent = async (...qs: string[]) => {
    const sql = mem(), x = ports();
    for (const [i, q] of qs.entries()) await askBlocked(sql, x.p, origin("S" + i, "R" + i), { by: "g", task: "", question: OFFER(q) }, at(9));
    await sendDue(sql, x.p, at(12)); return { sql, ...x };
  };
  test('a person\'s "1b 2a" goes to the thread each question came from', async () => {
    const { sql, p, posts } = await sent("First one?", "Second one?");
    assert.equal(await hearAskReply(sql, reply("1b 2a"), p, at(12, 2)), "answered");
    const back = posts.slice(1); assert.deepEqual(back.map((x) => [x.space, x.root]), [["S0", "R0"], ["S1", "R1"]]);
    assert.match(back[0].body, /First one\?.*b\) no/); assert.match(back[1].body, /a\) yes/);
    assert.deepEqual(stateOf(sql).map((r) => r.state), ["answered", "answered"]);
  });
  test('an agent\'s "1a" answers nothing; so does someone who cannot be told from an agent', async () => {
    const { sql, p, posts } = await sent("Q one?");
    for (const who of ["bot", "stranger"]) assert.equal(await hearAskReply(sql, reply("1a", { authorId: who }), p, at(12, 2)), "not a person");
    assert.equal(posts.length, 1); assert.equal(stateOf(sql)[0].state, "open");
    const sloppy = ports({ isPerson: async () => { throw new Error("members down"); } }); assert.equal(await hearAskReply(sql, reply("1a"), sloppy.p, at(12, 3)), "failed"); assert.equal(stateOf(sql)[0].state, "open");
  });
  test("free words are not an answer: said once, nothing guessed, and the same reply twice says it once", async () => {
    const { sql, p, posts } = await sent("Q one?", "Q two?");
    const r = reply("yes yes");
    assert.equal(await hearAskReply(sql, r, p, at(12, 2)), "said not understood"); await hearAskReply(sql, r, p, at(12, 2));
    assert.equal(posts.length, 2); assert.match(posts[1].body, /did not understand/); assert.deepEqual(stateOf(sql).map((x) => x.state), ["open", "open"]);
  });
  test("a half-understood reply passes on what it understood and names the rest once", async () => {
    const { sql, p, posts } = await sent("Q one?", "Q two?", "Q three?");
    await hearAskReply(sql, reply("1b 2z 9a"), p, at(12, 2));
    assert.deepEqual(stateOf(sql).map((x) => x.state), ["answered", "open", "open"]);
    const note = posts.find((x) => x.space === "T" && x.root === "m1")!; assert.match(note.body, /did not understand the answer to 2/); assert.match(note.body, /9/);
  });
  test("a reply to an answer already given, an empty reply, and a reply in some other thread do nothing", async () => {
    const { sql, p, posts } = await sent("Q one?");
    await hearAskReply(sql, reply("1a"), p, at(12, 2)); const n = posts.length;
    assert.equal(await hearAskReply(sql, reply("1b"), p, at(12, 3)), "nothing to read"); assert.equal(posts.length, n);
    assert.equal(await hearAskReply(sql, reply("   "), p, at(12, 3)), "nothing to read");
    assert.equal(await hearAskReply(sql, reply("1a", { threadRootId: "elsewhere" }), p, at(12, 3)), "not ours");
    assert.equal(await hearAskReply(sql, null as never, p, at(12)), "not ours");
  });
  test("an answer whose thread can't be reached is not marked answered, so a second reply can pass it on", async () => {
    const { sql, posts } = await sent("Q one?"); let down = true;
    const p = ports({ post: async (s, r, b) => { if (down && s === "S0") throw new Error("down"); posts.push({ space: s, root: r, body: b }); return "x"; } }).p;
    await hearAskReply(sql, reply("1a"), p, at(12, 2)); assert.equal(stateOf(sql)[0].state, "open");
    down = false; assert.equal(await hearAskReply(sql, reply("1a"), p, at(12, 4)), "answered"); assert.equal(stateOf(sql)[0].state, "answered");
  });
  test("a question answered in its own thread first leaves the batch", async () => {
    const sql = mem(), { p, posts } = ports();
    await askBlocked(sql, p, origin("S", "R"), { by: "g", task: "", question: OFFER("Own thread?") }, at(9));
    await askBlocked(sql, p, origin("S2", "R2"), { by: "g", task: "", question: OFFER("Other one?") }, at(9));
    assert.equal(await hearAskReply(sql, reply("go with b", { spaceId: "S", threadRootId: "R" }), p, at(10)), "left the batch");
    assert.equal(await hearAskReply(sql, reply("go with b", { spaceId: "S", threadRootId: "R", authorId: "bot" }), p, at(10)), "not ours"); // nothing open there any more
    await sendDue(sql, p, at(12)); assert.equal(posts.length, 1); assert.doesNotMatch(posts[0].body, /Own thread/); assert.match(posts[0].body, /^[^\n]*\(1\)/);
  });
  test("an agent in the question's own thread does not make it leave the batch", async () => {
    const sql = mem(), { p, posts } = ports();
    await askBlocked(sql, p, origin("S", "R"), { by: "g", task: "", question: OFFER("Own thread?") }, at(9));
    assert.equal(await hearAskReply(sql, reply("working on it 5", { spaceId: "S", threadRootId: "R", authorId: "bot" }), p, at(10)), "not a person");
    await sendDue(sql, p, at(12)); assert.equal(posts.length, 1);
  });
});

describe("part 2: the Bridge row", () => {
  test("a number, no merges, not on record and could not read are four answers; none becomes 0", async () => {
    const sql = mem(), { p } = ports();
    assert.equal(askRate(sql, 4, at(9)), "not on record"); assert.equal(askRate(sql, 0, at(9)), "not on record");
    await askBlocked(sql, p, origin("s", "1"), { by: "g", task: "", question: OFFER("A?") }, at(9)); await askBlocked(sql, p, origin("s", "2"), { by: "g", task: "", question: OFFER("B?") }, at(9));
    assert.equal(askRate(sql, 4, at(9)), 0); // kept, none sent yet: a real zero
    await sendDue(sql, p, at(12));
    assert.equal(askRate(sql, 4, at(12, 1)), 0.5); assert.equal(askRate(sql, 0, at(12, 1)), "no merges yet");
    for (const m of [null, undefined, NaN, "4", -1]) assert.equal(askRate(sql, m, at(12, 1)), "could not read");
    assert.equal(askRate(sql, 4, NaN), "could not read");
    assert.equal(askRate(sql, 4, at(12) + 29 * 86_400_000), 0); // sent more than 28 days ago is outside the window
  });
});

describe("part 2: slot keys", () => {
  test("one key per local day and set time; before 8:00 it is yesterday's 17:00", () => {
    const r = { tz: CT, sendTimes: [480, 720, 1020] };
    assert.equal(slotKey(at(12), r), slotKey(at(12, 29), r)); assert.notEqual(slotKey(at(11, 59), r), slotKey(at(12), r));
    assert.equal(slotKey(at(7, 59), r), slotKey(at(-5), r)); assert.notEqual(slotKey(at(8), r), slotKey(at(7, 59), r));
  });
});

describe("part 2: fileAndSend", () => {
  test("filing a bad ask returns false and sends nothing", async () => {
    const sql = mem(), { p, posts } = ports();
    assert.equal(await fileAndSend(sql, p, origin("s", "r"), mk("Q?", { answers: ["only"] }), at(9)), false); assert.equal(posts.length, 0);
  });
});

// Review of runway 156, part 2: agents are told how to ask, and the number is on the Bridge.
import { HANDOFF_RULE as RULE } from "../src/handoff-line.ts";
import { offerOf as offer } from "../src/ask-batch.ts";
import { askRow } from "../harbor-app/progress.js";
test("review: the example in the rules every agent gets is one that can be batched", () => {
  const o = offer(RULE.slice(RULE.indexOf("Which key?"), RULE.indexOf(" Add \"Deadline")));
  assert.ok(o); assert.deepEqual([o!.question, o!.answers, o!.suggested, o!.stopsWork], ["Which key?", ["the old one", "a new one"], 1, false]);
});
test("review: the Bridge row keeps its words apart from numbers", () => {
  assert.deepEqual(askRow(undefined), []);
  assert.deepEqual([askRow(0), askRow(0.4), askRow("not on record"), askRow("could not read"), askRow(NaN), askRow(null as never)].map((r) => (r[0] as string[])[1]), ["0", "0.4", "Not on record", "Could not read", "Could not read", "Could not read"]);
});
