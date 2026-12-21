/**
 * 640T · Sprint autopilot (runway item 69).
 *
 * When a build slot is free, the dispatcher hands the next ready sprint to the hub's
 * planning round (item 60). The seated engines (Gemini, Claude, Grok) plan, split and
 * tag by lane (item 61), claim within lanes under a time lease (item 62), research and
 * build inside the loop cap / lanes / budget Connor set, and stop at the pull request.
 * A person merges. Never deploys.
 *
 * Pure decisions live here; IntakeBrain (src/intake.ts) makes the calls. Atlas patterns
 * folded into this slice: queue across bots, claim-by-lane with time limits, stop at PR,
 * loop cap of 4 (15 Dec ruling).
 */

export const AUTOPILOT_VERSION = "sprint-autopilot-v1";

/** 15 Dec ruling: at most this many concurrent claim/build loops per planning round. */
export const LOOP_CAP = 4;

/** Claim lease (claim-within-lanes / grokbot-queue pattern): silent engines lose the claim. */
export const CLAIM_TTL_MS = 30 * 60_000;

export type EngineId = "gemini" | "claude" | "grok";
export type Lane = "engine" | "ui";
export type TaskKind = "plan" | "research" | "build";
export type Moscow = "Must" | "Should" | "Could";

export interface EngineSeat {
  id: EngineId;
  lanes: Lane[];
  specialty: TaskKind;
}

/** Seated engines for the hub planning round (item 60). */
export const SEATED_ENGINES: EngineSeat[] = [
  { id: "gemini", lanes: ["engine", "ui"], specialty: "research" },
  { id: "claude", lanes: ["engine", "ui"], specialty: "build" },
  { id: "grok", lanes: ["engine"], specialty: "plan" },
];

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
}

export interface Claim {
  taskId: string;
  engine: EngineId;
  lane: Lane;
  claimedAt: number;
  expiresAt: number;
}

export type RoundPhase = "idle" | "planning" | "claiming" | "building" | "awaiting_pr" | "done" | "capped";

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
 * Item 61 · Split and tag: each story becomes plan → research → build tasks,
 * tagged with the story's lane so claim-within-lanes can match engines.
 */
export function splitAndTag(sprint: ReadySprint): TaggedTask[] {
  const order: Record<Moscow, number> = { Must: 0, Should: 1, Could: 2 };
  const stories = [...sprint.stories].sort((a, b) => order[a.moscow] - order[b.moscow] || a.id.localeCompare(b.id));
  const kinds: TaskKind[] = ["plan", "research", "build"];
  const out: TaggedTask[] = [];
  for (const story of stories) {
    for (const kind of kinds) {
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

/** Item 60 · Planning round: split/tag the ready sprint and enter claiming. */
export function startPlanningRound(sprint: ReadySprint, now: number): PlanningRound {
  return {
    sprintId: sprint.id,
    phase: "claiming",
    tasks: splitAndTag(sprint),
    claims: [],
    openLoops: 0,
    prUrls: [],
    startedAt: now,
  };
}

function activeClaims(claims: Claim[], now: number): Claim[] {
  return claims.filter((c) => c.expiresAt > now);
}

/**
 * Item 62 · Claim within lanes: each seated engine claims the next unclaimed task
 * that matches its specialty and lane, under LOOP_CAP, with a time lease.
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
    const next: PlanningRound = { ...round, claims: live, openLoops: live.length, phase: live.length ? "building" : "capped", stopReason: live.length ? round.stopReason : `loop cap ${loopCap}` };
    return { claims: [], round: next };
  }

  for (const engine of engines) {
    if (fresh.length >= room) break;
    if (live.some((c) => c.engine === engine.id) || fresh.some((c) => c.engine === engine.id)) continue;
    const task = round.tasks.find((t) => !claimedIds.has(t.id) && t.kind === engine.specialty && engine.lanes.includes(t.lane));
    if (!task) continue;
    const claim: Claim = { taskId: task.id, engine: engine.id, lane: task.lane, claimedAt: now, expiresAt: now + CLAIM_TTL_MS };
    fresh.push(claim);
    claimedIds.add(task.id);
  }

  const claims = [...live, ...fresh];
  const allClaimedOrDone = round.tasks.every((t) => claimedIds.has(t.id));
  const phase: RoundPhase = claims.length ? (allClaimedOrDone ? "building" : "claiming") : round.phase;
  return {
    claims: fresh,
    round: { ...round, claims, openLoops: claims.length, phase, stopReason: undefined },
  };
}

/**
 * A pull request opened for a claimed build task. Autopilot stops at the PR —
 * never merges, never deploys (pinned).
 */
export function recordPullRequest(round: PlanningRound, prUrl: string, now: number): PlanningRound {
  const urls = round.prUrls.includes(prUrl) ? round.prUrls : [...round.prUrls, prUrl];
  const buildTasks = round.tasks.filter((t) => t.kind === "build");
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
    round = startPlanningRound(sprint, input.now);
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
export function autopilotStatusLine(round: PlanningRound | null, last?: { at: string; outcome: string } | null): string {
  const base = `Sprint autopilot (${AUTOPILOT_VERSION}): loop cap ${LOOP_CAP}, stop at PR.`;
  if (!round && !last) return `${base} Idle.`;
  if (!round) return `${base} Last: ${last!.outcome} (${last!.at.slice(11, 16)}Z).`;
  const prs = round.prUrls.length ? `; ${round.prUrls.length} PR(s)` : "";
  return `${base} Round ${round.sprintId} · ${round.phase} · ${round.openLoops}/${LOOP_CAP} loops${prs}${round.stopReason ? ` · ${round.stopReason}` : ""}.`;
}

/**
 * Group sprint:* items into ReadySprint rows. A group is ready when every story
 * is posted/approved/queued (waiting for a free slot / autopilot) and none are
 * promoted yet — the weekly proposal already landed them as ✅-able stories.
 */
export function readySprintsFromItems(
  rows: { id: string; title: string; status: string; lane?: string; priority?: string }[],
): ReadySprint[] {
  const groups = new Map<string, SprintStory[]>();
  const titles = new Map<string, string>();
  for (const r of rows) {
    if (!r.id.startsWith("sprint:")) continue;
    if (!["posted", "approved", "queued"].includes(r.status)) continue;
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
