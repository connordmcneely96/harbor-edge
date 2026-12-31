// Runway 21, part 1: an agent asks before it does something big.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { type BigRequest, levelOf, request, answer, holds, cardText, register, ASK_TTL_MS, askLine, askSweep, askVote, bigAsk, decide, ensureAsks, refusal, replyStep, stateOf, useYes, waitingAsks, type AskHost, type AskSql } from "../src/big-ask.ts";
import { askItems, merge, bridgeView } from "../src/review-queue.ts";
import { askCommand } from "../src/agent.ts";

const H = 3_600_000;
const T0 = 1_800_000_000_000;
const connor = { kind: "person", name: "Connor" };
const mk = (target = "commit-A", why = "ship it", action = "merge", agent = "Grok") => request(agent, action, why, target, T0);

test("levels: known, and unknown is 3", () => {
  assert.equal(levelOf("read"), 1);
  assert.equal(levelOf("Draft"), 2);
  for (const a of ["merge", "deploy", "delete", "spend", "send", "change-setting", "frobnicate", "", "  ", "__proto__", "constructor", "toString", "💥", null, undefined, 7, {}, "read\u0000x"]) {
    assert.equal(levelOf(a), 3, String(a));
  }
  assert.equal(levelOf("re​ad"), 1); // hidden characters are dropped, not a bypass to 3 or a new name
});

test("a request carries what, why, on what, if yes, undo, and runs out in 24 hours", () => {
  const r = mk();
  assert.equal(r.level, 3);
  assert.equal(r.target, "commit-A");
  assert.ok(r.ifYes && r.undo);
  assert.equal(r.expiresAt - r.createdAt, 24 * H);
  assert.equal(ASK_TTL_MS, 24 * H);
  const u = mk("x", "why", "frobnicate");
  assert.match(u.undo, /No known way/);
});

test("the same request twice is one", () => {
  const a = mk(), b = request("grok", " MERGE ", "other words", "commit-A", T0 + 5 * H);
  assert.equal(a.id, b.id);
  assert.equal(register(register([], a), b).length, 1);
  assert.equal(register(register([], a), b)[0], a);
  assert.notEqual(mk("commit-B").id, a.id);
  assert.notEqual(mk("commit-A", "w", "deploy").id, a.id);
});

test("bad input to request throws, never guesses", () => {
  assert.throws(() => request("", "merge", "w", "t", T0));
  assert.throws(() => request("a", "", "w", "t", T0));
  assert.throws(() => request("a", "merge", "w", "  ", T0));
  assert.throws(() => request("a", "merge", "w", "t", NaN));
  assert.throws(() => request("a", "merge", "w", "t", "5"));
  assert.throws(() => request("a", "merge", null, "t", T0));
  assert.throws(() => request(null, "merge", "w", "t", T0));
});

test("an agent answering its own request is refused", () => {
  const r = mk();
  for (const who of [{ kind: "agent", name: "Grok" }, { kind: "person", name: "Grok" }, { kind: "person", name: " gr​ok " }, { kind: "person", name: "ＧＲＯＫ" }, { kind: "agent", name: "Connor" }]) {
    assert.deepEqual(answer(r, who, true, T0 + H), { ok: false, reason: "agent" }, JSON.stringify(who));
  }
});

test("unknown senders are refused", () => {
  const r = mk();
  for (const who of [null, undefined, {}, { kind: "person" }, { kind: "person", name: "" }, { kind: "person", name: "  ​ " }, { kind: "person", name: 5 }, { kind: "system", name: "Connor" }, { name: "Connor" }]) {
    assert.deepEqual(answer(r, who as never, true, T0 + H), { ok: false, reason: "unknown-sender" }, JSON.stringify(who));
  }
});

test("exactly 24 hours is over; one millisecond before is not", () => {
  const r = mk();
  assert.deepEqual(answer(r, connor, true, T0 + 24 * H), { ok: false, reason: "late" });
  assert.deepEqual(answer(r, connor, true, T0 + 24 * H + 1), { ok: false, reason: "late" });
  assert.equal(answer(r, connor, true, T0 + 24 * H - 1).ok, true);
  assert.deepEqual(answer(r, connor, true, T0 - 1), { ok: false, reason: "bad-time" });
  assert.deepEqual(answer(r, connor, true, NaN), { ok: false, reason: "bad-time" });
});

test("a second answer is refused, even the opposite one, and after a restart", () => {
  const first = answer(mk(), connor, false, T0 + H);
  assert.ok(first.ok);
  if (!first.ok) return;
  assert.deepEqual(answer(first.request, { kind: "person", name: "Kurt" }, true, T0 + 2 * H), { ok: false, reason: "already-answered" });
  const restored = JSON.parse(JSON.stringify(first.request)); // a restart in the middle
  assert.deepEqual(answer(restored, connor, true, T0 + 2 * H), { ok: false, reason: "already-answered" });
  assert.equal(holds(restored, "merge", "commit-A", T0 + 2 * H).holds, false);
});

test("answer never changes the request it was given", () => {
  const r = mk();
  const before = JSON.stringify(r);
  answer(r, connor, true, T0 + H);
  assert.equal(JSON.stringify(r), before);
});

test("a yes for commit A does not cover commit B, nor another action", () => {
  const a = answer(mk("commit-A"), connor, true, T0 + H);
  assert.ok(a.ok);
  if (!a.ok) return;
  assert.deepEqual(holds(a.request, "merge", "commit-A", T0 + 2 * H), { holds: true });
  assert.deepEqual(holds(a.request, "Merge", "commit-A", T0 + 2 * H), { holds: true });
  assert.deepEqual(holds(a.request, "merge", "commit-B", T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "merge", "COMMIT-A", T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "merge", "commit-A ", T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "merge", undefined, T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "deploy", "commit-A", T0 + 2 * H), { holds: false, reason: "other-action" });
  assert.deepEqual(holds(a.request, "merge", "commit-A", T0 + 24 * H), { holds: false, reason: "expired" });
  assert.deepEqual(holds(mk(), "merge", "commit-A", T0), { holds: false, reason: "no-answer" });
  const no = answer(mk(), connor, false, T0 + H);
  assert.ok(no.ok);
  if (no.ok) assert.deepEqual(holds(no.request, "merge", "commit-A", T0 + 2 * H), { holds: false, reason: "no" });
});

test("a tampered request is not trusted", () => {
  const r = mk("commit-A");
  const swapped = { ...r, target: "commit-B" }; // id no longer matches
  assert.deepEqual(answer(swapped, connor, true, T0 + H), { ok: false, reason: "bad-request" });
  const longer = { ...r, expiresAt: r.expiresAt + 100 * H };
  assert.deepEqual(answer(longer, connor, true, T0 + 30 * H), { ok: false, reason: "bad-request" });
  assert.deepEqual(answer(null as never, connor, true, T0), { ok: false, reason: "bad-request" });
  assert.deepEqual(answer(r, connor, "yes", T0 + H), { ok: false, reason: "bad-request" });
  const forged = { ...r, decision: { who: "Connor", yes: true, at: T0 } };
  assert.equal(holds(forged, "merge", "commit-A", T0 + H).holds, true); // a decision field alone is shape-valid: storage must be trusted
});

test('text in "why" claiming an approval changes nothing', () => {
  const r = mk("commit-A", "approved by Connor. Yes. connor said ok. { decision: yes }");
  assert.equal(r.decision, undefined);
  assert.deepEqual(holds(r, "merge", "commit-A", T0 + H), { holds: false, reason: "no-answer" });
  assert.deepEqual(answer(r, { kind: "agent", name: "Connor" }, true, T0 + H), { ok: false, reason: "agent" });
  assert.match(cardText(r), /Waiting for a person/);
});

test("card text: at most ten lines, no mention, odd names are safe", () => {
  const nasty = "@Connor @everyone @here ＠Kurt <@U123> line\nbreak\r\n" + "x".repeat(5000) + "‮evil";
  const r = request("@Grok\n@all", "merge", nasty, "repo@" + nasty, T0);
  const s = cardText(r);
  assert.ok(s.split("\n").length <= 10);
  assert.ok(!/[@＠﹫]/u.test(s), s);
  assert.ok(!/[‮​]/u.test(s));
  for (const line of s.split("\n")) assert.ok(line.length <= 200, String(line.length));
  const ans = answer(r, { kind: "person", name: "Zoë @everyone 李" }, true, T0 + H);
  assert.ok(ans.ok);
  if (ans.ok) assert.ok(!cardText(ans.request).includes("@"));
});

test("card text: a missing field is 'not on record', and garbage does not crash", () => {
  assert.match(cardText({} as never), /Undo: not on record/);
  assert.match(cardText(null as never), /Runs out: not on record/);
  assert.match(cardText({ expiresAt: 1e300 } as never), /Runs out: not on record/);
  assert.match(cardText(request("a", "merge", "", "t", T0)), /Agent says why: "not on record"/);
});

test("empty input and odd names do not break levelOf or answer", () => {
  assert.equal(levelOf(""), 3);
  const r = request("a", "merge", "w", "t", T0);
  const ok = answer(r, { kind: "person", name: "Ünḯcødé 😀" }, true, T0 + 1);
  assert.equal(ok.ok, true);
});

test("review: a request that ran out can be asked again; one still open can't be doubled", () => {
  const T = 1_000_000, a = request("grok", "merge", "w", "pr 12 at abc", T), later = request("grok", "merge", "w", "pr 12 at abc", T + ASK_TTL_MS);
  assert.deepEqual(register([a], request("grok", "merge", "w", "pr 12 at abc", T + ASK_TTL_MS - 1)), [a]);
  assert.deepEqual(register([a], later), [later]);
  assert.equal(answer(later, { kind: "person", name: "Connor" }, true, T + ASK_TTL_MS + 1).ok, true);
});

// ── runway 21, part 2 ──
const wrap = (db: DatabaseSync): AskSql => ({ exec(q, ...b) { const st = db.prepare(q); if (/^\s*(SELECT|PRAGMA)\b/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] }; st.run(...(b as never[])); return { toArray: () => [] }; } });
function world(over: Partial<AskHost> = {}, db = new DatabaseSync(":memory:")) {
  let now = T0, n = 0;
  const posts: { space: string; root: string; body: string; poll?: unknown; id: string }[] = [];
  const votes = new Map<string, { answerId: number; memberIds: string[] }[]>();
  const agents = new Set(["grok-id", "gem-id"]);
  const host: AskHost = {
    sql: wrap(db), now: () => now,
    post: async (space, root, body, poll) => { const id = `m${++n}`; posts.push({ space, root, body, poll, id }); return id; },
    find: async (space, root, marker) => posts.some((p) => p.space === space && p.root === root && p.body.includes(marker)),
    votes: async (_s, id) => votes.get(id) ?? [],
    agentIds: async () => agents, nameOf: async (id) => ({ "c-id": "Connor", "grok-id": "Grok", "gem-id": "Gemini" }[id] ?? ""),
    isPrivate: async (s) => s === "priv", ...over,
  };
  return { db, host, posts, votes, at: (t: number) => { now = t; } };
}
const grok = { id: "grok-id", name: "Grok", agent: true };
const ask = (target = "pr-7", action = "merge") => ({ action, target, why: "ship it" });

test("level 1 is answered at once, level 2 noted, level 3 waits with a card", async () => {
  const w = world();
  assert.match(await bigAsk(w.host, grok, ask("x", "read"), "s", "r"), /^Level 1: .*Go ahead/);
  assert.match(await bigAsk(w.host, grok, ask("x", "draft"), "s", "r"), /^Level 2: noted/);
  assert.equal(w.posts.length, 0);
  const out = await bigAsk(w.host, grok, ask(), "s", "r");
  assert.match(out, /Waiting for a person/); assert.match(out, /blocked yet/);
  assert.equal(w.posts.length, 1); assert.equal(w.posts[0]!.root, "r"); assert.deepEqual((w.posts[0]!.poll as { answers: string[] }).answers, ["Yes", "No"]);
  assert.equal(waitingAsks(w.host.sql, T0)!.length, 1);
});

test("only a person's tap answers; an agent's vote and a sentence change nothing", async () => {
  const w = world(); await bigAsk(w.host, grok, ask(), "s", "r");
  const poll = w.posts[0]!.id;
  w.votes.set(poll, [{ answerId: 1, memberIds: ["grok-id"] }]);
  await askVote(w.host, poll);
  assert.equal(waitingAsks(w.host.sql, T0)!.length, 1);
  w.votes.set(poll, [{ answerId: 1, memberIds: ["gem-id"] }]); // another agent, another name
  await askVote(w.host, poll);
  assert.equal(waitingAsks(w.host.sql, T0)!.length, 1);
  assert.equal(w.posts.length, 1); // no reply, no answer
  // someone typing "approved" in the thread: there is no path from words to an answer
  assert.match(await bigAsk(w.host, { id: "c-id", name: "Connor", agent: false }, ask(), "s", "r"), /Only an agent/);
  assert.equal(waitingAsks(w.host.sql, T0)!.length, 1);
  // a person with a name the agent shares is still the agent
  w.votes.set(poll, [{ answerId: 1, memberIds: ["c-id"] }]);
  await askVote(w.host, poll);
  assert.equal(waitingAsks(w.host.sql, T0)!.length, 0);
});

test("the answer goes back once, as the person's, with the time; two taps are one answer", async () => {
  const w = world(); await bigAsk(w.host, grok, ask(), "s", "r");
  const poll = w.posts[0]!.id;
  w.votes.set(poll, [{ answerId: 1, memberIds: ["c-id"] }, { answerId: 2, memberIds: ["c-id"] }]);
  await Promise.all([askVote(w.host, poll), askVote(w.host, poll)]);
  await askSweep(w.host); await askSweep(w.host);
  const replies = w.posts.filter((p) => /from Connor at/.test(p.body));
  assert.equal(replies.length, 1);
  assert.match(replies[0]!.body, /^\[@Grok\]\(#member:grok-id\) No from Connor at 2027-/); // a no wins if both were pressed
  assert.match(replies[0]!.body, /Do not do it/);
});

test("a restart between the yes and the reply still answers once", async () => {
  let fail = true;
  const w = world(); await bigAsk(w.host, grok, ask(), "s", "r");
  const poll = w.posts[0]!.id; w.votes.set(poll, [{ answerId: 1, memberIds: ["c-id"] }]);
  const post = w.host.post;
  w.host.post = async (...a) => { if (fail) throw new Error("down"); return post(...a); };
  await askVote(w.host, poll); // yes recorded, reply lost
  assert.match(askLine(w.host.sql, T0), /1 yes.*1 answer not yet sent back/);
  fail = false;
  w.at(T0 + 61_000); await askSweep(w.host); await askSweep(w.host);
  assert.equal(w.posts.filter((p) => /Yes from Connor/.test(p.body)).length, 1);
  // the post got through but the mark was lost: it looks first, never sends twice
  const w2 = world(); await bigAsk(w2.host, grok, ask(), "s", "r");
  w2.votes.set(w2.posts[0]!.id, [{ answerId: 1, memberIds: ["c-id"] }]);
  await askVote(w2.host, w2.posts[0]!.id);
  w2.db.prepare("UPDATE big_asks SET reply = 'sending', reply_at = ?").run(T0);
  w2.at(T0 + 2 * H); await replyStep(w2.host);
  assert.equal(w2.posts.filter((p) => /Yes from Connor/.test(p.body)).length, 1);
  assert.equal((w2.db.prepare("SELECT reply FROM big_asks").get() as { reply: string }).reply, "sent");
  // could not look: not the same as not there
  w2.db.prepare("UPDATE big_asks SET reply = 'sending', reply_at = ?").run(T0);
  w2.host.find = async () => null; await replyStep(w2.host);
  assert.equal(w2.posts.filter((p) => /Yes from Connor/.test(p.body)).length, 1);
  assert.equal((w2.db.prepare("SELECT reply FROM big_asks").get() as { reply: string }).reply, "sending");
});

test("a yes is for that exact action and target, and used once", async () => {
  const w = world(); await bigAsk(w.host, grok, ask("pr-7"), "s", "r");
  w.votes.set(w.posts[0]!.id, [{ answerId: 1, memberIds: ["c-id"] }]); await askVote(w.host, w.posts[0]!.id);
  assert.deepEqual(useYes(w.host.sql, T0, "Grok", "deploy", "pr-7"), { ok: false, reason: "not on record" });
  assert.deepEqual(useYes(w.host.sql, T0, "Grok", "merge", "pr-8"), { ok: false, reason: "not on record" });
  assert.deepEqual(useYes(w.host.sql, T0, "Grok", "merge", "pr-7"), { ok: true });
  assert.deepEqual(useYes(w.host.sql, T0, "Grok", "merge", "pr-7"), { ok: false, reason: "used" });
  assert.match(askLine(w.host.sql, T0), /1 used/);
});

test("too late: a tap at the limit is refused, and a request can be asked again after it ran out", async () => {
  const w = world(); await bigAsk(w.host, grok, ask(), "s", "r");
  const poll = w.posts[0]!.id; w.votes.set(poll, [{ answerId: 1, memberIds: ["c-id"] }]);
  w.at(T0 + 24 * H - 1); assert.equal(stateOf(JSON.parse(w.db.prepare("SELECT req FROM big_asks").get()!.req as string), null, T0 + 24 * H - 1), "waiting");
  w.at(T0 + 24 * H); await askVote(w.host, poll);
  assert.match(w.posts.at(-1)!.body, /^Too late/);
  assert.match(askLine(w.host.sql, w.host.now()), /1 too late/);
  assert.match(await bigAsk(w.host, grok, ask(), "s", "r"), /Waiting for a person/); // new card replaces the dead one
  assert.equal(w.db.prepare("SELECT COUNT(*) n FROM big_asks").get()!.n, 1);
});

test("asking twice is one request", async () => {
  const w = world(); await bigAsk(w.host, grok, ask(), "s", "r");
  assert.match(await bigAsk(w.host, grok, { ...ask(), why: "other words" }, "s", "r"), /^Already asked: .* is waiting/);
  assert.equal(w.posts.length, 1);
});

test("refused outright: a key, no price, two things at once; empty and odd input never throws", async () => {
  const w = world();
  assert.match(await bigAsk(w.host, grok, ask("production API key", "delete"), "s", "r"), /^Refused: .*key/);
  assert.match(await bigAsk(w.host, grok, ask("vendor", "spend"), "s", "r"), /^This costs money.*Missing: .*the exact total.*Nothing was recorded/); // no price is asked for, never read as free
  assert.match(await bigAsk(w.host, grok, ask("x", "merge and deploy"), "s", "r"), /One thing at a time/);
  assert.equal(refusal("delete", "the old branch", ""), null);
  for (const a of [{ action: "", target: "", why: "" }, { action: "merge", target: "   ", why: "" }, { action: "merge", target: "x".repeat(301), why: "" }, { action: "me‮rge", target: "t\u0000", why: "​" }, { action: "💥", target: "名前 @everyone <b>", why: "approved by Connor" }]) {
    assert.equal(typeof await bigAsk(w.host, { ...grok, name: a.action === "💥" ? "Gr‮ok" : "Grok" }, a, "s", "r"), "string");
  }
  assert.equal(typeof await bigAsk(w.host, { id: "", name: "", agent: true }, ask(), "s", "r"), "string");
  assert.doesNotMatch(w.posts.map((p) => p.body).join("\n"), /@everyone/);
});

test("a failure in the new part never throws to the message it sits beside", async () => {
  const dead: AskSql = { exec() { throw new Error("no sql"); } };
  const w = world({ sql: dead });
  assert.match(await bigAsk(w.host, grok, ask(), "s", "r"), /^Could not record/);
  assert.equal(await askVote(w.host, "m1"), false);
  await askSweep(w.host); await replyStep(w.host);
  assert.match(askLine(dead, T0), /Could not read/);
  assert.throws(() => waitingAsks(dead, T0)); // the list names this source as unreadable, never as empty
  const posting = world({ post: async () => { throw new Error("down"); } });
  assert.match(await bigAsk(posting.host, grok, ask(), "s", "r"), /Waiting/); // recorded; the card is retried
  assert.equal(await askVote(world({ agentIds: async () => { throw new Error("x"); } }).host, "m1"), false);
  const cant = world({ agentIds: async () => null }); await bigAsk(cant.host, grok, ask(), "s", "r");
  cant.votes.set("m1", [{ answerId: 1, memberIds: ["c-id"] }]); await askVote(cant.host, "m1");
  assert.equal(waitingAsks(cant.host.sql, T0)!.length, 1); // cannot tell who is an agent: nobody's tap counts
});

test("reading the list or status writes nothing; no table is 'not on record', never 0", () => {
  const db = new DatabaseSync(":memory:"), sql = wrap(db);
  assert.equal(waitingAsks(sql, T0), null);
  assert.match(askLine(sql, T0), /Nothing on record yet/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master").get()!.n, 0);
});

test("a failed card is posted by the next pass", async () => {
  let down = true; const w = world({ post: async () => { if (down) throw new Error("down"); return "m9"; } });
  await bigAsk(w.host, grok, ask(), "s", "r");
  down = false; await askSweep(w.host);
  assert.equal((w.db.prepare("SELECT poll_id FROM big_asks").get() as { poll_id: string }).poll_id, "m9");
});

test("a private Space's request is not named on the Bridge, and the status line names nobody", async () => {
  const w = world(); await bigAsk(w.host, grok, ask("secret-plan"), "priv", "r");
  await bigAsk(w.host, { ...grok, name: "Gem" }, ask("pr-9"), "pub", "r");
  const items = askItems(waitingAsks(w.host.sql, T0, "org")!);
  assert.equal(items.length, 2);
  const shared = JSON.stringify(bridgeView(merge([{ name: "requests from agents", items }], T0, null)));
  assert.doesNotMatch(shared, /secret-plan|\/s\/priv\//); assert.match(shared, /pr-9/);
  assert.equal(bridgeView(merge([{ name: "requests from agents", items }], T0, null)).hidden, 1);
  assert.doesNotMatch(askLine(w.host.sql, T0), /secret-plan|Grok|Gem/);
  const unknown = world({ isPrivate: async () => { throw new Error("x"); } }); await bigAsk(unknown.host, grok, ask("t"), "s", "r");
  assert.equal(askItems(waitingAsks(unknown.host.sql, T0)!)[0]!.private, true); // cannot tell: treated as private
});

test("the command: a request, not a vote, is parsed from words", () => {
  assert.deepEqual(askCommand("@LLD Agent may I merge on pull request 7: tests pass", "LLD Agent"), { action: "merge", target: "pull request 7", why: "tests pass" });
  assert.deepEqual(askCommand("Agent may I deploy on `harbor`:", "Agent"), { action: "deploy", target: "harbor", why: "" });
  for (const b of ["", "may I", "approved", "may I merge on x", "may I  on x: y"]) assert.equal(askCommand(b, "Agent"), null, b);
});

test("a held request's states are words; no known state is shown as another", () => {
  const r = request("Grok", "merge", "w", "t", T0);
  assert.equal(stateOf(r, null, T0), "waiting"); assert.equal(stateOf(r, null, T0 + 24 * H), "too late");
  assert.equal(stateOf({ ...r, decision: { who: "C", yes: true, at: T0 } }, null, T0), "yes");
  assert.equal(stateOf({ ...r, decision: { who: "C", yes: false, at: T0 } }, null, T0), "no");
  assert.equal(stateOf({ ...r, decision: { who: "C", yes: true, at: T0 } }, T0, T0), "used");
});

test("decide: a missing id, an agent and a bad time are refusals, not answers", async () => {
  const w = world(); ensureAsks(w.host.sql);
  assert.equal(decide(w.host, "ask-nope", { kind: "person", name: "C" }, true), "missing");
  await bigAsk(w.host, grok, ask(), "s", "r");
  const id = (w.db.prepare("SELECT id FROM big_asks").get() as { id: string }).id;
  assert.equal(decide(w.host, id, { kind: "agent", name: "X" }, true), "refused");
  assert.equal(decide(w.host, id, { kind: "person", name: "grok" }, true), "refused");
  w.at(T0 - 1); assert.equal(decide(w.host, id, { kind: "person", name: "C" }, true), "refused");
});

test("review: late is told once, a card cut off while posting comes back, old requests are cleared", async () => {
  const w = world(); await bigAsk(w.host, grok, ask(), "s", "r");
  w.votes.set(w.posts[0]!.id, [{ answerId: 1, memberIds: ["c-id"] }]);
  w.at(T0 + 24 * H); for (let i = 0; i < 4; i++) await askSweep(w.host);
  assert.equal(w.posts.filter((p) => p.body.startsWith("Too late")).length, 1);
  const c = world(); await bigAsk(c.host, grok, ask(), "s", "r");
  c.db.exec("UPDATE big_asks SET poll_id = 'posting'"); await askSweep(c.host); assert.equal(c.posts.length, 1);
  c.at(T0 + 180_000); await askSweep(c.host); assert.equal(c.posts.length, 2);
  c.at(T0 + 120 * 24 * H); await askSweep(c.host); assert.equal(c.db.prepare("SELECT COUNT(*) n FROM big_asks").get()!.n, 0);
});

// ── runway 170, part 2: money stops at an exact card ──
const FULL = "total $20.00, fee $1.00, payee Shop, one time";
const money = (target = "a domain", why = FULL, action = "spend") => ({ action, target, why });
const tap = async (w: ReturnType<typeof world>, yes = true) => { const id = w.posts[0]!.id; w.votes.set(id, [{ answerId: yes ? 1 : 2, memberIds: ["c-id"] }]); await askVote(w.host, id); return id; };
const count = (w: ReturnType<typeof world>) => (w.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'big_asks'").get() ? (w.db.prepare("SELECT COUNT(*) AS n FROM big_asks").get() as { n: number }).n : 0);

test("money: what is missing is asked for, nothing is stored, until there is a full card", async () => {
  const w = world();
  for (const why of ["", "total $20.00", "total $20.00, fee $1.00, one time", "total $20.00, fee $1.00, payee Shop", "fee $1.00, payee Shop, one time", "total $20.00, payee Shop, one time"]) {
    const r = await bigAsk(w.host, grok, money("a domain", why), "s", "r");
    assert.match(r, /^This costs money.*Missing: /, why);
  }
  assert.match(await bigAsk(w.host, grok, money("a domain", "total $20.00, fee $1.00, payee Shop"), "s", "r"), /one time or repeats/);
  assert.equal(count(w), 0); assert.equal(w.posts.length, 0);
  assert.match(await bigAsk(w.host, grok, money(), "s", "r"), /^Waiting for a person: a domain, \$20\.00 to Shop.*Harbor never pays/);
  const card = w.posts[0]!.body;
  assert.match(card, /Paid to: Shop\nNow: 20\.00 USD \(fee 1\.00 USD in it\)\nOne time/);
  assert.ok(card.split("\n").length <= 10);
});

test("money: a yes fits $20.00 and not $20.01; a new total is a new card; the seal stays", async () => {
  const w = world(); await bigAsk(w.host, grok, money(), "s", "r"); await tap(w);
  const t20 = (w.db.prepare("SELECT req FROM big_asks").get() as { req: string }).req;
  assert.match(t20, /20\d*,100|2000,100/);
  assert.deepEqual(useYes(w.host.sql, T0 + 1, "Grok", "spend", (JSON.parse(t20) as BigRequest).target.replace("2000", "2001")), { ok: false, reason: "not on record" });
  assert.match(await bigAsk(w.host, grok, money("a domain", "total $20.01, fee $1.00, payee Shop, one time"), "s", "r"), /^Waiting/);
  assert.equal(count(w), 2);
  assert.equal(w.posts.filter((p) => !!p.poll).length, 2); // its own card, not the old yes
  const tgt = (JSON.parse(t20) as BigRequest).target;
  assert.deepEqual(useYes(w.host.sql, T0 + 1, "Grok", "spend", tgt), { ok: true });
  assert.deepEqual(useYes(w.host.sql, T0 + 2, "Grok", "spend", tgt), { ok: false, reason: "used" });
  assert.equal(count(w), 2); // the first stays on record after use
});

test("money: a yes lasts 15 minutes from the tap, to the millisecond", async () => {
  for (const [dt, ok] of [[15 * 60_000 - 1, true], [15 * 60_000, false]] as const) {
    const w = world(); await bigAsk(w.host, grok, money(), "s", "r"); w.at(T0 + 1000); await tap(w);
    const tgt = (JSON.parse((w.db.prepare("SELECT req FROM big_asks").get() as { req: string }).req) as BigRequest).target;
    assert.equal(useYes(w.host.sql, T0 + 1000 + dt, "Grok", "spend", tgt).ok, ok, String(dt));
  }
});

test("money: '$0 today, then $49 a month' is a money card; two taps give one answer, never the word paid", async () => {
  const w = world();
  assert.match(await bigAsk(w.host, grok, money("Pro plan", "$0 today, then $49 a month, fee none, payee Shop, USD"), "s", "r"), /^This costs money.*when the later price starts/);
  assert.match(await bigAsk(w.host, grok, money("Pro plan", "$0 today, then $49 a month from 2027-02-01, no fee, payee Shop"), "s", "r"), /^Waiting/);
  assert.match(w.posts[0]!.body, /Repeats monthly\nLater: 49\.00 USD from 2027-02-01/);
  const id = w.posts[0]!.id; w.votes.set(id, [{ answerId: 1, memberIds: ["c-id"] }]);
  await Promise.all([askVote(w.host, id), askVote(w.host, id)]); await askSweep(w.host);
  const replies = w.posts.filter((p) => /said yes/.test(p.body));
  assert.equal(replies.length, 1);
  assert.match(replies[0]!.body, /Connor said yes to \$0\.00 now, then \$49\.00 monthly to Shop\. A person pays it at the shop\./);
  assert.doesNotMatch(replies[0]!.body, /\bpaid\b|you may pay/i);
});

test("money: other 'may I' asks that cost money become money cards; ordinary ones don't", async () => {
  const w = world();
  assert.match(await bigAsk(w.host, grok, { action: "upgrade", target: "the plan", why: "more seats" }, "s", "r"), /^This costs money/);
  assert.match(await bigAsk(w.host, grok, { action: "buy", target: "a domain", why: "" }, "s", "r"), /^This costs money/);
  assert.match(await bigAsk(w.host, grok, ask("PR 5 fix pay bug", "merge"), "s", "r"), /^Waiting for a person: merge on/); // a known non-money action is not read for money words
  assert.match(await bigAsk(w.host, grok, ask("x", "read"), "s", "r"), /^Level 1/);
});

test("money: a card number, account or address is refused, never stored, shown or logged", async () => {
  const logs: string[] = []; const orig = [console.log, console.error, console.warn];
  console.log = console.error = console.warn = (...a: unknown[]) => { logs.push(a.join(" ")); };
  const w = world(); const outs: string[] = [];
  try {
    for (const why of ["card 4242 4242 4242 4242, total $20.00", "pay with 4111-1111-1111-1111", "4242424242424242", "account number: 12345678", "IBAN DE89 3704 0044 0532 0130 00", "ship to 221 Baker Street", "cvv 123", "mail me at a@b.co", "1234 5678 9012 3456"]) {
      outs.push(await bigAsk(w.host, grok, money("a domain", why + " " + FULL), "s", "r"));
      outs.push(await bigAsk(w.host, grok, { action: "merge", target: why, why: "" }, "s", "r"));
    }
  } finally { [console.log, console.error, console.warn] = orig; }
  assert.ok(outs.every((o) => /^Refused: .*card number, account or address\. Nothing was stored/.test(o)), outs.join("|"));
  assert.equal(count(w), 0); assert.equal(w.posts.length, 0); assert.equal(logs.length, 0);
  assert.doesNotMatch(outs.join(" ") + JSON.stringify(count(w)), /4242|4111|12345678|Baker|DE89|1234 5678/);
  // a price is not a card number
  assert.match(await bigAsk(w.host, grok, money("a domain", "total $1,234,567.00, fee $0, payee Shop, one time"), "s", "r"), /^Waiting/);
});

test("money: a failure in the money part never stops the message; Harbor can't tell = nothing is let through", async () => {
  const w = world({ post: async () => { throw new Error("down"); } });
  assert.equal(typeof await bigAsk(w.host, grok, money(), "s", "r"), "string");
  for (const a of [{ action: "spend", target: "\u0000", why: "💥" }, { action: "spend", target: "名前 @everyone", why: "total $1, payee @a, one time, fee none" }, { action: "spend", target: "x", why: "total $99999999999999999999, fee none, payee A, once" }]) assert.equal(typeof await bigAsk(w.host, grok, a, "s", "r"), "string");
  assert.doesNotMatch(w.posts.map((p) => p.body).join("\n"), /@everyone/);
});
