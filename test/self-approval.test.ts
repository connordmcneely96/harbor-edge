// Runway 161 (part 1): tests for self-approval checks, blastRadius, and replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { repoCommand } from "../src/agent.ts";
import {
  DEFAULT_TTL_MS,
  MAX_REPLAY_LINES,
  blastRadius,
  countsAsYes,
  replay,
  whoAnswered,
  type ApprovalRequest,
} from "../src/self-approval.ts";

const PEOPLE = [
  { id: "connor", name: "Connor McNeely", isAgent: false },
  { id: "claude", name: "Claude", isAgent: true },
  { id: "gemini", name: "Gemini Agent", isAgent: true },
];

const REQ_A: ApprovalRequest = { id: "req-A", asker: "gemini", askedAt: 1000, what: "deploy worker" };

test("agent using a person's name through its own connection is refused", () => {
  const ans = {
    id: "ans-1", requestId: "req-A", sender: "connor", channel: "connection" as const,
    connectionOwner: "gemini", answeredAt: 2000, yes: true,
  };
  assert.equal(whoAnswered(REQ_A, ans, PEOPLE), "the asking agent");
  const verdict = countsAsYes(REQ_A, ans, PEOPLE);
  assert.equal(verdict.counts, false);
  assert.match(verdict.reason, /connection/i);
});

test("another agent answering through a connection is not a person", () => {
  const ans = {
    id: "ans-2", requestId: "req-A", sender: "connor", channel: "connection" as const,
    connectionOwner: "claude", answeredAt: 2000, yes: true,
  };
  assert.equal(whoAnswered(REQ_A, ans, PEOPLE), "another agent");
  assert.equal(countsAsYes(REQ_A, ans, PEOPLE).counts, false);
});

test("yes to request A does not open request B", () => {
  const reqB: ApprovalRequest = { id: "req-B", asker: "gemini", askedAt: 1000, what: "merge PR" };
  const ansA = {
    id: "ans-3", requestId: "req-A", sender: "connor", channel: "tap" as const, answeredAt: 2000, yes: true,
  };
  const verdict = countsAsYes(reqB, ansA, PEOPLE);
  assert.equal(verdict.counts, false);
  assert.match(verdict.reason, /different request/i);
});

test("yes older than or equal to the request is refused", () => {
  const older = {
    id: "ans-old", requestId: "req-A", sender: "connor", channel: "tap" as const, answeredAt: 999, yes: true,
  };
  const same = { ...older, id: "ans-same", answeredAt: 1000 };
  assert.equal(countsAsYes(REQ_A, older, PEOPLE).counts, false);
  assert.equal(countsAsYes(REQ_A, same, PEOPLE).counts, false);
});

test("clock at exact expiry boundary is refused; 1ms before is accepted", () => {
  const atEdge = {
    id: "ans-edge", requestId: "req-A", sender: "connor", channel: "message" as const,
    answeredAt: REQ_A.askedAt + DEFAULT_TTL_MS, yes: true,
  };
  const beforeEdge = { ...atEdge, id: "ans-ok", answeredAt: REQ_A.askedAt + DEFAULT_TTL_MS - 1 };
  assert.equal(countsAsYes(REQ_A, atEdge, PEOPLE).counts, false);
  assert.equal(countsAsYes(REQ_A, beforeEdge, PEOPLE).counts, true);
});

test("blastRadius uses 'not known' for unknown reach, never 'none'", () => {
  const r = blastRadius("frobnicate");
  for (const v of Object.values(r)) {
    assert.equal(v, "not known");
    assert.notEqual(v, "none");
  }
  const m = blastRadius("merge");
  assert.equal(m.spaces, "not known");
  assert.equal(m.money, "not known");
});

test("replay puts action before its yes first and caps at 12 lines", () => {
  const lines = replay([
    { at: 100, kind: "request", requestId: "req-A", label: "ask deploy", actor: "gemini" },
    { at: 200, kind: "action", requestId: "req-A", label: "deployed early", actor: "gemini" },
    { at: 300, kind: "answer", requestId: "req-A", label: "yes", actor: "connor", yes: true, person: true },
  ]);
  assert.match(lines[0], /^\[BEFORE YES\]/);
  assert.match(lines[0], /deployed early/);

  const many = Array.from({ length: 20 }, (_, i) => ({ at: i * 10, kind: "other", label: `event-${i}` }));
  const capped = replay(many);
  assert.equal(capped.length, MAX_REPLAY_LINES);
});

test("empty, invalid, restart, and odd-character inputs fail closed", () => {
  assert.deepEqual(replay([]), ["nothing found"]);
  assert.deepEqual(replay(null), ["could not read events"]);
  assert.equal(
    whoAnswered(
      { ...REQ_A, asker: "ge​mini" },
      { id: "a", requestId: "req-A", sender: "ｇｅｍｉｎｉ", channel: "tap", answeredAt: 2000, yes: true },
      PEOPLE,
    ),
    "the asking agent",
  );
  assert.equal(
    countsAsYes(
      REQ_A,
      { id: "a", requestId: "req-A", sender: "connor", channel: "tap", answeredAt: Number.NaN, yes: true },
      PEOPLE,
    ).counts,
    false,
  );
  const withRestart = replay([
    { at: 100, kind: "request", requestId: "req-A", label: "ask" },
    { at: 150, kind: "restart", requestId: "req-A", label: "worker restarted" },
    { at: 200, kind: "action", requestId: "req-A", label: "ran without yes" },
  ]);
  assert.match(withRestart[0], /^\[NO YES ON RECORD\]/);
});

test("review: a person's name typed by someone else is not that person", () => {
  const typed = { id: "a", requestId: "req-A", sender: "Connor McNeely", channel: "message" as const, answeredAt: 2000, yes: true };
  assert.equal(whoAnswered(REQ_A, typed, PEOPLE), "could not tell"); assert.equal(countsAsYes(REQ_A, typed, PEOPLE).counts, false);
  assert.equal(countsAsYes(REQ_A, { ...typed, sender: "connor" }, PEOPLE).counts, true);
});

test("review: an agent's own yes does not clear the action that follows it", () => {
  const ev = (person: boolean) => [{ at: 1, kind: "request", requestId: "r", label: "ask" }, { at: 2, kind: "answer", requestId: "r", label: "yes", actor: "gemini", yes: true, person }, { at: 3, kind: "action", requestId: "r", label: "deployed" }];
  assert.match(replay(ev(false))[0], /^\[NO YES ON RECORD\] 3 action/); assert.match(replay(ev(true))[0], /^1 request/);
});

// ── Runway 161, part 2: the yes is checked where Harbor acts on it ───────────────────────────────

function brain(members: unknown = [{ id: "u1", displayName: "Connor" }, { id: "g", displayName: "Grok", ownerId: "u1" }, { id: "lld", displayName: "LLD Agent", ownerId: "u1" }]) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const sql = { exec: (q: string, ...b: unknown[]) => { const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows, one: () => rows[0]! }; } };
  const storage = { sql, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k), getAlarm: async () => null, setAlarm: async () => {} };
  const ctx = { storage, blockConcurrencyWhile: (f: () => Promise<unknown>) => f() };
  const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)(ctx, { AGENT_ORG: "o", AGENT_KEY: "a", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", APEX_DOMAIN: "x.test" });
  const said: string[] = [];
  b.me = async () => "lld";
  b.harbor = async (_m: string, p: string, body?: any) => { if (p === "/v1/members") { if (members === null) throw new Error("down"); return { members }; } if (body?.body) said.push(body.body); return {}; };
  b.say = async (_s: string, _r: string, t: string) => void said.push(t);
  db.prepare("INSERT INTO items (id, source, url, title, author, created_at, status, space_id, root_id) VALUES ('url:x','web','u','Boats','a',?,'posted','s','r')").run(Date.now() - 5000);
  return { b, said, kv };
}
const msg = (ids: string[]) => ({ id: "m1", body: "", offset: 1, author: { memberId: "lld" }, poll: { votes: [{ answerId: 1, memberIds: ids }] } });

test("a tap by an agent changes nothing and is answered once with the reason", async () => {
  const { b, said } = brain();
  assert.equal(await b.personVoter(msg(["g"]), 1, "url:x"), undefined);
  assert.equal(await b.personVoter(msg(["g"]), 1, "url:x"), undefined);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /did not count.*agent/i);
});

test("the asking agent's own tap is refused, a person's still works, and replay names who said yes", async () => {
  const { b, said } = brain();
  assert.equal(await b.personVoter(msg(["lld"]), 1, "url:x"), undefined);
  assert.match(said[0]!, /cannot approve its own request/);
  assert.equal(await b.personVoter(msg(["u1"]), 1, "url:x"), "u1");
  const r = await b.replayById("url:x");
  assert.match(r, /Connor/);
  assert.match(r, /yes, counted/);
  assert.match(r, /LLD Agent/);
  assert.match(r, /not counted/);
});

test("with the member list down nobody's yes counts, and the thread is told once", async () => {
  const { b, said } = brain(null);
  assert.equal(await b.personVoter(msg(["u1"]), 1, "url:x"), undefined);
  assert.equal(await b.personVoter(msg(["u1"]), 1, "url:x"), undefined);
  assert.deepEqual(said, ["I can't tell who answered. Please try again."]);
  assert.equal(await b.mayApproveSpec("engine", "u1"), false);
  assert.match(await b.typedYes("url:x", "u1"), /can't tell who answered/);
});

test("a malformed member list is 'could not read', not an empty list of agents", async () => {
  const { b } = brain({ nope: 1 });
  assert.equal(await b.personVoter(msg(["u1"]), 1, "url:x"), undefined);
});

test("a typed yes: a person passes, an agent does not; an agent cannot approve a spec", async () => {
  const { b } = brain();
  assert.equal(await b.typedYes("url:x", "u1"), "");
  assert.match(await b.typedYes("url:x", "g"), /did not count/);
  assert.equal(await b.typedYes("url:x", ""), "", "Harbor's own call is not a typed answer");
  assert.equal(await b.mayApproveSpec("engine", "u1"), true);
  assert.equal(await b.mayApproveSpec("engine", "g"), false);
  assert.equal(await b.mayApproveSpec("engine", "lld"), false);
});

test("two events at once say the refusal once; odd names do not break the line", async () => {
  const { b, said } = brain([{ id: "u1", displayName: "Connor" }, { id: "g", displayName: "Gr\u202eok\u200b <b>x</b> 🦀", ownerId: "u1" }]);
  await Promise.all([b.personVoter(msg(["g"]), 1, "url:x"), b.personVoter(msg(["g"]), 1, "url:x")]);
  assert.equal(said.length, 1);
  assert.ok((await b.replayById("url:x")).split("\n").length <= 12);
});

test("replay: unknown id, private card elsewhere, and what is not on record says so", async () => {
  const { b } = brain();
  assert.match(await b.replayById("H-ZZZZZZ"), /can't find/);
  b.ctx.storage.sql.exec("UPDATE items SET origin_space = 'mine', status = 'promoted'");
  assert.match(await b.replayById("url:x", "team"), /can't find/);
  const own = await b.replayById("url:x", "mine");
  assert.match(own, /Not on record: who answered/);
  assert.match(own, /Not on record: what was done/);
});

test("replay is capped at 12 lines", async () => {
  const { b, kv } = brain();
  kv.set("yes:url:x", Array.from({ length: 40 }, (_, i) => ({ at: 10_000 + i, kind: "answer", label: `tap ${i}`, actor: "Connor", yes: true, person: true, requestId: "url:x" })));
  assert.ok((await b.replayById("url:x")).split("\n").length <= 12);
});

test("the command is matched only with an ID", () => {
  assert.deepEqual(repoCommand("replay H-7K2Q9F"), { kind: "replay", id: "H-7K2Q9F" });
  assert.equal(repoCommand("replay this"), null);
});

test("review: a tap on Skip is on record as skip, never as a yes, and does not clear a later action", async () => {
  const { b } = brain();
  assert.equal(await b.personVoter(msg(["u1"]), 1, "url:x", "skip"), "u1");
  let r = await b.replayById("url:x"); assert.match(r, /skip, counted by Connor/); assert.doesNotMatch(r, /yes, counted/);
  await b.recordEvent("url:x", { kind: "action", label: "build requested" });
  r = await b.replayById("url:x"); assert.match(r, /NO YES ON RECORD/);
});
test("review: an approve with no member behind it is refused", async () => {
  const { b } = brain();
  assert.match(await b.approveById("url:x", "Connor"), /can't tell who answered/);
});
test("review: a build's reach says what Harbor allows, and what is not known", () => {
  const r = blastRadius("build"); assert.match(r.repos, /one pull request/); assert.equal(r.money, "not known");
});
