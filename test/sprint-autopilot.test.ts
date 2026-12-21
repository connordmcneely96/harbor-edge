// 640T · Sprint autopilot (runway item 69): free slot → planning round → claim → stop at PR.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  AUTOPILOT_VERSION,
  CLAIM_TTL_MS,
  LOOP_CAP,
  SEATED_ENGINES,
  autopilotStatusLine,
  autopilotTick,
  claimWithinLanes,
  hasFreeBuildSlot,
  mayMergeOrDeploy,
  nextReadySprint,
  readySprintsFromItems,
  recordPullRequest,
  splitAndTag,
  startPlanningRound,
  stoppedAtPullRequest,
  type ReadySprint,
} from "../src/sprint-autopilot.ts";

const sprint = (over: Partial<ReadySprint> = {}): ReadySprint => ({
  id: "2026-W51:S6",
  title: "S6 · 2026-W51",
  ready: true,
  stories: [
    { id: "sprint:2026-W51:S6:1", title: "Run ledger", lane: "engine", moscow: "Must" },
    { id: "sprint:2026-W51:S6:2", title: "Ledger panel", lane: "ui", moscow: "Should" },
    { id: "sprint:2026-W51:S6:3", title: "Backup drill", lane: "engine", moscow: "Could" },
  ],
  ...over,
});

describe("constants (15 Dec ruling)", () => {
  test("loop cap stays 4; version is pinned; merge/deploy are forbidden", () => {
    assert.equal(LOOP_CAP, 4);
    assert.equal(AUTOPILOT_VERSION, "sprint-autopilot-v1");
    assert.equal(mayMergeOrDeploy(), false);
    assert.equal(SEATED_ENGINES.map((e) => e.id).join(","), "gemini,claude,grok");
  });
});

describe("free build slot", () => {
  test("a lane under MAX_OPEN_PER_LANE is a free slot", () => {
    assert.equal(hasFreeBuildSlot({ engine: 2, ui: 0 }, 2), true);
    assert.equal(hasFreeBuildSlot({ engine: 2, ui: 2 }, 2), false);
    assert.equal(hasFreeBuildSlot({ engine: 0, ui: 0 }, 2), true);
  });
});

describe("next ready sprint", () => {
  test("skips when a round is active or nothing is ready", () => {
    assert.equal(nextReadySprint([sprint()], "2026-W51:S6"), null);
    assert.equal(nextReadySprint([sprint({ ready: false })], null), null);
    assert.equal(nextReadySprint([sprint({ stories: [] })], null), null);
    assert.equal(nextReadySprint([sprint()], null)?.id, "2026-W51:S6");
  });
});

describe("split and tag (item 61) + planning round (item 60)", () => {
  test("each story becomes plan → research → build, tagged by lane", () => {
    const tasks = splitAndTag(sprint());
    assert.equal(tasks.length, 9);
    assert.deepEqual(tasks.filter((t) => t.storyId.endsWith(":1")).map((t) => t.kind), ["plan", "research", "build"]);
    assert.ok(tasks.every((t) => t.lane === "engine" || t.lane === "ui"));
    const round = startPlanningRound(sprint(), 1_000);
    assert.equal(round.phase, "claiming");
    assert.equal(round.sprintId, "2026-W51:S6");
    assert.equal(round.tasks.length, 9);
    assert.equal(round.openLoops, 0);
  });
});

describe("claim within lanes (item 62)", () => {
  test("engines claim by specialty/lane under the loop cap, with a time lease", () => {
    const round = startPlanningRound(sprint(), 0);
    const { claims, round: next } = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP);
    assert.equal(claims.length, 3); // gemini research, claude build, grok plan
    assert.ok(claims.every((c) => c.expiresAt === CLAIM_TTL_MS));
    assert.equal(next.openLoops, 3);
    assert.ok(next.openLoops <= LOOP_CAP);
    const engines = new Set(claims.map((c) => c.engine));
    assert.deepEqual([...engines].sort(), ["claude", "gemini", "grok"]);
  });

  test("never opens a 5th loop when the cap is 4", () => {
    let round = startPlanningRound(sprint(), 0);
    // Fill to 4 with synthetic claims on distinct tasks.
    const tasks = round.tasks.slice(0, 4);
    round = {
      ...round,
      claims: tasks.map((t, i) => ({
        taskId: t.id,
        engine: (["gemini", "claude", "grok", "gemini"] as const)[i]!,
        lane: t.lane,
        claimedAt: 0,
        expiresAt: CLAIM_TTL_MS,
      })),
      openLoops: 4,
      phase: "building",
    };
    const { claims, round: next } = claimWithinLanes(round, SEATED_ENGINES, 1_000, LOOP_CAP);
    assert.equal(claims.length, 0);
    assert.equal(next.openLoops, 4);
    assert.ok(next.openLoops <= LOOP_CAP);
  });

  test("an expired claim frees a slot for another engine (queue across bots)", () => {
    const round = startPlanningRound(sprint(), 0);
    const first = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    assert.equal(first.openLoops, 3);
    // After the lease, claims drop and engines may claim again.
    const after = claimWithinLanes(first, SEATED_ENGINES, CLAIM_TTL_MS + 1, LOOP_CAP);
    assert.ok(after.claims.length >= 1);
    assert.ok(after.round.openLoops <= LOOP_CAP);
  });
});

describe("stop at pull request (item 69)", () => {
  test("recording PRs for every build task ends the round; merge/deploy stay forbidden", () => {
    let round = startPlanningRound(sprint(), 0);
    round = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    const builds = round.tasks.filter((t) => t.kind === "build");
    for (let i = 0; i < builds.length; i++) {
      round = recordPullRequest(round, `https://github.com/o/r/pull/${i + 1}`, 10_000);
    }
    assert.equal(round.phase, "done");
    assert.ok(stoppedAtPullRequest(round));
    assert.match(round.stopReason!, /person to merge/);
    assert.equal(mayMergeOrDeploy(), false);
  });
});

describe("autopilot tick (free-slot handoff)", () => {
  test("with a free slot and a ready sprint, starts a planning round with no person prompt", () => {
    const action = autopilotTick({
      paused: false,
      openByLane: { engine: 0, ui: 0 },
      maxOpenPerLane: 2,
      readySprints: [sprint()],
      round: null,
      now: 5_000,
    });
    assert.equal(action.kind, "start_round");
    if (action.kind !== "start_round") return;
    assert.equal(action.sprint.id, "2026-W51:S6");
    assert.equal(action.round.phase, "claiming");
    assert.ok(action.round.tasks.length > 0);
  });

  test("no free slot and no active round → noop", () => {
    const action = autopilotTick({
      paused: false,
      openByLane: { engine: 2, ui: 2 },
      maxOpenPerLane: 2,
      readySprints: [sprint()],
      round: null,
      now: 0,
    });
    assert.deepEqual(action, { kind: "noop", reason: "no free build slot" });
  });

  test("paused refuses handoff", () => {
    const action = autopilotTick({
      paused: true,
      openByLane: { engine: 0, ui: 0 },
      maxOpenPerLane: 2,
      readySprints: [sprint()],
      round: null,
      now: 0,
    });
    assert.deepEqual(action, { kind: "noop", reason: "paused" });
  });

  test("after start, the next tick claims under the loop cap of 4", () => {
    const start = autopilotTick({
      paused: false,
      openByLane: { engine: 0, ui: 0 },
      maxOpenPerLane: 2,
      readySprints: [sprint()],
      round: null,
      now: 0,
    });
    assert.equal(start.kind, "start_round");
    if (start.kind !== "start_round") return;
    const claim = autopilotTick({
      paused: false,
      openByLane: { engine: 0, ui: 0 },
      maxOpenPerLane: 2,
      readySprints: [sprint()],
      round: start.round,
      now: 1,
    });
    assert.equal(claim.kind, "claim");
    if (claim.kind !== "claim") return;
    assert.ok(claim.claims.length <= LOOP_CAP);
    assert.ok(claim.round.openLoops <= LOOP_CAP);
  });

  test("at loop cap 4 with live claims, holds for PRs instead of opening a 5th loop", () => {
    const round = startPlanningRound(sprint(), 0);
    const filled = {
      ...round,
      claims: round.tasks.slice(0, 4).map((t, i) => ({
        taskId: t.id,
        engine: (["gemini", "claude", "grok", "gemini"] as const)[i]!,
        lane: t.lane,
        claimedAt: 0,
        expiresAt: CLAIM_TTL_MS,
      })),
      openLoops: 4,
      phase: "building" as const,
    };
    const action = autopilotTick({
      paused: false,
      openByLane: { engine: 0, ui: 0 },
      maxOpenPerLane: 2,
      readySprints: [sprint()],
      round: filled,
      now: 100,
    });
    assert.equal(action.kind, "await_pr");
    if (action.kind !== "await_pr") return;
    assert.equal(action.round.openLoops, 4);
  });
});

describe("readySprintsFromItems + status line", () => {
  test("groups sprint:* rows that are waiting (posted/approved/queued)", () => {
    const ready = readySprintsFromItems([
      { id: "sprint:2026-W51:S6:1", title: "A", status: "posted", lane: "engine", priority: "P0" },
      { id: "sprint:2026-W51:S6:2", title: "B", status: "approved", lane: "ui", priority: "P1" },
      { id: "sprint:2026-W51:S6:3", title: "C", status: "promoted", lane: "engine", priority: "P0" },
      { id: "url:https://x", title: "card", status: "posted" },
    ]);
    assert.equal(ready.length, 1);
    assert.equal(ready[0]!.id, "2026-W51:S6");
    assert.equal(ready[0]!.stories.length, 2);
    assert.equal(ready[0]!.ready, true);
  });

  test("status line names the version, loop cap, and stop-at-PR rule", () => {
    const line = autopilotStatusLine(null, null);
    assert.match(line, /sprint-autopilot-v1/);
    assert.match(line, /loop cap 4/);
    assert.match(line, /stop at PR/);
  });
});
