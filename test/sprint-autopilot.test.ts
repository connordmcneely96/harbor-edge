// 640T · Sprint autopilot (item 69) + 640P · Planning round (item 60)
// + 640H · Split and tag (item 61) + 640I · Claim within lanes (item 62).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  AUTOPILOT_VERSION,
  CLAIM_TTL_MS,
  CLAIM_WITHIN_LANES_VERSION,
  LOOP_CAP,
  PLANNING_ROUND_VERSION,
  ROUTING_TABLE,
  SEATED_ENGINES,
  SPLIT_AND_TAG_VERSION,
  TAG_TO_ROLE,
  TASK_TAGS,
  autopilotStatusLine,
  autopilotTick,
  claimRoundForIdea,
  claimsHeldKey,
  claimWithinLanes,
  collectEnginePlans,
  engineMayClaim,
  formatClaims,
  formatMergedPlan,
  formatTaggedTasks,
  hasFreeBuildSlot,
  mayMergeOrDeploy,
  mergeEnginePlans,
  nextReadySprint,
  planningPrompt,
  planningRoundForIdea,
  preferredOwner,
  readySprintsFromItems,
  reassignClaim,
  recordPullRequest,
  seatEnginePlan,
  splitAndTag,
  splitAndTagIdea,
  startPlanningRound,
  stoppedAtClaims,
  stoppedAtPlan,
  stoppedAtPullRequest,
  stoppedAtTaggedTasks,
  tryClaim,
  type EnginePlan,
  type ReadySprint,
  type TaggedTask,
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
  test("loop cap stays 4; versions pinned; merge/deploy are forbidden", () => {
    assert.equal(LOOP_CAP, 4);
    assert.equal(AUTOPILOT_VERSION, "sprint-autopilot-v1");
    assert.equal(PLANNING_ROUND_VERSION, "planning-round-v1");
    assert.equal(SPLIT_AND_TAG_VERSION, "split-and-tag-v1");
    assert.equal(CLAIM_WITHIN_LANES_VERSION, "claim-within-lanes-v1");
    assert.equal(mayMergeOrDeploy(), false);
    assert.equal(SEATED_ENGINES.map((e) => e.id).join(","), "gemini,claude,grok");
    assert.deepEqual(ROUTING_TABLE, { plan: "grok", research: "gemini", build: "claude" });
    assert.deepEqual([...TASK_TAGS], ["scout", "digest", "research", "spec", "code", "check"]);
    assert.equal(preferredOwner("scout"), "grok");
    assert.equal(preferredOwner("research"), "gemini");
    assert.equal(preferredOwner("code"), "claude");
    assert.equal(TAG_TO_ROLE.spec, "plan");
    assert.equal(TAG_TO_ROLE.check, "build");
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

describe("split and tag (item 61 / 640H)", () => {
  test("each story becomes scout → digest → research → spec → code → check, tagged by lane", () => {
    const tasks = splitAndTag(sprint());
    assert.equal(tasks.length, 18); // 3 stories × 6 tags
    assert.deepEqual(
      tasks.filter((t) => t.storyId.endsWith(":1")).map((t) => t.kind),
      ["scout", "digest", "research", "spec", "code", "check"],
    );
    assert.ok(tasks.every((t) => t.lane === "engine" || t.lane === "ui"));
    assert.ok(tasks.every((t) => (TASK_TAGS as readonly string[]).includes(t.kind)));
  });

  test("one approved idea shows as tagged tasks (hub proof); stops at tags", () => {
    const result = splitAndTagIdea("Ship a run ledger for session S6");
    assert.equal(result.version, SPLIT_AND_TAG_VERSION);
    assert.equal(result.stop, "tagged_tasks");
    assert.equal(result.loopCap, LOOP_CAP);
    assert.deepEqual([...result.tags], [...TASK_TAGS]);
    assert.equal(result.tasks.length, 6);
    assert.deepEqual(result.tasks.map((t) => t.kind), [...TASK_TAGS]);
    assert.ok(stoppedAtTaggedTasks(result));
    assert.equal(mayMergeOrDeploy(), false);
    const chat = formatTaggedTasks(result);
    assert.match(chat, /split-and-tag-v1/);
    assert.match(chat, /stop at tagged tasks/);
    for (const tag of TASK_TAGS) assert.match(chat, new RegExp(`\\*\\*${tag}:\\*\\*`));
    assert.match(chat, /never merges or deploys/i);
  });

  test("a merged plan / ready sprint splits into the same six tags per story", () => {
    const result = splitAndTagIdea("Ledger sprint", { sprint: sprint() });
    assert.equal(result.tasks.length, 18);
    for (const tag of TASK_TAGS) {
      assert.equal(result.tasks.filter((t) => t.kind === tag).length, 3);
    }
    assert.ok(stoppedAtTaggedTasks(result));
  });

  test("loop cap 4 is recorded on the split result (claim enforces it later)", () => {
    const result = splitAndTagIdea("cap", { loopCap: LOOP_CAP, sprint: sprint() });
    assert.equal(result.loopCap, 4);
    assert.ok(result.tasks.length > LOOP_CAP);
    const round = startPlanningRound(sprint(), 0);
    const { claims, round: next } = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP);
    assert.ok(claims.length <= LOOP_CAP);
    assert.ok(next.openLoops <= LOOP_CAP);
  });
});

describe("planning round (item 60 / 640P)", () => {
  test("one prompt goes to every seated engine; each returns a short plan and wanted tasks", () => {
    const backlog = splitAndTag(sprint());
    const prompt = planningPrompt("Ship the run ledger", sprint());
    assert.match(prompt, /Planning round \(planning-round-v1\)/);
    assert.match(prompt, /Ship the run ledger/);
    const plans = collectEnginePlans(prompt, backlog);
    assert.equal(plans.length, 3);
    assert.deepEqual(plans.map((p) => p.engine).sort(), ["claude", "gemini", "grok"]);
    for (const p of plans) {
      assert.ok(p.summary.length > 10);
      assert.ok(p.wants.length >= 1);
      assert.ok(p.wants.every((id) => backlog.some((t) => t.id === id)));
    }
    // Specialty bias via TAG_TO_ROLE: grok wants plan-role tags, gemini research, claude build-role.
    assert.ok(plans.find((p) => p.engine === "grok")!.wants.every((id) => /:(scout|digest|spec)$/.test(id)));
    assert.ok(plans.find((p) => p.engine === "gemini")!.wants.every((id) => id.endsWith(":research")));
    assert.ok(plans.find((p) => p.engine === "claude")!.wants.every((id) => /:(code|check)$/.test(id)));
  });

  test("code merges plans; every task is owned; stop is plan (no merge/deploy)", () => {
    const { plan, chat, round } = planningRoundForIdea("Add a run ledger for session S6", 1_000, {
      stories: sprint().stories,
    });
    assert.equal(plan.version, PLANNING_ROUND_VERSION);
    assert.equal(plan.stop, "plan");
    assert.equal(plan.loopCap, LOOP_CAP);
    assert.equal(plan.enginePlans.length, 3);
    assert.ok(plan.tasks.length >= 18); // 3 stories × 6 tags
    assert.ok(plan.tasks.every((t) => t.owner === "gemini" || t.owner === "claude" || t.owner === "grok" || t.owner === "connor"));
    assert.ok(plan.tasks.every((t) => (TASK_TAGS as readonly string[]).includes(t.kind)));
    assert.ok(stoppedAtPlan(plan));
    assert.equal(mayMergeOrDeploy(), false);
    assert.match(chat, /Merged plan \(every task owned\)/);
    assert.match(chat, /split-and-tag-v1/);
    assert.match(chat, /never merges or deploys/i);
    assert.equal(round.phase, "claiming");
    assert.ok(round.mergedPlan);
    assert.ok(round.tasks.every((t) => t.owner));
  });

  test("ties go to the routing table when the preferred engine claimed", () => {
    const backlog = splitAndTag(sprint());
    const buildTask = backlog.find((t) => t.kind === "code" && t.lane === "engine")!;
    const plans: EnginePlan[] = [
      { engine: "gemini", summary: "I want to build it", wants: [buildTask.id] },
      { engine: "claude", summary: "I should build it", wants: [buildTask.id] },
      { engine: "grok", summary: "I also want the build", wants: [buildTask.id] },
    ];
    const merged = mergeEnginePlans("tie on build", backlog, plans);
    const owned = merged.tasks.find((t) => t.id === buildTask.id)!;
    assert.equal(owned.owner, ROUTING_TABLE.build); // claude
    assert.ok(owned.source === "routing" || owned.source === "majority" || owned.source === "fork");
    assert.ok(!merged.tiesForConnor.includes(buildTask.id));
  });

  test("ties go to Connor when claimants disagree and the routing engine did not claim", () => {
    const backlog: TaggedTask[] = [
      { id: "x:research", sprintId: "x", storyId: "x:1", title: "research: X", lane: "engine", kind: "research" },
    ];
    // Preferred for research is gemini, but only claude + grok claim → Connor.
    const plans: EnginePlan[] = [
      { engine: "claude", summary: "mine", wants: ["x:research"] },
      { engine: "grok", summary: "mine too", wants: ["x:research"] },
      { engine: "gemini", summary: "sitting out", wants: [] },
    ];
    const merged = mergeEnginePlans("connor tie", backlog, plans);
    assert.equal(merged.tasks[0]!.owner, "connor");
    assert.equal(merged.tasks[0]!.source, "connor");
    assert.deepEqual(merged.tiesForConnor, ["x:research"]);
  });

  test("orphans (no claimants) are covered by the routing table so every task is owned", () => {
    const backlog = splitAndTag(sprint());
    const plans: EnginePlan[] = SEATED_ENGINES.map((e) => ({ engine: e.id, summary: "empty", wants: [] }));
    const merged = mergeEnginePlans("orphans", backlog, plans);
    assert.ok(merged.tasks.every((t) => t.owner === preferredOwner(t.kind)));
    assert.ok(merged.tasks.every((t) => t.source === "routing"));
    assert.equal(merged.tiesForConnor.length, 0);
    assert.ok(stoppedAtPlan(merged));
  });

  test("injected engine replies override the seat planner (multi-engine path)", () => {
    const backlog = splitAndTag(sprint());
    const prompt = planningPrompt("custom", sprint());
    const injected = {
      grok: { engine: "grok" as const, summary: "Grok fork: plan only the Must", wants: ["sprint:2026-W51:S6:1:scout"] },
      gemini: seatEnginePlan(SEATED_ENGINES[0]!, prompt, backlog),
      claude: seatEnginePlan(SEATED_ENGINES[1]!, prompt, backlog),
    };
    const plans = collectEnginePlans(prompt, backlog, SEATED_ENGINES, injected);
    assert.equal(plans.find((p) => p.engine === "grok")!.wants.length, 1);
    const round = startPlanningRound(sprint(), 0, { enginePlans: plans });
    assert.ok(round.mergedPlan!.enginePlans.some((p) => p.summary.includes("Grok fork")));
  });

  test("startPlanningRound attaches the merged plan and respects loop cap 4 at claim time", () => {
    const round = startPlanningRound(sprint(), 1_000);
    assert.equal(round.mergedPlan!.loopCap, 4);
    assert.ok(round.tasks.length > LOOP_CAP); // backlog can exceed the cap
    const { claims, round: next } = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP);
    assert.ok(claims.length <= LOOP_CAP);
    assert.ok(next.openLoops <= LOOP_CAP);
  });

  test("formatMergedPlan is project-chat shaped", () => {
    const { chat } = planningRoundForIdea("Ship ledger", 0, { stories: sprint().stories });
    assert.match(chat, /Planning round/);
    assert.match(chat, /Engine plans/);
    assert.match(chat, /\*\*(gemini|claude|grok|connor)\*\*/);
  });
});

describe("claim within lanes (item 62 / 640I)", () => {
  test("engines claim by specialty/lane under the loop cap, with a time lease", () => {
    const round = startPlanningRound(sprint(), 0);
    const { claims, round: next } = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP);
    assert.equal(claims.length, 3); // gemini research, claude code/check, grok scout/digest/spec
    assert.ok(claims.every((c) => c.expiresAt === CLAIM_TTL_MS));
    assert.equal(next.openLoops, 3);
    assert.ok(next.openLoops <= LOOP_CAP);
    const engines = new Set(claims.map((c) => c.engine));
    assert.deepEqual([...engines].sort(), ["claude", "gemini", "grok"]);
    for (const c of claims) {
      const task = round.tasks.find((t) => t.id === c.taskId)!;
      assert.equal(TAG_TO_ROLE[task.kind], SEATED_ENGINES.find((e) => e.id === c.engine)!.specialty);
      assert.ok(SEATED_ENGINES.find((e) => e.id === c.engine)!.lanes.includes(c.lane));
    }
  });

  test("two engines claim different tasks from one idea", () => {
    const { result, chat, round } = claimRoundForIdea("One idea, two claims", 0, {
      stories: [{ id: "idea:1", title: "Shared idea", lane: "engine", moscow: "Must" }],
    });
    assert.equal(result.version, CLAIM_WITHIN_LANES_VERSION);
    assert.equal(result.stop, "claims");
    assert.ok(result.claims.length >= 2);
    assert.ok(stoppedAtClaims(result));
    assert.equal(mayMergeOrDeploy(), false);
    const engines = new Set(result.claims.map((c) => c.engine));
    const tasks = new Set(result.claims.map((c) => c.taskId));
    assert.ok(engines.size >= 2, "at least two engines");
    assert.equal(tasks.size, result.claims.length, "each claim is a different task");
    assert.match(chat, /claim-within-lanes-v1/);
    assert.match(chat, /stop at claims/);
    assert.match(chat, /reassign/);
    assert.equal(round.prUrls.length, 0);
  });

  test("lane enforcement rejects out-of-lane and wrong-role claims", () => {
    const round = startPlanningRound(sprint(), 0);
    const grok = SEATED_ENGINES.find((e) => e.id === "grok")!;
    const gemini = SEATED_ENGINES.find((e) => e.id === "gemini")!;
    const uiScout = round.tasks.find((t) => t.kind === "scout" && t.lane === "ui")!;
    const engineCode = round.tasks.find((t) => t.kind === "code" && t.lane === "engine")!;
    // Grok is seated on engine only → ui lane is out_of_lane.
    assert.equal(engineMayClaim(grok, uiScout), "out_of_lane");
    const badLane = tryClaim(round, "grok", uiScout.id, 0);
    assert.equal(badLane.ok, false);
    if (!badLane.ok) assert.equal(badLane.reason, "out_of_lane");
    // Gemini's specialty is research → code tag is wrong_role.
    assert.equal(engineMayClaim(gemini, engineCode), "wrong_role");
    const badRole = tryClaim(round, "gemini", engineCode.id, 0);
    assert.equal(badRole.ok, false);
    if (!badRole.ok) assert.equal(badRole.reason, "wrong_role");
    // A matching claim succeeds.
    const engineResearch = round.tasks.find((t) => t.kind === "research" && t.lane === "engine")!;
    const ok = tryClaim(round, "gemini", engineResearch.id, 0);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.claim.engine, "gemini");
      assert.equal(ok.claim.expiresAt, CLAIM_TTL_MS);
    }
  });

  test("a stale claim frees itself past its time limit", () => {
    const round = startPlanningRound(sprint(), 0);
    const first = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    assert.equal(first.openLoops, 3);
    const stillLive = tryClaim(first, "gemini", first.claims[0]!.taskId, 1_000);
    assert.equal(stillLive.ok, false);
    if (!stillLive.ok) assert.equal(stillLive.reason, "already_claimed");
    // After the lease, claims drop and engines may claim again.
    const after = claimWithinLanes(first, SEATED_ENGINES, CLAIM_TTL_MS + 1, LOOP_CAP);
    assert.ok(after.claims.length >= 1);
    assert.ok(after.round.openLoops <= LOOP_CAP);
    assert.ok(after.round.claims.every((c) => c.claimedAt === CLAIM_TTL_MS + 1));
  });

  test("Connor reassigns with one command to an in-lane engine", () => {
    let round = startPlanningRound(sprint(), 0);
    round = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    const research = round.claims.find((c) => {
      const t = round.tasks.find((x) => x.id === c.taskId);
      return t?.kind === "research";
    });
    assert.ok(research);
    // Gemini holds research; reassign to… gemini is a no-op refresh; pick another research-capable seat.
    // Only gemini has specialty research — reassign to gemini after freeing via stale, then prove wrong target.
    const bad = reassignClaim(round, research!.taskId, "claude", 5_000);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.reason, "wrong_role");

    // Reassign a plan-role (scout) claim from grok onto… only grok has plan specialty on engine.
    // For a successful reassign: invent a second plan seat by temporarily seating claude as plan? Better:
    // reassign the same engine (refresh) or use a task owned by gemini on research and "reassign" after
    // clearing — prove previous is recorded when moving between two research-capable engines.
    const researchSeats = [
      { id: "gemini" as const, lanes: ["engine", "ui"] as ("engine" | "ui")[], specialty: "research" as const },
      { id: "claude" as const, lanes: ["engine", "ui"] as ("engine" | "ui")[], specialty: "research" as const },
      { id: "grok" as const, lanes: ["engine"] as ("engine" | "ui")[], specialty: "plan" as const },
    ];
    const dual = startPlanningRound(sprint(), 0, { engines: researchSeats });
    const claimed = claimWithinLanes(dual, researchSeats, 0, LOOP_CAP).round;
    const geminiClaim = claimed.claims.find((c) => c.engine === "gemini");
    assert.ok(geminiClaim);
    const moved = reassignClaim(claimed, geminiClaim!.taskId, "claude", 10_000, researchSeats);
    assert.equal(moved.ok, true);
    if (moved.ok) {
      assert.equal(moved.previous, "gemini");
      assert.equal(moved.claim.engine, "claude");
      assert.equal(moved.claim.taskId, geminiClaim!.taskId);
      assert.equal(moved.claim.claimedAt, 10_000);
      assert.equal(moved.claim.expiresAt, 10_000 + CLAIM_TTL_MS);
      assert.ok(!moved.round.claims.some((c) => c.engine === "gemini" && c.taskId === geminiClaim!.taskId));
      assert.equal(moved.round.tasks.find((t) => t.id === geminiClaim!.taskId)!.owner, "claude");
    }
  });

  test("never opens a 5th loop when the cap is 4", () => {
    let round = startPlanningRound(sprint(), 0);
    // Fill to 4 with synthetic claims on distinct tasks (same engine ok for the cap check).
    const tasks = round.tasks.slice(0, 4);
    round = {
      ...round,
      claims: tasks.map((t) => ({
        taskId: t.id,
        engine: "gemini" as const,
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
    // Claude is free and the task matches build role, but the loop cap is full.
    const codeTask = round.tasks.find((t) => t.kind === "code" && !tasks.some((x) => x.id === t.id))!;
    const over = tryClaim(round, "claude", codeTask.id, 1_000);
    assert.equal(over.ok, false);
    if (!over.ok) assert.equal(over.reason, "loop_cap");
  });

  test("an expired claim frees a slot for another engine (queue across bots)", () => {
    const round = startPlanningRound(sprint(), 0);
    const first = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    assert.equal(first.openLoops, 3);
    const after = claimWithinLanes(first, SEATED_ENGINES, CLAIM_TTL_MS + 1, LOOP_CAP);
    assert.ok(after.claims.length >= 1);
    assert.ok(after.round.openLoops <= LOOP_CAP);
  });

  test("engines prefer tasks they own from the merged plan", () => {
    const round = startPlanningRound(sprint(), 0);
    const { claims } = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP);
    for (const c of claims) {
      const task = round.tasks.find((t) => t.id === c.taskId)!;
      assert.equal(task.owner, c.engine);
    }
  });

  test("formatClaims is project-chat shaped and stops at claims", () => {
    const { result, chat } = claimRoundForIdea("Ship ledger claims", 0, { stories: sprint().stories });
    assert.match(formatClaims(result), /Claim within lanes/);
    assert.match(chat, /never merges or deploys/i);
    assert.ok(stoppedAtClaims(result));
    for (const c of result.claims) assert.match(chat, new RegExp(`ID \`${c.taskId}\``));
  });

  test("claimsHeldKey is unchanged when the same engines retake the same tasks after a lease", () => {
    const round = startPlanningRound(sprint(), 0);
    const first = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    const key = claimsHeldKey(first, 0);
    assert.ok(key);
    const after = claimWithinLanes(first, SEATED_ENGINES, CLAIM_TTL_MS + 1, LOOP_CAP).round;
    assert.equal(claimsHeldKey(after, CLAIM_TTL_MS + 1), key);
    const researchSeats = [
      { id: "gemini" as const, lanes: ["engine", "ui"] as ("engine" | "ui")[], specialty: "research" as const },
      { id: "claude" as const, lanes: ["engine", "ui"] as ("engine" | "ui")[], specialty: "research" as const },
      { id: "grok" as const, lanes: ["engine"] as ("engine" | "ui")[], specialty: "plan" as const },
    ];
    const dual = claimWithinLanes(startPlanningRound(sprint(), 0, { engines: researchSeats }), researchSeats, 0, LOOP_CAP).round;
    const geminiClaim = dual.claims.find((c) => c.engine === "gemini");
    assert.ok(geminiClaim);
    const moved = reassignClaim(dual, geminiClaim!.taskId, "claude", 10_000, researchSeats);
    assert.equal(moved.ok, true);
    if (moved.ok) assert.notEqual(claimsHeldKey(moved.round, 10_000), claimsHeldKey(dual, 0));
  });
});

describe("stop at pull request (item 69)", () => {
  test("recording PRs for every code task ends the round; merge/deploy stay forbidden", () => {
    let round = startPlanningRound(sprint(), 0);
    round = claimWithinLanes(round, SEATED_ENGINES, 0, LOOP_CAP).round;
    const builds = round.tasks.filter((t) => t.kind === "code");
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
    assert.ok(action.round.mergedPlan);
    assert.ok(stoppedAtPlan(action.round.mergedPlan));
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
  test("groups only person-approved sprint:* rows (approved/queued); posted starts nothing", () => {
    const ready = readySprintsFromItems([
      { id: "sprint:2026-W51:S6:1", title: "A", status: "posted", lane: "engine", priority: "P0" },
      { id: "sprint:2026-W51:S6:2", title: "B", status: "approved", lane: "ui", priority: "P1" },
      { id: "sprint:2026-W51:S6:3", title: "C", status: "promoted", lane: "engine", priority: "P0" },
      { id: "url:https://x", title: "card", status: "posted" },
    ]);
    assert.equal(ready.length, 1);
    assert.equal(ready[0]!.id, "2026-W51:S6");
    assert.equal(ready[0]!.stories.length, 1);
    assert.equal(ready[0]!.ready, true);
  });

  test("a posted story starts nothing; the same story is ready once approved", () => {
    const row = { id: "sprint:2026-W51:S7:1", title: "A", lane: "engine", priority: "P0" };
    assert.equal(readySprintsFromItems([{ ...row, status: "posted" }]).length, 0);
    assert.equal(readySprintsFromItems([{ ...row, status: "approved" }]).length, 1);
    assert.equal(readySprintsFromItems([{ ...row, status: "queued" }]).length, 1);
  });

  test("status line keeps Harbor's lane limit apart from the train's slots", () => {
    assert.match(autopilotStatusLine(null, null, 2), /loop cap 4.*Harbor lane limit 2\..*DISPATCH_CAP on GitHub/);
  });

  test("status line names the versions, loop cap, split-and-tag, planning round, claims, and stop-at-PR rule", () => {
    const idle = autopilotStatusLine(null, null);
    assert.match(idle, /sprint-autopilot-v1/);
    assert.match(idle, /loop cap 4/);
    assert.match(idle, /stop at PR/);
    const round = startPlanningRound(sprint(), 0);
    const line = autopilotStatusLine(round, null);
    assert.match(line, /split-and-tag-v1/);
    assert.match(line, /scout\/digest\/research\/spec\/code\/check/);
    assert.match(line, /planning-round-v1/);
    assert.match(line, /tasks owned/);
    assert.match(line, /claim-within-lanes-v1/);
  });
});
