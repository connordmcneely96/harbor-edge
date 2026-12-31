// #332 (runway 89, part 1): trust ladder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mayDo, trustLadder, TRUST_WEEK_MS, type TrustLevel, type TrustMember } from "../src/trust.ts";
import type { AttemptSql } from "../src/attempts.ts";

const T0 = Date.parse("2026-12-30T12:00:00Z");
const alice: TrustMember = { id: "person-a", kind: "person" };
const bob: TrustMember = { id: "person-b", kind: "human" };
const grok: TrustMember = { id: "agent-g", kind: "agent" };
const claude: TrustMember = { id: "agent-c", kind: "agent" };
const team = [alice, bob, grok, claude];
const A = grok.id;

function fixture(file = ":memory:") {
  const db = new DatabaseSync(file);
  const hooks: { beforeInsert?: () => void } = {};
  const sql: AttemptSql = {
    exec(q, ...args) {
      if (/^\s*INSERT INTO trust_events/i.test(q) && hooks.beforeInsert) {
        const h = hooks.beforeInsert;
        hooks.beforeInsert = undefined;
        h();
      }
      const st = db.prepare(q);
      if (/^\s*SELECT/i.test(q)) {
        return { toArray: () => st.all(...(args as never[])) as Record<string, unknown>[] };
      }
      st.run(...(args as never[]));
      return { toArray: () => [] };
    },
  };
  const time = { now: T0 };
  const open = () => trustLadder(sql, () => time.now);
  const t = open();
  const up = (to: TrustLevel, agent = A) => {
    while (t.level(agent) < to) {
      const next = (t.level(agent) + 1) as TrustLevel;
      assert.equal(t.raise(agent, next, alice, "good work", [alice]).ok, true);
    }
  };
  return { db, sql, hooks, time, t, open, up };
}

test("proof: a new agent is level 1 and reading it writes nothing", () => {
  const f = fixture();
  assert.equal(f.t.level(A), 1);
  assert.deepEqual(f.t.history(A), []);
  assert.equal(f.t.agentMayDo(A, "draft"), "yes");
  assert.equal(f.t.agentMayDo(A, "routine"), "no");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM trust_events").get()!.n, 0);
});

test("each level allows only what it names", () => {
  const actions = ["draft", "routine", "exception", "scheduled"];
  const expected: Record<TrustLevel, string[]> = {
    1: ["yes", "no", "no", "no"],
    2: ["yes", "ask", "ask", "ask"],
    3: ["yes", "yes", "ask", "ask"],
    4: ["yes", "yes", "ask", "yes"],
  };
  for (const l of [1, 2, 3, 4] as TrustLevel[]) {
    assert.deepEqual(actions.map((a) => mayDo(l, a)), expected[l]);
  }
});

test("proof: level 4 still can't merge, and no level runs a restricted action alone", () => {
  const f = fixture();
  f.up(4);
  assert.equal(f.t.agentMayDo(A, "merge"), "ask");
  const restricted = [
    "merge", "deploy", "spend", "delete", "send-outside", "send outside the team",
    "change-rule", "change-gate", "change a rule or a gate",
  ];
  for (const l of [1, 2, 3, 4]) {
    for (const action of restricted) {
      assert.notEqual(mayDo(l, action), "yes", l + " " + action);
      assert.equal(mayDo(l, action), l === 1 ? "no" : "ask");
    }
  }
});

test("proof: an unknown action is never yes", () => {
  const unknown: unknown[] = [
    "", " ", "Draft", "draft ", " draft", "routine\n", "dr​aft", "Merge", "MERGE",
    "__proto__", "constructor", "toString", "routine; merge", null, undefined, 0, 4,
    ["draft"], { toString: () => "draft" }, new String("draft"), Symbol("draft"),
  ];
  for (const l of [1, 2, 3, 4]) for (const a of unknown) assert.equal(mayDo(l, a), "no");
  for (const l of [0, 5, -1, 2.5, NaN, Infinity, "4", null, undefined]) assert.equal(mayDo(l, "draft"), "no");
});

test("proof: an agent raising itself or another agent is refused", () => {
  const f = fixture();
  assert.equal(f.t.raise(A, 2, grok, "I am ready", [grok, alice]).ok, false);
  assert.equal(f.t.raise(A, 2, claude, "it is ready", [claude]).ok, false);
  assert.equal(f.t.raise(A, 2, { ...grok, kind: "person" }, "pretend", [A]).ok, false);
  assert.equal(f.t.raise(A, 2, { id: " AGENT-G ", kind: "person" }, "pretend", ["AGENT-G"]).ok, false);
  assert.equal(f.t.raise(A, 2, { id: "person-a", kind: "person", ownerId: "x" }, "owned", [alice]).ok, false);
  assert.equal(f.t.raise(A, 2, { id: "person-a", kind: "person", agentKind: "bot" }, "bot", [alice]).ok, false);
  assert.equal(f.t.raise(A, 2, claude.id as never, "no kind", [claude.id]).ok, false);
  assert.equal(f.t.raise(A, 2, { id: claude.id, kind: "person" }, "pretend", [claude]).ok, false);

  f.up(2);
  // A recorded agent cannot raise another agent even when it says it is a person.
  assert.equal(f.t.raise(claude.id, 2, { id: A, kind: "person" }, "pretend", [A]).ok, false);
  assert.equal(f.t.level(A), 2);
  assert.equal(f.t.level(claude.id), 1);
  assert.equal(f.t.history(A).length, 1);
});

test("proof: raising from 1 to 3 in one step is refused", () => {
  const f = fixture();
  for (const to of [0, 1, 3, 4, 5, -1, 2.5, NaN, "2", null]) {
    assert.equal(f.t.raise(A, to as TrustLevel, alice, "skip", [alice]).ok, false);
  }
  assert.equal(f.t.level(A), 1);
  assert.deepEqual(f.t.history(A), []);
  f.up(4);
  assert.equal(f.t.raise(A, 5 as TrustLevel, alice, "higher", [alice]).ok, false);
  assert.equal(f.t.raise(A, 4, alice, "same", [alice]).ok, false);
  assert.equal(f.t.level(A), 4);
});

test("raising needs a listed person and a reason", () => {
  const f = fixture();
  assert.equal(f.t.raise(A, 2, alice, "good", []).ok, false);
  assert.equal(f.t.raise(A, 2, bob, "good", [alice]).ok, false);
  assert.equal(f.t.raise(A, 2, alice, "good", alice.id as never).ok, false);
  assert.equal(f.t.raise(A, 2, alice, "good", [alice, { id: alice.id, kind: "agent" }]).ok, false);
  for (const why of ["", "   ", "\n\t", "​", null, undefined, 7, "x".repeat(1001)]) {
    assert.equal(f.t.raise(A, 2, alice, why as string, [alice]).ok, false);
  }
  assert.equal(f.t.level(A), 1);
  assert.equal(f.t.raise(A, 2, alice, "good", [alice.id]).ok, true);
  assert.equal(f.t.raise(A, 3, bob, "better", [bob]).ok, true);
});

test("any team member may lower several steps at once; lowering never raises", () => {
  const f = fixture();
  f.up(4);
  assert.equal(f.t.lower(A, 1, { id: "outsider", kind: "person" }, "no", team).ok, false);
  assert.equal(f.t.lower(A, 1, alice, "no", []).ok, false);
  assert.equal(f.t.lower(A, 4, alice, "same", team).ok, false);
  assert.equal(f.t.lower(A, 1, claude, "stop for now", team).ok, true);
  assert.equal(f.t.level(A), 1);
  assert.deepEqual(f.t.history(A).at(-1), {
    from: 4, to: 1, who: claude.id, when: new Date(T0).toISOString(), why: "stop for now",
  });
  assert.equal(f.t.lower(A, 2, bob, "up", team).ok, false);
  f.up(3);
  assert.equal(f.t.lower(A, 2, grok, undefined, team).ok, true);
  assert.match(f.t.history(A).at(-1)!.why, /no reason given/);
  assert.equal(f.t.lower(A, 1, bob, "check again", team).ok, true);
});

test("proof: two failures in a row lower it once, not twice", () => {
  const f = fixture();
  f.up(4);
  assert.equal(f.t.recordResult(A, "code", "failed").changed, false);
  assert.equal(f.t.level(A), 4);
  assert.equal(f.t.recordResult(A, "code", "failed").changed, true);
  assert.equal(f.t.level(A), 3);
  assert.equal(f.t.recordResult(A, "code", "failed").changed, false);
  assert.equal(f.t.level(A), 3);
  const auto = f.t.history(A).filter((h) => h.to < h.from);
  assert.deepEqual(auto, [{
    from: 4, to: 3, who: "Harbor", when: new Date(T0).toISOString(),
    why: "Two failed or refused results in a row on the same kind of work: code",
  }]);
});

test("refused and failed results count together, separately for each kind and agent", () => {
  const f = fixture();
  f.up(4);
  f.up(3, claude.id);
  f.t.recordResult(A, "code", "failed");
  f.t.recordResult(A, "research", "refused");
  f.t.recordResult(claude.id, "code", "failed");
  assert.equal(f.t.level(A), 4);
  f.t.recordResult(A, "research", "worked");
  f.t.recordResult(A, "research", "refused");
  assert.equal(f.t.level(A), 4);
  f.t.recordResult(A, " CODE ", "refused");
  assert.equal(f.t.level(A), 3);
  assert.equal(f.t.level(claude.id), 3);

  for (const kind of ["research", "scout", "digest"]) {
    assert.equal(f.t.recordResult(A, kind, "failed").changed, false);
  }
  assert.equal(f.t.level(A), 3);
});

test("a change of level starts the failure count again; level 1 is the floor", () => {
  const f = fixture();
  f.up(2);
  f.t.recordResult(A, "code", "failed");
  f.up(3);
  f.t.recordResult(A, "code", "failed");
  assert.equal(f.t.level(A), 3);
  for (let i = 0; i < 20; i++) f.t.recordResult(A, "code", "failed");
  assert.equal(f.t.level(A), 1);
  assert.equal(f.t.history(A).length, 4);
  for (let i = 0; i < 20; i++) f.t.recordResult(A, "code", "worked");
  assert.equal(f.t.level(A), 1, "success never raises");
});

test("proof: the history names who raised it, with every change in order", () => {
  const f = fixture();
  f.t.raise(A, 2, alice, "first good drafts", [alice]);
  f.time.now += 1000;
  f.t.raise(A, 3, bob, "careful reviews", [bob]);
  f.t.raise(A, 3, bob, "refused repeat", [bob]);
  f.time.now += 1000;
  f.t.lower(A, 2, alice, "check more closely", team);
  assert.deepEqual(f.t.history(A), [
    { from: 1, to: 2, who: "person-a", when: "2026-12-30T12:00:00.000Z", why: "first good drafts" },
    { from: 2, to: 3, who: "person-b", when: "2026-12-30T12:00:01.000Z", why: "careful reviews" },
    { from: 3, to: 2, who: "person-a", when: "2026-12-30T12:00:02.000Z", why: "check more closely" },
  ]);
});

test("break: empty and malformed input changes nothing", () => {
  const f = fixture();
  const t = f.t as any;
  for (const empty of ["", "   ", null, undefined, 0, {}, []]) {
    assert.equal(t.level(empty), 1);
    assert.deepEqual(t.history(empty), []);
    assert.equal(t.raise(empty, 2, alice, "good", [alice]).ok, false);
    assert.equal(t.lower(empty, 1, alice, "bad", team).ok, false);
    assert.equal(t.recordResult(empty, "code", "failed").ok, false);
    assert.equal(t.agentMayDo(empty, "draft"), "no");
  }
  f.up(2);
  for (const outcome of ["", "unknown", "success", null, undefined]) {
    assert.equal(t.recordResult(A, "code", outcome).ok, false);
  }
  assert.equal(t.recordResult(A, "", "failed").ok, false);
  assert.equal(t.recordResult(A, "code", "failed", "").ok, false);
  assert.equal(t.raise(A, 3, null, "good", [alice]).ok, false);
  assert.equal(t.raise(A, 3, alice, "good", null).ok, false);
  assert.equal(t.lower(A, 1, alice, "bad", null).ok, false);
  assert.equal(f.t.level(A), 2);
  assert.equal(f.t.history(A).length, 1);
});

test("break: two raises at once raise only one step", async () => {
  const f = fixture();
  let inner: unknown;
  f.hooks.beforeInsert = () => { inner = f.open().raise(A, 2, bob, "second person", [bob]); };
  const outer = f.t.raise(A, 2, alice, "first person", [alice]);
  assert.equal((inner as { ok: boolean }).ok, true);
  assert.equal(outer.ok, false);
  assert.equal(f.t.level(A), 2);
  assert.equal(f.t.history(A).length, 1);
  assert.equal(f.t.history(A)[0]!.who, bob.id);

  const g = fixture();
  const both = await Promise.all([alice, bob].map(async (p) => g.t.raise(A, 2, p, "good", [p])));
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(g.t.level(A), 2);
});

test("break: two failures at once are both counted, and a repeated event counts once", () => {
  const f = fixture();
  f.up(3);
  f.hooks.beforeInsert = () => { f.open().recordResult(A, "code", "failed", "e1"); };
  assert.equal(f.t.recordResult(A, "code", "refused", "e2").changed, true);
  assert.equal(f.t.level(A), 2);

  f.hooks.beforeInsert = () => { f.open().recordResult(A, "code", "failed", "e3"); };
  assert.equal(f.t.recordResult(A, "code", "failed", "e3").duplicate, true);
  assert.equal(f.t.level(A), 2);
  assert.equal(f.t.recordResult(A, "code", "worked", "e3").ok, false);
  f.t.recordResult(A, "code", "failed", "e4");
  assert.equal(f.t.level(A), 1);
});

test("break: a raise that races with a lowering does not undo the lowering", () => {
  const f = fixture();
  f.up(3);
  f.hooks.beforeInsert = () => { f.open().lower(A, 1, bob, "stop", team); };
  assert.equal(f.t.raise(A, 4, alice, "good", [alice]).ok, false);
  assert.equal(f.t.level(A), 1);

  f.up(4);
  f.hooks.beforeInsert = () => { f.open().lower(A, 1, bob, "stop", team); };
  assert.equal(f.t.lower(A, 2, alice, "lower a little", team).ok, false);
  assert.equal(f.t.level(A), 1);

  f.up(4);
  f.hooks.beforeInsert = () => { f.open().recordResult(A, "code", "worked"); };
  assert.equal(f.t.lower(A, 2, alice, "lower a little", team).ok, true);
  assert.equal(f.t.level(A), 2);
});

test("break: a failed write saves neither the level nor the history", () => {
  const f = fixture();
  f.up(2);
  f.t.recordResult(A, "code", "failed");
  f.db.exec("CREATE TRIGGER stop_trust BEFORE INSERT ON trust_events BEGIN SELECT RAISE(ABORT, 'stopped'); END");
  assert.throws(() => f.t.recordResult(A, "code", "failed"), /stopped/);
  assert.throws(() => f.t.lower(A, 1, alice, "stop", team), /stopped/);
  assert.equal(f.t.level(A), 2);
  assert.equal(f.t.history(A).length, 1);
  f.db.exec("DROP TRIGGER stop_trust");
  assert.equal(f.open().recordResult(A, "code", "failed").changed, true);
  assert.equal(f.t.level(A), 1);
  assert.equal(f.t.history(A).length, 2);
});

test("break: after a restart the level, the first failure and the history remain", () => {
  const dir = mkdtempSync(join(tmpdir(), "trust-"));
  const file = join(dir, "trust.db");
  let f = fixture(file);
  try {
    f.up(3);
    f.t.recordResult(A, "code", "failed", "before-restart");
    const before = f.t.history(A);
    f.db.close();

    f = fixture(file);
    assert.equal(f.t.level(A), 3);
    assert.deepEqual(f.t.history(A), before);
    assert.equal(f.t.recordResult(A, "code", "failed", "before-restart").duplicate, true);
    f.t.recordResult(A, "code", "failed", "after-restart");
    assert.equal(f.t.level(A), 2);
    f.db.close();

    f = fixture(file);
    assert.equal(f.t.level(A), 2);
    assert.equal(f.t.history(A).length, 3);
  } finally {
    f.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break: weekly summary at the edges of seven days", () => {
  const f = fixture();
  const times = [T0 - 1, T0, T0 + 1, T0 + TRUST_WEEK_MS, T0 + TRUST_WEEK_MS + 1];
  for (const at of times) {
    f.time.now = at;
    f.t.recordResult(A, "code", "worked");
  }
  f.time.now = T0 + TRUST_WEEK_MS;
  // Exactly seven days before now is outside the window; now itself is inside it.
  assert.equal(f.t.weeklySummary(A).worked, 2);
  f.t.recordResult(A, "code", "failed");
  f.t.recordResult(A, "code", "refused");
  const s = f.t.weeklySummary(A);
  assert.equal(s.failed, 1);
  assert.equal(s.refused, 1);
  assert.equal(s.level, 1);

  f.up(2);
  f.time.now += TRUST_WEEK_MS;
  assert.deepEqual(f.t.weeklySummary(A).changes, []);
  assert.equal(f.t.level(A), 2, "time alone changes no level");
  assert.equal(f.t.history(A).length, 1);
});

test("break: an invalid clock writes nothing; a clock going back keeps history in saved order", () => {
  const f = fixture();
  for (const bad of [NaN, Infinity, -1, 1.5, 9_000_000_000_000_000]) {
    f.time.now = bad;
    assert.equal(f.t.raise(A, 2, alice, "good", [alice]).ok, false);
    assert.equal(f.t.recordResult(A, "code", "failed").ok, false);
  }
  f.time.now = 0;
  assert.equal(f.t.raise(A, 2, alice, "good", [alice]).ok, true);
  f.time.now = T0;
  f.t.raise(A, 3, alice, "better", [alice]);
  f.time.now = T0 - 1000;
  f.t.lower(A, 1, bob, "stop", team);
  assert.deepEqual(f.t.history(A).map((h) => [h.from, h.to]), [[1, 2], [2, 3], [3, 1]]);
  assert.equal(f.t.history(A)[0]!.when, "1970-01-01T00:00:00.000Z");
});

test("break: odd characters in names are stored as data and kept separate", () => {
  const f = fixture();
  const names = [
    "__proto__", "constructor", "toString", "x'); DROP TABLE trust_events; --",
    "@everyone <b>[x]</b>", "研究エージェント", "🤖", "O'Neil",
  ];
  for (const n of names) f.up(2, n);
  f.t.recordResult(names[0]!, "__proto__", "failed");
  f.t.recordResult(names[0]!, "__proto__", "failed");
  assert.equal(f.t.level(names[0]!), 1);
  for (const n of names.slice(1)) {
    assert.equal(f.t.level(n), 2);
    assert.equal(f.t.history(n).length, 1);
  }
  const reason = "line one\n<script>alert('x')</script> 🙂";
  f.t.raise(A, 2, alice, reason, [alice]);
  assert.equal(f.t.history(A)[0]!.why, reason);

  f.up(2, "café");
  assert.equal(f.t.level("café"), 2);
});

test("break: hidden characters and overlong names cannot imitate another name", () => {
  const f = fixture();
  f.up(2);
  for (const bad of [
    "agent-g\u0000", "​agent-g", "agent-‮g", "agent\n-g", "agent\u0000-g",
    "agent-\ud800", "a".repeat(201),
  ]) {
    assert.equal(f.t.raise(bad, 2, alice, "good", [alice]).ok, false);
    assert.equal(f.t.level(bad), 1);
    assert.equal(f.t.raise(claude.id, 2, { id: bad, kind: "person" }, "good", [bad]).ok, false);
  }
  const wide: TrustMember = { id: "ａｇｅｎｔ-ｇ", kind: "person" };
  assert.equal(f.t.raise(A, 3, wide, "pretend", [wide]).ok, false);
  assert.equal(f.t.raise(claude.id, 2, wide, "pretend", [wide]).ok, false);
  assert.equal(f.t.level(A), 2);
});

test("an unreadable stored level is read as level 1 and cannot be raised", () => {
  const f = fixture();
  f.up(3);
  f.db.exec("UPDATE trust_events SET to_level = 99 WHERE version = (SELECT MAX(version) FROM trust_events)");
  assert.equal(f.t.level(A), 1);
  assert.equal(f.t.agentMayDo(A, "routine"), "no");
  assert.equal(f.t.raise(A, 2, alice, "good", [alice]).ok, false);
});
