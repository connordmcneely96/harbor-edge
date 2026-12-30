// T16 · Property tests (runway 82): statements that must never fail, checked on generated inputs.
// Small seeded generator (mulberry32), no package. Set PROP_SEED=<n> to replay a failure.
import { DatabaseSync } from "node:sqlite";
import { SETTLE_MS, ensureOutbox, once } from "../src/outbox.ts";
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  CLAIM_TTL_MS,
  LOOP_CAP,
  SEATED_ENGINES,
  claimWithinLanes,
  recordPullRequest,
  startPlanningRound,
  type EngineSeat,
  type PlanningRound,
  type ReadySprint,
} from "../src/sprint-autopilot.ts";
// @ts-ignore plain .mjs module without types
import { ENGINES, MARK, plan } from "../scripts/dispatch.mjs";

const RUNS = 200;
const BASE_SEED = process.env.PROP_SEED !== undefined ? Number(process.env.PROP_SEED) >>> 0 : (Date.now() >>> 0);

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
  };
}
type Rng = ReturnType<typeof rng>;

/** Run `body` on RUNS seeds; on a failure print the seed and how to replay it. */
function forAll(name: string, body: (r: Rng, seed: number) => void) {
  for (let i = 0; i < RUNS; i++) {
    const seed = (BASE_SEED + i) >>> 0;
    try {
      body(rng(seed), seed);
    } catch (e) {
      console.error(`PROPERTY FAILED: ${name} · seed ${seed} · replay with PROP_SEED=${seed}`);
      throw new Error(`${name} failed at seed ${seed}: ${(e as Error).message}`, { cause: e });
    }
  }
}

const genSprint = (r: Rng): ReadySprint => ({
  id: `2026-W${r.int(1, 52)}:S${r.int(1, 9)}`,
  title: "generated",
  ready: true,
  stories: Array.from({ length: r.int(1, 8) }, (_, n) => ({
    id: `sprint:g:${n + 1}`,
    title: `Story ${n + 1}`,
    lane: r.pick(["engine", "ui"] as const),
    moscow: r.pick(["Must", "Should", "Could"] as const),
  })),
});

/** Seats whose lanes and specialties overlap. The real three never want the same task, so they alone could not break the rule. */
const genSeats = (r: Rng): EngineSeat[] => SEATED_ENGINES.filter(() => r.next() < 0.9).map((s) => ({
  id: s.id,
  lanes: r.pick([["engine"], ["ui"], ["engine", "ui"]] as const).slice() as EngineSeat["lanes"],
  specialty: r.pick(["plan", "research", "build"] as const),
}));

describe("properties (seed printed on failure)", () => {
  test("one task has one live claim", () => {
    forAll("one task has one live claim", (r) => {
      let round: PlanningRound = startPlanningRound(genSprint(r), 0);
      // Tasks with no engine as owner are the ones two engines can both want.
      round = { ...round, tasks: round.tasks.map((t) => ({ ...t, owner: r.pick([undefined, "connor", ...SEATED_ENGINES.map((e) => e.id)] as const) })) };
      let now = 0;
      const cap = r.int(1, 6);
      for (let step = 0, steps = r.int(1, 8); step < steps; step++) {
        now += r.int(0, CLAIM_TTL_MS * 2);
        const engines = genSeats(r);
        round = claimWithinLanes(round, engines, now, cap).round;
        const live = round.claims.filter((c) => c.expiresAt > now);
        const ids = live.map((c) => c.taskId);
        assert.equal(new Set(ids).size, ids.length, `duplicate live claim on a task: ${ids.join(",")}`);
        assert.ok(live.length <= cap, `${live.length} live claims > cap ${cap}`);
        for (const c of live) assert.ok(round.tasks.some((t) => t.id === c.taskId), "claim names a task not in the round");
      }
    });
  });

  test("slots never exceed the cap or an engine's own cap", () => {
    forAll("slots never exceed the cap or an engine's own cap", (r) => {
      const engines: string[] = [...ENGINES], now = Date.parse("2026-12-24T06:00:00Z");
      const issues = Array.from({ length: r.int(0, 14) }, (_, n) => {
        const labels: string[] = [r.pick(["ready", "building", "ready", "building", "other"])];
        if (r.next() < 0.9) labels.push(`engine:${r.pick(engines)}`);
        // Some hand-offs are hours old, so a few move to Claude in the same run.
        const comments = labels.includes("building") ? [{ user: "connor", body: `${MARK} note`, at: new Date(now - r.int(0, 12) * 3_600_000).toISOString() }] : [];
        return { number: n + 1, labels, body: "", comments };
      });
      const cap = r.int(0, 6);
      const caps: Record<string, number> = {};
      for (const e of engines) if (r.next() < 0.7) caps[e] = r.int(0, 3);
      const actions: { type: string; issue: number; engine: string }[] = plan({ issues, cap, caps, now });
      const dispatched = actions.filter((a) => a.type === "dispatch");
      const label = (n: number) => issues.find((i) => i.number === n)!.labels.find((l) => l.startsWith("engine:"))?.slice(7) ?? "claude";
      const held = issues.filter((i) => i.labels.includes("building"));
      const heldBy: Record<string, number> = {};
      const moved = new Set(actions.filter((a) => a.type === "fallback").map((a) => a.issue));
      const holder = (n: number) => (moved.has(n) ? "claude" : label(n));
      for (const i of held) heldBy[holder(i.number)] = (heldBy[holder(i.number)] ?? 0) + 1;
      for (const a of dispatched) heldBy[a.engine] = (heldBy[a.engine] ?? 0) + 1;
      assert.ok(held.length + dispatched.length <= Math.max(cap, held.length), `total ${held.length + dispatched.length} > cap ${cap}`);
      assert.ok(dispatched.length <= Math.max(0, cap - held.length), `dispatched ${dispatched.length} into ${cap - held.length} free slots`);
      for (const a of dispatched) {
        const limit = caps[a.engine];
        if (limit !== undefined) {
          const before = held.filter((i) => holder(i.number) === a.engine).length;
          assert.ok(heldBy[a.engine]! <= Math.max(limit, before), `${a.engine} holds ${heldBy[a.engine]} > its cap ${limit}`);
        }
      }
      assert.equal(new Set(dispatched.map((a) => a.issue)).size, dispatched.length, "an issue dispatched twice");
    });
  });

  test("the same pull request recorded twice counts once", () => {
    forAll("the same pull request recorded twice counts once", (r) => {
      let round = startPlanningRound(genSprint(r), 0);
      const urls = Array.from({ length: r.int(1, 5) }, (_, n) => `https://github.com/o/r/pull/${n + 1}`);
      const seen = new Set<string>();
      for (let step = 0, steps = r.int(1, 12); step < steps; step++) {
        const url = r.pick(urls);
        const once = recordPullRequest(round, url, step);
        const twice = recordPullRequest(once, url, step);
        assert.deepEqual(twice.prUrls, once.prUrls, "second record changed prUrls");
        assert.equal(twice.phase, once.phase);
        seen.add(url);
        round = twice;
        assert.equal(round.prUrls.length, seen.size, "count differs from distinct pull requests");
        assert.equal(new Set(round.prUrls).size, round.prUrls.length);
      }
    });
  });
});

// The third statement of runway 82, possible now that the outbox exists (39): an effect is recorded once, and happens at most once.
describe("the outbox", () => {
  test("an effect happens at most once, whatever GitHub answers and wherever Harbor stops", async () => {
    for (let i = 0; i < RUNS; i++) {
      const seed = (BASE_SEED + i) >>> 0, r = rng(seed), db = new DatabaseSync(":memory:");
      let dead = false; // Harbor stopped: nothing after this moment is written
      const sql = { exec: (q: string, ...a: unknown[]) => { if (dead) throw new Error("stopped"); const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } };
      ensureOutbox(sql);
      let now = 1e12; const made: number[] = [], lag = r.int(0, SETTLE_MS - 1), said = new Set<number>();
      const send = async () => {
        const how = r.pick(["ok", "lost-done", "lost-not", "refused", "stop-done", "stop-not"] as const);
        if (how === "refused") throw new Error("GitHub POST /x → 422 no");
        if (how === "ok" || how.endsWith("-done")) made.push(now);
        if (how.startsWith("stop")) { dead = true; throw new Error("stopped"); }
        if (how.startsWith("lost")) throw new Error("GitHub POST /x → 502 ");
        return made.length;
      };
      // The list lags a little behind, and sometimes can't be read.
      const find = async () => { if (r.next() < 0.2) throw new Error("GitHub GET → 503"); return made.length && now - made[0]! >= lag ? 1 : null; };
      for (let step = 0, steps = r.int(2, 14); step < steps; step++) {
        dead = false; now += r.int(0, SETTLE_MS * 2);
        await once(sql, { key: "issue:o/r:1", kind: "build issue", target: "o/r" }, send, find, (n) => `#${n}`, () => now).then((x) => said.add(x.value)).catch(() => {});
        assert.ok(made.length <= 1, `done ${made.length} times · seed ${seed} · replay with PROP_SEED=${seed}`);
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM effects").get()!.n, 1, `one record · seed ${seed}`);
      }
      assert.ok(said.size <= 1); if (said.size) assert.equal(made.length, 1, `said done, was not · seed ${seed}`);
    }
  });
});
