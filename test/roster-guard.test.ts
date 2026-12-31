// Roster guard (runway 135, part 1)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { makeRoster, mayTake, take, unplanned, normId, type Roster, type Held } from "../src/roster-guard.ts";

const entries = [
  { id: "Ann", role: "builder", engine: "claude", maxOpen: 1 },
  { id: "bo", role: "checker", engine: "grok", maxOpen: 2 },
  { id: "cy", role: "builder", engine: "gemini", maxOpen: 2 },
];
const mk = (e: unknown = entries): Roster => { const r = makeRoster(e); assert.ok(r.ok); return r.roster; };

describe("makeRoster", () => {
  test("accepts a good list", () => assert.equal(makeRoster(entries).ok, true));
  test("refuses duplicates, including other spellings", () => {
    const r = makeRoster([...entries, { id: " ​ANN ", role: "scout", engine: "x", maxOpen: 1 }]);
    assert.deepEqual(r, { ok: false, reason: "ann is on the roster twice" });
  });
  test("refuses unknown role and no checker", () => {
    assert.equal(makeRoster([{ id: "a", role: "boss", engine: "x", maxOpen: 1 }, ...entries]).ok, false);
    assert.deepEqual(makeRoster([entries[0]]), { ok: false, reason: "the roster has no checker" });
  });
  test("refuses empty, non-list, blank id, bad limit", () => {
    for (const bad of [[], null, "x", [null], [{ ...entries[1], id: "​ " }], [{ ...entries[1], maxOpen: 0 }], [{ ...entries[1], maxOpen: 1.5 }], [{ ...entries[1], maxOpen: NaN }]])
      assert.equal(makeRoster(bad).ok, false);
  });
});

describe("mayTake", () => {
  const r = mk();
  test("not on the roster is refused", () => {
    assert.deepEqual(mayTake(r, "zed", { id: "t1", role: "builder" }, []), { ok: false, reason: "not on the roster" });
    assert.equal(mayTake(r, 42, { id: "t1", role: "builder" }, []).ok, false);
  });
  test("wrong role", () => assert.deepEqual(mayTake(r, "ann", { id: "t1", role: "checker", builtBy: "cy" }, []), { ok: false, reason: "wrong role" }));
  test("a checker cannot check its own build (any spelling)", () => {
    const rr = mk([...entries, { id: "dee", role: "checker", engine: "x", maxOpen: 1 }]);
    assert.deepEqual(mayTake(rr, "DEE​", { id: "t9", role: "checker", builtBy: " Dee " }, []), { ok: false, reason: "it would check its own work" });
    assert.equal(mayTake(rr, "dee", { id: "t9", role: "checker", builtBy: "ann" }, []).ok, true);
  });
  test("builder not on record is not 'nobody'", () => {
    assert.deepEqual(mayTake(r, "bo", { id: "t", role: "checker" }, []), { ok: false, reason: "cannot tell who built it" });
    assert.equal(mayTake(r, "bo", { id: "t", role: "checker", builtBy: null }, []).ok, true);
  });
  test("full, at the edge of the limit", () => {
    const one: Held[] = [{ taskId: "a", agentId: "ann" }];
    assert.deepEqual(mayTake(r, "ann", { id: "b", role: "builder" }, one), { ok: false, reason: "full" });
    assert.equal(mayTake(r, "cy", { id: "b", role: "builder" }, one).ok, true);
    assert.equal(mayTake(r, "ann", { id: "b", role: "builder" }, []).ok, true);
  });
  test("a task held by someone else is refused; by me is fine", () => {
    assert.deepEqual(mayTake(r, "cy", { id: "a", role: "builder" }, [{ taskId: "A", agentId: "ann" }]), { ok: false, reason: "task already held" });
    assert.equal(mayTake(r, "ann", { id: "a", role: "builder" }, [{ taskId: "a", agentId: "ann" }]).ok, true);
  });
  test("unreadable held list is not treated as empty", () => {
    assert.equal(mayTake(r, "ann", { id: "a", role: "builder" }, [{ taskId: "", agentId: "x" }]).ok, false);
    assert.equal(mayTake(r, "ann", { id: "a", role: "builder" }, undefined as never).ok, false);
  });
});

describe("take", () => {
  const r = mk();
  test("the last free place goes once when two ask at once", () => {
    const a = take(r, "ann", { id: "t1", role: "builder" }, []);
    const b = take(r, "ANN ", { id: "t2", role: "builder" }, a.open);
    assert.equal(a.take.ok, true);
    assert.deepEqual(b.take, { ok: false, reason: "full" });
    assert.equal(b.open.length, 1);
  });
  test("asking twice for the same task (restart) does not double-count", () => {
    const a = take(r, "ann", { id: "t1", role: "builder" }, []);
    const b = take(r, "ann", { id: "t1", role: "builder" }, a.open);
    assert.equal(b.take.ok, true);
    assert.equal(b.open.length, 1);
  });
});

describe("unplanned", () => {
  const r = mk();
  test("names strangers with where first seen; two spellings are one agent", () => {
    const out = unplanned(r, [
      { agentId: "ann", where: "x", at: 1 },
      { agentId: "Ghost", where: "late", at: 20 },
      { agentId: " ghost​", where: "early", at: 5 },
    ]);
    assert.deepEqual(out, { found: [{ agentId: "ghost", firstWhere: "early", firstAt: 5 }], unreadable: 0 });
  });
  test("empty input finds nothing; unreadable is counted, unknown time is not 0", () => {
    assert.deepEqual(unplanned(r, []), { found: [], unreadable: 0 });
    const o = unplanned(r, [{ agentId: "", where: "w", at: 1 }, { agentId: "q", where: "w", at: NaN }]);
    assert.equal(o.unreadable, 1);
    assert.equal(o.found[0].firstAt, null);
  });
});

test("normId", () => {
  assert.equal(normId("  ​Ann﻿ "), "ann");
  assert.equal(normId("​ "), null);
  assert.equal(normId(undefined), null);
});

// ── Part 2 (runway 135) ─────────────────────────────────────────────────────────────────────────────────────────────
import { DatabaseSync } from "node:sqlite";
import { rosterFromRecords, resolveAgent, scanUnplanned, dailyUnplanned, noteAgentSeen, safeName, WEEK_MS, type SqlLike, type Store } from "../src/roster-guard.ts";
import { SEATED_RECORDS } from "../src/agent-records.ts";
import { planLines } from "../harbor-app/agents.js";

const NOW = Date.parse("2026-12-31T12:00:00Z");
const db = () => {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE attempts (key TEXT PRIMARY KEY, repo TEXT, issue INTEGER, agent TEXT, at INTEGER, outcome TEXT, why TEXT)");
  d.exec("CREATE TABLE items (issue INTEGER, issue_repo TEXT, origin_space TEXT)");
  d.exec("CREATE TABLE handoff_lines (task TEXT, space TEXT, line TEXT, state TEXT, file TEXT, by_name TEXT, at_ms INTEGER, private INTEGER, seen_at INTEGER)");
  let n = 0;
  const sql: SqlLike = { exec: (q, ...b) => { const st = d.prepare(q); return /^\s*(SELECT|PRAGMA)/i.test(q) ? { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] } : (st.run(...(b as never[])), { toArray: () => [] }); } };
  return { d, sql, att: (agent: string, at: number, issue = ++n, repo = "o/r") => d.prepare("INSERT INTO attempts VALUES (?,?,?,?,?,'worked','')").run("k" + ++n, repo, issue, agent, at),
    hand: (by: string, at: number, priv = 0) => d.prepare("INSERT INTO handoff_lines VALUES (?,?,?,?,?,?,?,?,?)").run("t" + ++n, "s", "", "ok", "", by, at, priv, at) };
};
const store = (): Store & { m: Map<string, unknown> } => { const m = new Map<string, unknown>(); return { m, get: async (k) => { await null; return m.get(k); }, put: async (k, v) => { await null; m.set(k, v); } }; };

describe("roster from the records", () => {
  test("role only when the kinds of work say one; limit is never invented", () => {
    const r = rosterFromRecords(SEATED_RECORDS); assert.ok(r.ok);
    assert.equal(r.roster.agents.get("grok-chief")!.role, null); // scout + digest + spec: not one role
    assert.equal(r.roster.agents.get("antigravity")!.role, "builder");
    assert.equal(r.roster.agents.get("hermes")!.role, null); // work not on record
    assert.equal(r.roster.agents.get("antigravity")!.maxOpen, null);
  });
  test("role or limit not on record refuses a task with its own reason", () => {
    const r = rosterFromRecords(SEATED_RECORDS); assert.ok(r.ok);
    assert.deepEqual(mayTake(r.roster, "antigravity", { id: "t", role: "builder" }, []), { ok: false, reason: "role or limit not on record" });
  });
  test("a roster that can't be made says why", () => {
    for (const bad of [null, [], [{ id: "​" }], [{ id: "a" }, { id: "A " }]]) assert.equal(rosterFromRecords(bad).ok, false);
  });
  test("resolve: names and spellings map to the record", () => {
    assert.equal(resolveAgent(SEATED_RECORDS, "Claude Agent"), "claude");
    assert.equal(resolveAgent(SEATED_RECORDS, " GROK​"), "grok-chief");
    assert.equal(resolveAgent(SEATED_RECORDS, "claudette"), "claudette");
    assert.equal(resolveAgent(SEATED_RECORDS, ""), null);
  });
});

describe("normId: part 1 fault fixed", () => {
  test("a tab or newline between words is a space, not deleted", () => { assert.equal(normId("ann\tbo"), "ann bo"); assert.notEqual(normId("ann\nbo"), "annbo"); });
});

describe("scanUnplanned", () => {
  test("known agents are never named, whatever the spelling", () => {
    const t = db(); t.att("claude", NOW - 1000); t.att("Grok", NOW - 1000); t.hand("Gemini Agent", NOW - 5); t.hand("LLD Agent", NOW - 5);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW), { state: "ok", found: [], sourcesFailed: [], unreadable: 0 });
  });
  test("an unknown agent is named once with where, across spellings; first sighting wins", () => {
    const t = db(); t.att("Codex", NOW - 1000, 7); t.hand(" codex​", NOW - 9000);
    const s = scanUnplanned(t.sql, SEATED_RECORDS, NOW);
    assert.equal(s.found.length, 1); assert.equal(s.found[0].agentId, "codex"); assert.match(s.found[0].firstWhere, /hand-over/); assert.equal(s.found[0].firstAt, NOW - 9000);
  });
  test("the edge of the week: exactly 7 days is in, one ms older is out, the future is out", () => {
    const t = db(); t.att("in", NOW - WEEK_MS); t.att("out", NOW - WEEK_MS - 1); t.att("later", NOW + 1);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW).found.map((f) => f.agentId), ["in"]);
  });
  test("private work is never named", () => {
    const t = db(); t.att("secretbot", NOW - 5, 9, "o/r"); t.d.exec("INSERT INTO items VALUES (9,'o/r','space1')"); t.hand("dmbot", NOW - 5, 1);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW).found, []);
  });
  test("odd names are made safe: no mention, no markup, no line break", () => {
    const t = db(); t.att("@everyone **x**\n[a](http://e.x)", NOW - 5);
    const f = scanUnplanned(t.sql, SEATED_RECORDS, NOW).found[0]; assert.ok(f);
    assert.doesNotMatch(f.agentId + f.firstWhere, /[@*\[\]\n<>]/);
    assert.equal(safeName("​"), "");
  });
  test("nothing found, could not read and not on record are three answers", () => {
    const t = db();
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW).state, "ok"); // nothing found
    assert.equal(scanUnplanned(t.sql, [], NOW).state, "could not read");
    assert.equal(scanUnplanned(t.sql, SEATED_RECORDS, NaN).state, "could not read");
    const broken: SqlLike = { exec: () => { throw new Error("db down"); } };
    assert.equal(scanUnplanned(broken, SEATED_RECORDS, NOW).state, "could not read"); // every source failed: not "nothing"
    t.d.exec("DROP TABLE attempts"); t.d.exec("CREATE TABLE attempts (key TEXT)"); // one source fails, the rest answer
    const p = scanUnplanned(t.sql, SEATED_RECORDS, NOW); assert.equal(p.state, "ok"); assert.deepEqual(p.sourcesFailed, ["builds"]);
  });
  test("a missing table is nothing found, not an error", () => {
    const d = new DatabaseSync(":memory:"); const sql: SqlLike = { exec: (q, ...b) => ({ toArray: () => d.prepare(q).all(...(b as never[])) as never }) };
    assert.deepEqual(scanUnplanned(sql, SEATED_RECORDS, NOW), { state: "ok", found: [], sourcesFailed: [], unreadable: 0 });
  });
});

describe("dailyUnplanned", () => {
  const go = (t: ReturnType<typeof db>, s: Store, said: string[], day = "2026-12-31", post?: (x: string) => Promise<void>) =>
    dailyUnplanned({ store: s, sql: t.sql, records: SEATED_RECORDS, now: NOW, day, post: post ?? (async (x) => void said.push(x)) });
  test("the same unknown agent is said once, not daily; a new one is said", async () => {
    const t = db(), s = store(), said: string[] = []; t.att("codex", NOW - 5);
    assert.deepEqual(await go(t, s, said), ["codex"]);
    assert.deepEqual(await go(t, s, said, "2027-01-01"), []);
    t.att("jules", NOW - 4);
    assert.deepEqual(await go(t, s, said, "2027-01-02"), ["jules"]);
    assert.equal(said.length, 2); assert.match(said[0], /I only name it; I stop nobody/);
  });
  test("two at once say it once", async () => {
    const t = db(), s = store(), said: string[] = []; t.att("codex", NOW - 5);
    await Promise.all([go(t, s, said), go(t, s, said), go(t, s, said)]);
    assert.equal(said.length, 1);
  });
  test("a restart in the middle (same store, new run) says it once", async () => {
    const t = db(), s = store(), said: string[] = []; t.att("codex", NOW - 5);
    await go(t, s, said); s.m.delete("unplanned:day"); // the day mark lost, the name mark kept
    assert.deepEqual(await go(t, s, said), []); assert.equal(said.length, 1);
  });
  test("a failed post is tried again the next day; a roster that can't be made posts nothing and is tried again", async () => {
    const t = db(), s = store(), said: string[] = []; t.att("codex", NOW - 5);
    assert.deepEqual(await go(t, s, said, "d1", async () => { throw new Error("down"); }), []);
    assert.deepEqual(await go(t, s, said, "d2"), ["codex"]);
    const u = store(); const r = await dailyUnplanned({ store: u, sql: t.sql, records: [], now: NOW, day: "d1", post: async (x) => void said.push(x) });
    assert.deepEqual(r, []); assert.equal(u.m.get("unplanned:day"), undefined); assert.equal((u.m.get("unplanned:last") as { state: string }).state, "could not read");
  });
  test("a nothing-found day marks the day and posts nothing", async () => {
    const s = store(), said: string[] = []; assert.deepEqual(await go(db(), s, said), []); assert.equal(s.m.get("unplanned:day"), "2026-12-31"); assert.equal(said.length, 0);
  });
});

describe("recording an agent's message", () => {
  test("first time only, cleaned, and a failure never throws", () => {
    const t = db();
    assert.equal(noteAgentSeen(t.sql, "Codex", "#team", NOW), true);
    assert.equal(noteAgentSeen(t.sql, "Codex", "#team", NOW + 1), false);
    assert.equal(noteAgentSeen(t.sql, "", "#team", NOW), false);
    assert.equal(noteAgentSeen({ exec: () => { throw new Error("x"); } }, "a", "b", NOW), false);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW + 2).found.map((f) => f.agentId), ["codex"]);
  });
});

describe("Not on the plan (screen)", () => {
  test("hidden when Harbor does not send it; three answers stay different", () => {
    assert.equal(planLines(undefined), null);
    assert.equal(planLines({ state: "could not read", reason: "the roster is empty", found: [] })![0].name, "Could not read");
    assert.equal(planLines({ state: "ok", found: [], sourcesFailed: [], unreadable: 0 })![0].name, "None found");
    assert.equal(planLines({ state: "ok", found: [{ agentId: "codex", firstWhere: "a build", firstAt: null }] })![0].meta[1], "time not on record");
    assert.equal(planLines({ nonsense: 1 })![0].name, "Could not read");
    assert.ok(planLines({ state: "ok", found: [], sourcesFailed: ["builds"] })![0].meta.some((m: string) => m.includes("builds")));
  });
});

describe("review: who is not an unplanned agent", () => {
  test("a person who writes a hand-over is not named; when people can't be told apart, hand-overs are said to be unread", () => {
    const t = db(); t.hand("Connor", NOW - 5); t.hand("Kurt P", NOW - 5); t.hand("codex", NOW - 5);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW, ["Connor McNeely", "kurt p"]).found.map((f) => f.agentId), ["codex"]);
    const s = scanUnplanned(t.sql, SEATED_RECORDS, NOW, null); assert.deepEqual([s.state, s.found, s.sourcesFailed], ["ok", [], ["hand-overs"]]);
  });
  test("a build whose agent nobody recorded is no agent", () => {
    const t = db(); t.att("unknown", NOW - 5); t.att("", NOW - 5);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW).found, []);
  });
  test("an unknown agent that keeps talking stays on the screen after the first week, with its first sighting", () => {
    const t = db(); noteAgentSeen(t.sql, "Codex", "#team", NOW - 9 * 86_400_000); noteAgentSeen(t.sql, "Codex", "#team", NOW - 1000);
    assert.deepEqual(scanUnplanned(t.sql, SEATED_RECORDS, NOW).found.map((f) => [f.agentId, f.firstAt]), [["codex", NOW - 9 * 86_400_000]]);
  });
});
