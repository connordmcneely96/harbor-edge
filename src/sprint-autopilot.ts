/**
 * 640T · Sprint autopilot (runway item 69) + 640P · Planning round (runway item 60)
 * + 640H · Split and tag (runway item 61) + 640I · Claim within lanes (runway item 62).
 *
 * When a build slot is free, the dispatcher hands the next ready sprint to the hub's
 * planning round (item 60). One prompt goes to every seated engine (Gemini, Claude, Grok);
 * each returns a short plan and the tasks it wants. Code merges the plans; ties go to the
 * routing table or to Connor. An approved idea is split and tagged scout/digest/research/
 * spec/code/check (item 61). Engines then claim only tasks in their lane/role under a time
 * lease (item 62 / 640I); stale claims free themselves; Connor reassigns with one command.
 * Research and build stay inside the loop cap / lanes / budget Connor set, and stop at the
 * pull request. A person merges. Never deploys.
 *
 * Pure decisions live here; IntakeBrain (src/intake.ts) makes the calls. Atlas patterns
 * folded into this slice: queue across bots (grokbot-queue), claim-by-lane with time limits
 * (Orca / Paradev / claude-bulkhead), stop at PR, loop cap of 4 (15 Dec ruling), `/fork`
 * when approaches disagree (routing table / Connor).
 */

export const AUTOPILOT_VERSION = "sprint-autopilot-v1";

/** 640P / item 60: one prompt → every seated engine → one merged plan with every task owned. */
export const PLANNING_ROUND_VERSION = "planning-round-v1";

/** 640H / item 61: an approved idea becomes tasks tagged scout…check in the hub. */
export const SPLIT_AND_TAG_VERSION = "split-and-tag-v1";

/** 640I / item 62: engines claim only their lane/role; time lease; Connor reassigns. */
export const CLAIM_WITHIN_LANES_VERSION = "claim-within-lanes-v1";

/** 15 Dec ruling: at most this many concurrent claim/build loops per planning round. */
export const LOOP_CAP = 4;

/** Claim lease (claim-within-lanes / grokbot-queue pattern): silent engines lose the claim. */
export const CLAIM_TTL_MS = 30 * 60_000;

/** Why a claim or reassign is refused (pinned; never a model). */
export type ClaimRejectReason =
  | "unknown_task"
  | "unknown_engine"
  | "out_of_lane"
  | "wrong_role"
  | "already_claimed"
  | "loop_cap"
  | "engine_busy";

export type EngineId = "gemini" | "claude" | "grok";
/** Connor decides ties the routing table cannot break (640P). */
export type OwnerId = EngineId | "connor";
export type Lane = "engine" | "ui";
/**
 * 640H runway tags on every split task (item 61).
 * Engines still claim by ClaimRole (plan/research/build); see TAG_TO_ROLE.
 */
export type TaskKind = "scout" | "digest" | "research" | "spec" | "code" | "check";
/** Engine claim specialty (items 60/62): maps onto groups of TaskKind tags. */
export type ClaimRole = "plan" | "research" | "build";
export type Moscow = "Must" | "Should" | "Could";
export type OwnershipSource = "sole" | "majority" | "routing" | "connor" | "fork";

/** Ordered pipeline for one approved idea / story (640H). */
export const TASK_TAGS: readonly TaskKind[] = ["scout", "digest", "research", "spec", "code", "check"];

/**
 * Map runway tags → claim roles so seated engines (plan/research/build specialties) keep
 * working after the item-61 tag rename.
 */
export const TAG_TO_ROLE: Record<TaskKind, ClaimRole> = {
  scout: "plan",
  digest: "plan",
  spec: "plan",
  research: "research",
  code: "build",
  check: "build",
};

export interface EngineSeat {
  id: EngineId;
  lanes: Lane[];
  specialty: ClaimRole;
}

/** Seated engines for the hub planning round (item 60). */
export const SEATED_ENGINES: EngineSeat[] = [
  { id: "gemini", lanes: ["engine", "ui"], specialty: "research" },
  { id: "claude", lanes: ["engine", "ui"], specialty: "build" },
  { id: "grok", lanes: ["engine"], specialty: "plan" },
];

/**
 * Routing table for ownership ties (640P). Prefer the engine whose specialty matches the
 * task's claim role — Atlas `/fork`: try the approach the table names when engines disagree.
 */
export const ROUTING_TABLE: Record<ClaimRole, EngineId> = {
  plan: "grok",
  research: "gemini",
  build: "claude",
};

/** Preferred owner for a tagged task (role → routing table). */
export function preferredOwner(kind: TaskKind): EngineId {
  return ROUTING_TABLE[TAG_TO_ROLE[kind]];
}

export interface SprintStory {
  id: string;
  title: string;
  lane: Lane;
  moscow: Moscow;
}

/** A sprint the dispatcher may hand off with no person prompt. */
export interface ReadySprint {
  id: string;
  title: string;
  stories: SprintStory[];
  /** Person (or weekly proposal) already marked it ready for autopilot. */
  ready: boolean;
}

export interface TaggedTask {
  id: string;
  sprintId: string;
  storyId: string;
  title: string;
  lane: Lane;
  kind: TaskKind;
  /** Owner from the merged planning round (item 60), when known. */
  owner?: OwnerId;
}

export interface Claim {
  taskId: string;
  engine: EngineId;
  lane: Lane;
  claimedAt: number;
  expiresAt: number;
}

export type RoundPhase = "idle" | "planning" | "claiming" | "building" | "awaiting_pr" | "done" | "capped";

/** One seated engine's reply to the shared planning prompt (640P). */
export interface EnginePlan {
  engine: EngineId;
  /** Short plan / approach for the idea. */
  summary: string;
  /** Task ids this engine wants (from the split/tag backlog). */
  wants: string[];
}

/** A backlog task with a single owner after merge (640P proof). */
export interface OwnedTask {
  id: string;
  title: string;
  lane: Lane;
  kind: TaskKind;
  storyId: string;
  owner: OwnerId;
  source: OwnershipSource;
  /** Engines that wanted this task before merge. */
  claimants: EngineId[];
}

/** One idea → one merged plan; every task owned; stop at the plan (no merge/deploy). */
export interface MergedPlan {
  version: typeof PLANNING_ROUND_VERSION;
  prompt: string;
  enginePlans: EnginePlan[];
  tasks: OwnedTask[];
  /** Task ids left for Connor after the routing table. */
  tiesForConnor: string[];
  loopCap: number;
  /** Item 60 stops here. Autopilot (69) may continue to claim/PR after. */
  stop: "plan";
}

export interface PlanningRound {
  sprintId: string;
  phase: RoundPhase;
  tasks: TaggedTask[];
  claims: Claim[];
  /** Active claim/build loops counting toward LOOP_CAP. */
  openLoops: number;
  /** Pull requests opened for this round (stop here — never merge/deploy). */
  prUrls: string[];
  startedAt: number;
  stopReason?: string;
  /** Shared prompt sent to every seated engine (640P). */
  prompt?: string;
  /** Merged plan with every task owned (640P). */
  mergedPlan?: MergedPlan;
}

export type AutopilotAction =
  | { kind: "noop"; reason: string }
  | { kind: "start_round"; sprint: ReadySprint; round: PlanningRound }
  | { kind: "claim"; claims: Claim[]; round: PlanningRound }
  | { kind: "await_pr"; round: PlanningRound }
  | { kind: "stop"; round: PlanningRound; reason: string };

/** At least one lane has room under MAX_OPEN_PER_LANE. */
export function hasFreeBuildSlot(openByLane: Record<Lane, number>, maxOpenPerLane: number): boolean {
  return (["engine", "ui"] as Lane[]).some((lane) => (openByLane[lane] ?? 0) < maxOpenPerLane);
}

/** Next ready sprint, or null when a round is already active or none are ready. */
export function nextReadySprint(sprints: ReadySprint[], activeSprintId: string | null): ReadySprint | null {
  if (activeSprintId) return null;
  return sprints.find((s) => s.ready && s.stories.length > 0) ?? null;
}

/**
 * Item 61 · Split and tag (640H): each story becomes scout → digest → research →
 * spec → code → check, tagged with the story's lane so claim-within-lanes can match
 * engines via TAG_TO_ROLE. Proof: one approved idea shows as tagged tasks in the hub.
 */
export function splitAndTag(sprint: ReadySprint): TaggedTask[] {
  const order: Record<Moscow, number> = { Must: 0, Should: 1, Could: 2 };
  const stories = [...sprint.stories].sort((a, b) => order[a.moscow] - order[b.moscow] || a.id.localeCompare(b.id));
  const out: TaggedTask[] = [];
  for (const story of stories) {
    for (const kind of TASK_TAGS) {
      out.push({
        id: `${story.id}:${kind}`,
        sprintId: sprint.id,
        storyId: story.id,
        title: `${kind}: ${story.title}`,
        lane: story.lane,
        kind,
      });
    }
  }
  return out;
}

/** One approved idea / merged-plan backlog → tagged tasks; stops at tags (no claim/merge/deploy). */
export interface SplitAndTagResult {
  version: typeof SPLIT_AND_TAG_VERSION;
  idea: string;
  sprintId: string;
  tasks: TaggedTask[];
  tags: readonly TaskKind[];
  loopCap: number;
  /** Item 61 stops here. Planning (60) / claim (62) / autopilot (69) may continue after. */
  stop: "tagged_tasks";
}

/**
 * Proof helper (640H): one approved idea → tagged tasks in hub shape.
 * Uses a synthetic single-story sprint when no sprint is supplied.
 */
export function splitAndTagIdea(
  idea: string,
  opts: { sprint?: ReadySprint | null; stories?: SprintStory[]; loopCap?: number } = {},
): SplitAndTagResult {
  const sprint: ReadySprint = opts.sprint ?? {
    id: "idea",
    title: idea.slice(0, 80) || "idea",
    ready: true,
    stories: opts.stories?.length
      ? opts.stories
      : [{ id: "idea:1", title: idea.slice(0, 120) || "idea", lane: "engine", moscow: "Must" }],
  };
  const tasks = splitAndTag(sprint);
  return {
    version: SPLIT_AND_TAG_VERSION,
    idea: idea.trim() || sprint.title,
    sprintId: sprint.id,
    tasks,
    tags: TASK_TAGS,
    loopCap: opts.loopCap ?? LOOP_CAP,
    stop: "tagged_tasks",
  };
}

/** Whether split/tag produced a complete tagged backlog and stops short of merge/deploy (640H). */
export function stoppedAtTaggedTasks(result: SplitAndTagResult | null | undefined): boolean {
  return !!result
    && result.stop === "tagged_tasks"
    && result.tasks.length > 0
    && result.tasks.every((t) => (TASK_TAGS as readonly string[]).includes(t.kind))
    && mayMergeOrDeploy() === false;
}

/** Snapshot of a live round's tagged backlog for status / chat (640H). */
export function taggedSnapshotFromRound(round: PlanningRound, idea?: string): SplitAndTagResult | null {
  if (!round.tasks.length) return null;
  return {
    version: SPLIT_AND_TAG_VERSION,
    idea: idea ?? round.sprintId,
    sprintId: round.sprintId,
    tasks: round.tasks,
    tags: TASK_TAGS,
    loopCap: LOOP_CAP,
    stop: "tagged_tasks",
  };
}

/** Project-chat / status body: tagged tasks for one approved idea (640H proof). */
export function formatTaggedTasks(result: SplitAndTagResult): string {
  const byTag = TASK_TAGS.map((tag) => {
    const rows = result.tasks.filter((t) => t.kind === tag);
    if (!rows.length) return `- **${tag}:** _(none)_`;
    return `- **${tag}:** ${rows.map((t) => `${t.title} · ${t.lane}`).join("; ")}`;
  });
  return [
    `🏷️ **Split and tag** (${result.version}) — stop at tagged tasks · loop cap ${result.loopCap}`,
    "",
    `Idea: ${result.idea}`,
    "",
    "### Tagged tasks",
    ...byTag,
    "",
    `_Tags: ${TASK_TAGS.join(", ")}. Harbor never merges or deploys from this step._`,
  ].join("\n");
}

/** One shared planning prompt for every seated engine (640P). */
export function planningPrompt(idea: string, sprint?: ReadySprint | null): string {
  const lines = [
    `Planning round (${PLANNING_ROUND_VERSION}). One idea for every seated engine.`,
    `Idea: ${idea.trim() || "(untitled)"}`,
    "Reply with a short plan and the tasks you want. Code merges; ties go to the routing table or Connor.",
    `Loop cap ${LOOP_CAP}. Stop at the plan — never merge, never deploy.`,
  ];
  if (sprint?.stories.length) {
    lines.push("", `Sprint ${sprint.id} — ${sprint.title}:`);
    for (const s of sprint.stories) {
      lines.push(`- [${s.moscow}] ${s.id} · ${s.lane}: ${s.title}`);
    }
  }
  return lines.join("\n");
}

/**
 * Deterministic seat reply when no live model reply is injected (same specialty bias
 * as SEATED_ENGINES). Live Gemini/Claude/Grok calls stay a follow-on.
 */
export function seatEnginePlan(engine: EngineSeat, prompt: string, backlog: TaggedTask[]): EnginePlan {
  const wants = backlog
    .filter((t) => TAG_TO_ROLE[t.kind] === engine.specialty && engine.lanes.includes(t.lane))
    .map((t) => t.id);
  const focus = wants.length ? wants.map((id) => backlog.find((t) => t.id === id)!.title).slice(0, 3).join("; ") : "no matching tasks in my lanes";
  return {
    engine: engine.id,
    summary: `${engine.id} (${engine.specialty}): ${focus}. Prompt hash ${prompt.length}.`,
    wants,
  };
}

/** One prompt → every seated engine; optional injected replies override the seat planner. */
export function collectEnginePlans(
  prompt: string,
  backlog: TaggedTask[],
  engines: EngineSeat[] = SEATED_ENGINES,
  injected?: Partial<Record<EngineId, EnginePlan>>,
): EnginePlan[] {
  return engines.map((seat) => injected?.[seat.id] ?? seatEnginePlan(seat, prompt, backlog));
}

function isEngineId(x: string): x is EngineId {
  return x === "gemini" || x === "claude" || x === "grok";
}

/**
 * Item 60 · Merge engine plans into one owned backlog.
 * - One claimant → that engine (sole).
 * - Several agree on one owner among claimants → majority (or routing when tied).
 * - Tie → ROUTING_TABLE if that engine claimed (or to cover an orphan); else Connor.
 * - Conflicting approaches on the same kind (`/fork`) → routing table; if the preferred
 *   engine did not claim, Connor.
 * Every backlog task ends owned. Loop cap is recorded; claiming enforces it later.
 */
export function mergeEnginePlans(
  prompt: string,
  backlog: TaggedTask[],
  enginePlans: EnginePlan[],
  loopCap: number = LOOP_CAP,
): MergedPlan {
  const claimantsByTask = new Map<string, EngineId[]>();
  for (const t of backlog) claimantsByTask.set(t.id, []);
  for (const plan of enginePlans) {
    for (const id of plan.wants) {
      const list = claimantsByTask.get(id);
      if (list && !list.includes(plan.engine)) list.push(plan.engine);
    }
  }

  // `/fork`: when two+ engines summarize different claim roles for the same story, prefer routing.
  const approachByStory = new Map<string, Set<ClaimRole>>();
  for (const plan of enginePlans) {
    for (const id of plan.wants) {
      const task = backlog.find((t) => t.id === id);
      if (!task) continue;
      if (!approachByStory.has(task.storyId)) approachByStory.set(task.storyId, new Set());
      approachByStory.get(task.storyId)!.add(TAG_TO_ROLE[task.kind]);
    }
  }

  const tiesForConnor: string[] = [];
  const tasks: OwnedTask[] = backlog.map((t) => {
    const claimants = [...(claimantsByTask.get(t.id) ?? [])];
    const preferred = preferredOwner(t.kind);
    const forked = (approachByStory.get(t.storyId)?.size ?? 0) > 1;

    let owner: OwnerId;
    let source: OwnershipSource;

    if (claimants.length === 1) {
      owner = claimants[0]!;
      source = "sole";
    } else if (claimants.length === 0) {
      // Orphan: routing table covers so every task is owned.
      owner = preferred;
      source = "routing";
    } else if (claimants.includes(preferred)) {
      owner = preferred;
      source = forked ? "fork" : claimants.length === enginePlans.length ? "majority" : "routing";
    } else {
      // Claimants disagree and the routing engine did not claim → Connor.
      owner = "connor";
      source = "connor";
      tiesForConnor.push(t.id);
    }

    return {
      id: t.id,
      title: t.title,
      lane: t.lane,
      kind: t.kind,
      storyId: t.storyId,
      owner,
      source,
      claimants,
    };
  });

  return {
    version: PLANNING_ROUND_VERSION,
    prompt,
    enginePlans,
    tasks,
    tiesForConnor,
    loopCap,
    stop: "plan",
  };
}

/** Project-chat / status body: one merged plan with every task owned (640P proof). */
export function formatMergedPlan(plan: MergedPlan): string {
  const owned = plan.tasks.map((t) => `- **${t.owner}** ← \`${t.kind}\` ${t.title} (${t.source}${t.claimants.length ? `; wanted by ${t.claimants.join(",")}` : ""})`);
  const engines = plan.enginePlans.map((p) => `- **${p.engine}:** ${p.summary} · wants ${p.wants.length}`);
  const tagCounts = TASK_TAGS.map((tag) => `${tag} ${plan.tasks.filter((t) => t.kind === tag).length}`).join(", ");
  const ties = plan.tiesForConnor.length
    ? `\nTies for Connor: ${plan.tiesForConnor.join(", ")}`
    : "\nNo open ties.";
  return [
    `📋 **Planning round** (${plan.version}) — stop at plan · loop cap ${plan.loopCap}`,
    `🏷️ **Split and tag** (${SPLIT_AND_TAG_VERSION}): ${tagCounts}`,
    "",
    plan.prompt.split("\n")[1] ?? plan.prompt.slice(0, 120),
    "",
    "### Engine plans",
    ...engines,
    "",
    "### Merged plan (every task owned)",
    ...owned,
    ties,
    "",
    "_Harbor never merges or deploys from this round._",
  ].join("\n");
}

function ownedToTagged(sprintId: string, owned: OwnedTask[]): TaggedTask[] {
  return owned.map((t) => ({
    id: t.id,
    sprintId,
    storyId: t.storyId,
    title: t.title,
    lane: t.lane,
    kind: t.kind,
    owner: t.owner,
  }));
}

export interface StartPlanningOpts {
  /** Override the shared idea text (defaults to sprint title). */
  idea?: string;
  /** Inject live engine replies instead of the deterministic seat planner. */
  enginePlans?: EnginePlan[];
  engines?: EngineSeat[];
  loopCap?: number;
}

/**
 * Item 60 · Planning round: one prompt to every seated engine → merge → every task owned,
 * then enter claiming (item 62). Stops at the plan for merge/deploy (never does either).
 */
export function startPlanningRound(sprint: ReadySprint, now: number, opts: StartPlanningOpts = {}): PlanningRound {
  const backlog = splitAndTag(sprint);
  const idea = opts.idea ?? `${sprint.title}: ${sprint.stories.map((s) => s.title).join("; ")}`;
  const prompt = planningPrompt(idea, sprint);
  const enginePlans = opts.enginePlans
    ?? collectEnginePlans(prompt, backlog, opts.engines ?? SEATED_ENGINES);
  const mergedPlan = mergeEnginePlans(prompt, backlog, enginePlans, opts.loopCap ?? LOOP_CAP);
  return {
    sprintId: sprint.id,
    phase: "claiming",
    prompt,
    mergedPlan,
    tasks: ownedToTagged(sprint.id, mergedPlan.tasks),
    claims: [],
    openLoops: 0,
    prUrls: [],
    startedAt: now,
  };
}

/**
 * Proof helper: one free-form idea → one merged plan with every task owned.
 * Uses a synthetic single-story sprint when no sprint is supplied.
 */
export function planningRoundForIdea(
  idea: string,
  now: number,
  opts: StartPlanningOpts & { stories?: SprintStory[] } = {},
): { plan: MergedPlan; chat: string; round: PlanningRound } {
  const sprint: ReadySprint = {
    id: "idea",
    title: idea.slice(0, 80) || "idea",
    ready: true,
    stories: opts.stories?.length
      ? opts.stories
      : [{ id: "idea:1", title: idea.slice(0, 120) || "idea", lane: "engine", moscow: "Must" }],
  };
  const round = startPlanningRound(sprint, now, { ...opts, idea });
  const plan = round.mergedPlan!;
  return { plan, chat: formatMergedPlan(plan), round };
}

function activeClaims(claims: Claim[], now: number): Claim[] {
  return claims.filter((c) => c.expiresAt > now);
}

function seatById(engines: EngineSeat[], id: EngineId): EngineSeat | undefined {
  return engines.find((e) => e.id === id);
}

/**
 * Item 62 · Lane gate: an engine may claim a task only when (1) the story lane is in
 * its seated lanes and (2) the item-61 tag maps to its claim role via TAG_TO_ROLE.
 */
export function engineMayClaim(engine: EngineSeat, task: TaggedTask): true | ClaimRejectReason {
  if (!engine.lanes.includes(task.lane)) return "out_of_lane";
  if (TAG_TO_ROLE[task.kind] !== engine.specialty) return "wrong_role";
  return true;
}

function phaseAfterClaims(round: PlanningRound, claims: Claim[]): RoundPhase {
  const claimedIds = new Set(claims.map((c) => c.taskId));
  if (!claims.length) return round.phase === "capped" ? "capped" : "claiming";
  return round.tasks.every((t) => claimedIds.has(t.id)) ? "building" : "claiming";
}

/**
 * Item 62 · One engine tries one task. Rejects out-of-lane / wrong-role / occupied /
 * loop-cap / busy-engine. Stops at the claim (no merge/deploy).
 */
export function tryClaim(
  round: PlanningRound,
  engineId: EngineId,
  taskId: string,
  now: number,
  engines: EngineSeat[] = SEATED_ENGINES,
  loopCap: number = LOOP_CAP,
): { ok: true; claim: Claim; round: PlanningRound } | { ok: false; reason: ClaimRejectReason } {
  const engine = seatById(engines, engineId);
  if (!engine) return { ok: false, reason: "unknown_engine" };
  const task = round.tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, reason: "unknown_task" };
  const may = engineMayClaim(engine, task);
  if (may !== true) return { ok: false, reason: may };

  const live = activeClaims(round.claims, now);
  if (live.some((c) => c.taskId === taskId)) return { ok: false, reason: "already_claimed" };
  if (live.some((c) => c.engine === engineId)) return { ok: false, reason: "engine_busy" };
  if (live.length >= loopCap) return { ok: false, reason: "loop_cap" };

  const claim: Claim = {
    taskId,
    engine: engineId,
    lane: task.lane,
    claimedAt: now,
    expiresAt: now + CLAIM_TTL_MS,
  };
  const claims = [...live, claim];
  return {
    ok: true,
    claim,
    round: {
      ...round,
      claims,
      openLoops: claims.length,
      phase: phaseAfterClaims(round, claims),
      stopReason: undefined,
    },
  };
}

/**
 * Item 62 · Connor reassigns with one command: free any live claim on the task and
 * hand it to another engine that may claim that lane + tag role. Fresh TTL; loop cap
 * respected. Never merges or deploys.
 */
export function reassignClaim(
  round: PlanningRound,
  taskId: string,
  toEngineId: EngineId,
  now: number,
  engines: EngineSeat[] = SEATED_ENGINES,
  loopCap: number = LOOP_CAP,
): { ok: true; claim: Claim; round: PlanningRound; previous: EngineId | null } | { ok: false; reason: ClaimRejectReason } {
  const engine = seatById(engines, toEngineId);
  if (!engine) return { ok: false, reason: "unknown_engine" };
  const task = round.tasks.find((t) => t.id === taskId);
  if (!task) return { ok: false, reason: "unknown_task" };
  const may = engineMayClaim(engine, task);
  if (may !== true) return { ok: false, reason: may };

  const live = activeClaims(round.claims, now);
  const previous = live.find((c) => c.taskId === taskId)?.engine ?? null;
  // Drop the task's claim and any claim the target engine already holds (one claim each).
  const kept = live.filter((c) => c.taskId !== taskId && c.engine !== toEngineId);
  if (kept.length >= loopCap) return { ok: false, reason: "loop_cap" };

  const claim: Claim = {
    taskId,
    engine: toEngineId,
    lane: task.lane,
    claimedAt: now,
    expiresAt: now + CLAIM_TTL_MS,
  };
  const claims = [...kept, claim];
  // Ownership follows the reassignment so later claimWithinLanes prefers the new engine.
  const tasks = round.tasks.map((t) => (t.id === taskId ? { ...t, owner: toEngineId as OwnerId } : t));
  const mergedPlan = round.mergedPlan
    ? {
        ...round.mergedPlan,
        tasks: round.mergedPlan.tasks.map((t) =>
          t.id === taskId ? { ...t, owner: toEngineId as OwnerId, source: "connor" as OwnershipSource } : t,
        ),
      }
    : round.mergedPlan;
  return {
    ok: true,
    claim,
    previous,
    round: {
      ...round,
      tasks,
      mergedPlan,
      claims,
      openLoops: claims.length,
      phase: phaseAfterClaims({ ...round, tasks }, claims),
      stopReason: undefined,
    },
  };
}

/** One idea → lane-scoped claims under the loop cap; item 62 stops here (no merge/deploy). */
export interface ClaimRoundResult {
  version: typeof CLAIM_WITHIN_LANES_VERSION;
  idea: string;
  sprintId: string;
  claims: Claim[];
  tasks: TaggedTask[];
  loopCap: number;
  claimTtlMs: number;
  /** Item 62 stops here. Autopilot (69) may continue to PR after. */
  stop: "claims";
}

/** Whether claim-within-lanes produced live claims and stops short of merge/deploy (640I). */
export function stoppedAtClaims(result: ClaimRoundResult | null | undefined): boolean {
  return !!result
    && result.stop === "claims"
    && result.claims.length > 0
    && result.claims.length <= result.loopCap
    && mayMergeOrDeploy() === false;
}

/**
 * Fingerprint of who holds which live claim. Intake posts the claims chat only when this
 * changes, so a 30-minute lease that expires and is taken again by the same engine is silent.
 */
export function claimsHeldKey(round: PlanningRound, now: number): string | null {
  const snap = claimsSnapshotFromRound(round, now);
  if (!snap || !snap.claims.length) return null;
  return [round.sprintId, ...snap.claims.map((c) => `${c.engine}@${c.taskId}`).sort()].join(" ");
}

/** Snapshot of a live round's claims for status / chat (640I). */
export function claimsSnapshotFromRound(round: PlanningRound, now: number, idea?: string): ClaimRoundResult | null {
  const claims = activeClaims(round.claims, now);
  if (!claims.length && !round.tasks.length) return null;
  return {
    version: CLAIM_WITHIN_LANES_VERSION,
    idea: idea ?? round.sprintId,
    sprintId: round.sprintId,
    claims,
    tasks: round.tasks,
    loopCap: LOOP_CAP,
    claimTtlMs: CLAIM_TTL_MS,
    stop: "claims",
  };
}

/** Project-chat / status body: lane claims for one idea (640I proof). */
export function formatClaims(result: ClaimRoundResult): string {
  const rows = result.claims.length
    ? result.claims.map((c) => {
        const task = result.tasks.find((t) => t.id === c.taskId);
        const tag = task?.kind ?? "?";
        const role = task ? TAG_TO_ROLE[task.kind] : "?";
        return `- **${c.engine}** ← \`${tag}\` (${role}) ${task?.title ?? c.taskId} · lane ${c.lane} · ID \`${c.taskId}\` · until +${Math.round((c.expiresAt - c.claimedAt) / 60_000)}m`;
      })
    : ["- _(no live claims)_"];
  return [
    `🔐 **Claim within lanes** (${result.version}) — stop at claims · loop cap ${result.loopCap} · TTL ${Math.round(result.claimTtlMs / 60_000)}m`,
    "",
    `Idea: ${result.idea}`,
    "",
    "### Claims",
    ...rows,
    "",
    "Connor: `@LLD Agent reassign <taskId> <gemini|claude|grok>` (one command).",
    "",
    "_Stale claims free themselves. Harbor never merges or deploys from this step._",
  ].join("\n");
}

/**
 * Proof helper (640I): one idea → planning round → claim within lanes → stop at claims.
 */
export function claimRoundForIdea(
  idea: string,
  now: number,
  opts: StartPlanningOpts & { stories?: SprintStory[] } = {},
): { result: ClaimRoundResult; chat: string; round: PlanningRound } {
  const { round: planned } = planningRoundForIdea(idea, now, opts);
  const { round } = claimWithinLanes(planned, opts.engines ?? SEATED_ENGINES, now, opts.loopCap ?? LOOP_CAP);
  const result: ClaimRoundResult = {
    version: CLAIM_WITHIN_LANES_VERSION,
    idea: idea.trim() || planned.sprintId,
    sprintId: round.sprintId,
    claims: activeClaims(round.claims, now),
    tasks: round.tasks,
    loopCap: opts.loopCap ?? LOOP_CAP,
    claimTtlMs: CLAIM_TTL_MS,
    stop: "claims",
  };
  return { result, chat: formatClaims(result), round };
}

/**
 * Item 62 · Claim within lanes: each seated engine claims the next unclaimed task
 * that matches its specialty and lane (preferring tasks it owns from the merged plan),
 * under LOOP_CAP, with a time lease. Out-of-lane / wrong-role tasks are never claimed.
 * Expired claims free the slot (queue-across-bots / grokbot-queue pattern).
 */
export function claimWithinLanes(
  round: PlanningRound,
  engines: EngineSeat[] = SEATED_ENGINES,
  now: number,
  loopCap: number = LOOP_CAP,
): { claims: Claim[]; round: PlanningRound } {
  const live = activeClaims(round.claims, now);
  const claimedIds = new Set(live.map((c) => c.taskId));
  const room = Math.max(0, loopCap - live.length);
  const fresh: Claim[] = [];
  if (room === 0) {
    const next: PlanningRound = {
      ...round,
      claims: live,
      openLoops: live.length,
      phase: live.length ? "building" : "capped",
      stopReason: live.length ? round.stopReason : `loop cap ${loopCap}`,
    };
    return { claims: [], round: next };
  }

  for (const engine of engines) {
    if (fresh.length >= room) break;
    if (live.some((c) => c.engine === engine.id) || fresh.some((c) => c.engine === engine.id)) continue;
    const fit = (t: TaggedTask) => !claimedIds.has(t.id) && engineMayClaim(engine, t) === true;
    const owned = round.tasks.find((t) => fit(t) && t.owner === engine.id);
    const task = owned
      ?? round.tasks.find((t) => fit(t) && (!t.owner || t.owner === engine.id || !isEngineId(t.owner)));
    if (!task) continue;
    const claim: Claim = {
      taskId: task.id,
      engine: engine.id,
      lane: task.lane,
      claimedAt: now,
      expiresAt: now + CLAIM_TTL_MS,
    };
    fresh.push(claim);
    claimedIds.add(task.id);
  }

  const claims = [...live, ...fresh];
  return {
    claims: fresh,
    round: {
      ...round,
      claims,
      openLoops: claims.length,
      phase: phaseAfterClaims(round, claims),
      stopReason: undefined,
    },
  };
}

/**
 * A pull request opened for a claimed build task. Autopilot stops at the PR —
 * never merges, never deploys (pinned).
 */
export function recordPullRequest(round: PlanningRound, prUrl: string, now: number): PlanningRound {
  const urls = round.prUrls.includes(prUrl) ? round.prUrls : [...round.prUrls, prUrl];
  // Item 61: `code` is the build-equivalent tag; one PR per code task ends the round.
  const buildTasks = round.tasks.filter((t) => t.kind === "code");
  const done = buildTasks.length > 0 && urls.length >= buildTasks.length;
  return {
    ...round,
    prUrls: urls,
    claims: activeClaims(round.claims, now),
    openLoops: activeClaims(round.claims, now).length,
    phase: done ? "done" : "awaiting_pr",
    stopReason: done ? "pull requests opened; waiting for a person to merge" : round.stopReason,
  };
}

/** Pinned: autopilot never merges and never deploys. */
export function mayMergeOrDeploy(): false {
  return false;
}

/** Whether this progress state means "stop at PR" (success for item 69). */
export function stoppedAtPullRequest(round: PlanningRound): boolean {
  return round.phase === "done" && round.prUrls.length > 0 && mayMergeOrDeploy() === false;
}

/** Whether the planning round produced a complete owned plan and stops short of merge/deploy (640P). */
export function stoppedAtPlan(plan: MergedPlan | null | undefined): boolean {
  return !!plan && plan.stop === "plan" && plan.tasks.length > 0 && plan.tasks.every((t) => !!t.owner) && mayMergeOrDeploy() === false;
}

export interface AutopilotTickInput {
  paused: boolean;
  openByLane: Record<Lane, number>;
  maxOpenPerLane: number;
  readySprints: ReadySprint[];
  round: PlanningRound | null;
  now: number;
  loopCap?: number;
}

/**
 * Item 69 · one dispatcher tick: free slot → next ready sprint → planning round →
 * claim within lanes → await PRs → stop. Never merge/deploy.
 */
export function autopilotTick(input: AutopilotTickInput): AutopilotAction {
  const loopCap = input.loopCap ?? LOOP_CAP;
  if (input.paused) return { kind: "noop", reason: "paused" };

  let round = input.round;

  if (round && (round.phase === "done" || round.phase === "capped")) {
    return { kind: "stop", round, reason: round.stopReason ?? round.phase };
  }

  if (round && (round.phase === "awaiting_pr" || (round.phase === "building" && round.prUrls.length > 0))) {
    return { kind: "await_pr", round };
  }

  if (!hasFreeBuildSlot(input.openByLane, input.maxOpenPerLane) && !round) {
    return { kind: "noop", reason: "no free build slot" };
  }

  if (!round) {
    const sprint = nextReadySprint(input.readySprints, null);
    if (!sprint) return { kind: "noop", reason: "no ready sprint" };
    round = startPlanningRound(sprint, input.now, { loopCap });
    return { kind: "start_round", sprint, round };
  }

  // At the loop cap with live claims: hold — do not start a 5th loop; wait for PR or lease expiry.
  const live = activeClaims(round.claims, input.now);
  if (live.length >= loopCap) {
    return { kind: "await_pr", round: { ...round, claims: live, openLoops: live.length, phase: "awaiting_pr" } };
  }

  const { claims, round: next } = claimWithinLanes(round, SEATED_ENGINES, input.now, loopCap);
  if (claims.length) return { kind: "claim", claims, round: next };
  if (next.phase === "capped") return { kind: "stop", round: next, reason: next.stopReason ?? `loop cap ${loopCap}` };
  if (next.claims.length) return { kind: "await_pr", round: { ...next, phase: next.phase === "building" ? "awaiting_pr" : next.phase } };
  return { kind: "noop", reason: "nothing to claim" };
}

/** One-line status for "@LLD Agent status" and /_intake/status. */
export function autopilotStatusLine(
  round: PlanningRound | null,
  last?: { at: string; outcome: string } | null,
  laneLimit?: number,
): string {
  // Harbor can only read its own lane limit. The sprint train's slots are the GitHub variable DISPATCH_CAP.
  const slots = laneLimit ? ` Harbor lane limit ${laneLimit}. Sprint train slots: DISPATCH_CAP on GitHub (default 4).` : "";
  const base = `Sprint autopilot (${AUTOPILOT_VERSION}): loop cap ${LOOP_CAP}, stop at PR.${slots}`;
  const tagBit = round?.tasks.length
    ? ` Split and tag (${SPLIT_AND_TAG_VERSION}): ${round.tasks.length} tagged (${TASK_TAGS.join("/")}).`
    : "";
  const planBit = round?.mergedPlan
    ? ` Planning round (${PLANNING_ROUND_VERSION}): ${round.mergedPlan.tasks.length} tasks owned` +
      (round.mergedPlan.tiesForConnor.length ? `, ${round.mergedPlan.tiesForConnor.length} for Connor` : ", no ties") +
      "."
    : "";
  const claimBit = round
    ? ` Claim within lanes (${CLAIM_WITHIN_LANES_VERSION}): ${round.openLoops} live · TTL ${Math.round(CLAIM_TTL_MS / 60_000)}m.`
    : "";
  if (!round && !last) return `${base} Idle.`;
  if (!round) return `${base} Last: ${last!.outcome} (${last!.at.slice(11, 16)}Z).`;
  const prs = round.prUrls.length ? `; ${round.prUrls.length} PR(s)` : "";
  return `${base}${tagBit}${planBit}${claimBit} Round ${round.sprintId} · ${round.phase} · ${round.openLoops}/${LOOP_CAP} loops${prs}${round.stopReason ? ` · ${round.stopReason}` : ""}.`;
}

/**
 * Group sprint:* items into ReadySprint rows. A group is ready when every story
 * is approved/queued by a person (waiting for a free slot / autopilot) and none
 * are promoted yet. A `posted` story has no approval, so it starts nothing.
 */
export function readySprintsFromItems(
  rows: { id: string; title: string; status: string; lane?: string; priority?: string }[],
): ReadySprint[] {
  const groups = new Map<string, SprintStory[]>();
  const titles = new Map<string, string>();
  for (const r of rows) {
    if (!r.id.startsWith("sprint:")) continue;
    if (!["approved", "queued"].includes(r.status)) continue;
    const parts = r.id.split(":");
    // sprint:WEEK:SESSION:N
    if (parts.length < 4) continue;
    const groupId = `${parts[1]}:${parts[2]}`;
    const lane: Lane = r.lane === "ui" ? "ui" : "engine";
    const moscow: Moscow = r.priority === "P0" ? "Must" : r.priority === "P1" ? "Should" : "Could";
    if (!groups.has(groupId)) groups.set(groupId, []);
    groups.get(groupId)!.push({ id: r.id, title: r.title || r.id, lane, moscow });
    titles.set(groupId, `${parts[2]} · ${parts[1]}`);
  }
  return [...groups.entries()].map(([id, stories]) => ({
    id,
    title: titles.get(id) ?? id,
    stories,
    ready: stories.length > 0,
  }));
}
