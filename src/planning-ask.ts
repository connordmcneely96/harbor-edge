/**
 * Runway 60 (640P, the live half) · The planning round asks the agents for real.
 *
 * One message in the project thread mentions every seated agent and asks for a short plan in a fixed shape (at most five
 * tasks, each "kind: one line"). Answers that arrive inside the window are read; an unreadable one is named and left out;
 * a silent agent never stops the round. Code merges the plans (the owner comes from `routeTask` in src/router.ts; a tie
 * or an unknown kind goes to a person) and posts the merged plan once. It starts nothing. With no usable answer the
 * fixed plan of today is used, and the thread says so.
 *
 * Off by default (`PLANNING_ASK=on`) and never for a private Space. Each agent is asked once: the asked state is saved
 * before the message is sent, and a lost answer from the post counts as sent ("can't look" never means "not there").
 * Pure apart from the `AskIO` the caller passes in; no clock read (the caller passes `now`).
 */
import { routeTask, type RouteDecision } from "./router";
import {
  LOOP_CAP, PLANNING_ROUND_VERSION, SEATED_ENGINES,
  type EngineId, type EnginePlan, type Lane, type MergedPlan, type OwnedTask, type OwnerId, type PlanningRound, type ReadySprint, type TaggedTask, type TaskKind,
} from "./sprint-autopilot";
import { TASK_KINDS } from "./task-shape";
import { mentionToken } from "./train";

export const PLANNING_ASK_VERSION = "planning-ask-v1";
export const DEFAULT_ASK_MINUTES = 20;
export const MAX_ASK_MINUTES = 120;
export const MAX_ASK_TASKS = 5;
const MAX_LINE = 160;
const MAX_ANSWER = 4000;

export interface AskSeat { engine: EngineId; memberId: string; name: string }
export interface AskedTask { kind: string; text: string }
export interface AskedPlan { engine: EngineId; tasks: AskedTask[] }
export type ParsedAnswer = { ok: true; plan: AskedPlan } | { ok: false; reason: string };

export interface MergedAskTask {
  key: string;
  title: string;
  /** The one kind everybody gave, or null when the proposers disagreed. */
  kind: TaskKind | null;
  /** The kind as written, for the message when it is unknown or disputed. */
  kindText: string;
  owner: OwnerId | "person";
  reason: string;
  proposers: EngineId[];
}

export interface AskResult {
  plans: AskedPlan[];
  unreadable: { engine: EngineId; name: string; reason: string }[];
  silent: { engine: EngineId; name: string }[];
  tasks: MergedAskTask[];
}

export interface AskState {
  version: typeof PLANNING_ASK_VERSION;
  sprintId: string;
  idea: string;
  stage: "asking" | "decided";
  seats: AskSeat[];
  askedAt: number;
  deadline: number;
  /** The message that carries the question; null until the post came back. */
  rootId: string | null;
  /** The decision, kept so a restart rebuilds the same plan. null = the fixed plan. */
  result: AskResult | null;
  /** Why the fixed plan is used. */
  fixedReason?: string;
  /** The merged plan (or the notice) is in the thread. */
  posted: boolean;
}

const KIND_SET = new Set<string>(TASK_KINDS);
const isKind = (v: string): v is TaskKind => KIND_SET.has(v);

// ── Setting ─────────────────────────────────────────────────────────────────

/** Off unless the setting is exactly on/true/1 (any case), and never for a private Space. */
export function askEnabled(setting: string | undefined | null, privateSpace: boolean): boolean {
  if (privateSpace) return false;
  return /^(on|true|1)$/i.test((setting ?? "").trim());
}

/** Minutes to wait: default 20; junk, zero or negative gives the default; capped at two hours. */
export function askWindowMs(setting: string | undefined | null): number {
  const n = Number((setting ?? "").trim());
  const minutes = Number.isFinite(n) && n > 0 ? Math.min(n, MAX_ASK_MINUTES) : DEFAULT_ASK_MINUTES;
  return Math.round(minutes * 60_000);
}

// ── Text in and out ─────────────────────────────────────────────────────────

/** Words from an agent or a member name, made safe to put in a message: no @, no markup, no control characters, one line. */
export function plain(s: string, max = MAX_LINE): string {
  return String(s ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/[@<>`*_~|[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Seats by display name (Gemini, Claude, Grok), first match each; an agent with no usable name is not seated. */
export function seatsFrom(members: { id: string; displayName?: string; kind?: string; ownerId?: string; agentKind?: string }[]): AskSeat[] {
  const out: AskSeat[] = [];
  for (const { id: engine } of SEATED_ENGINES) {
    const m = members.find((x) => (x.kind === "agent" || x.ownerId || x.agentKind) && typeof x.displayName === "string"
      && x.displayName.toLowerCase().includes(engine) && !/antigravity/i.test(x.displayName));
    const name = m ? plain(m.displayName ?? "", 40) : "";
    if (m && name) out.push({ engine, memberId: m.id, name });
  }
  return out;
}

/** The one message: mentions each seated agent and gives the fixed shape. */
export function askBody(idea: string, seats: AskSeat[]): string {
  // The mention needs the member's id: a plain "@Name" reaches nobody.
  const who = seats.map((s) => mentionToken({ id: s.memberId, displayName: s.name })).join(" ");
  return [
    `📋 **Planning round** (${PLANNING_ASK_VERSION}) ${who}`,
    `Idea: ${plain(idea, 300) || "(untitled)"}`,
    "",
    `Reply once with a short plan: at most ${MAX_ASK_TASKS} tasks, one per line, exactly like this:`,
    "1. code: one line about the task",
    `Kinds: ${TASK_KINDS.join(", ")}.`,
    "Answers are read for a set time. Code merges the plans; a person approves the result. Nothing starts from this message.",
  ].join("\n");
}

const LINE = /^\s*(?:\d{1,2}[.)]|[-*•])\s*(?:\*\*)?([A-Za-z][A-Za-z-]{0,23})(?:\*\*)?\s*[:\-–—|]\s*(.+?)\s*$/;

/** Read one answer. No tasks in the fixed shape, or more than five, is unreadable. */
export function parseAnswer(engine: EngineId, body: unknown): ParsedAnswer {
  if (typeof body !== "string" || !body.trim()) return { ok: false, reason: "empty answer" };
  const tasks: AskedTask[] = [];
  for (const raw of body.slice(0, MAX_ANSWER).split(/\r?\n/)) {
    const m = LINE.exec(raw);
    if (!m) continue;
    const text = plain(m[2] ?? "");
    if (!norm(text)) continue;
    tasks.push({ kind: (m[1] ?? "").toLowerCase(), text });
  }
  if (!tasks.length) return { ok: false, reason: "no task in the asked shape (\"1. kind: one line\")" };
  if (tasks.length > MAX_ASK_TASKS) return { ok: false, reason: `${tasks.length} tasks, more than ${MAX_ASK_TASKS}` };
  return { ok: true, plan: { engine, tasks } };
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// ── Merge ───────────────────────────────────────────────────────────────────

/** Same task twice (same words, ignoring case and punctuation) becomes one. Owner from the router; a tie or unknown kind → a person. */
export function mergeAsked(plans: AskedPlan[]): MergedAskTask[] {
  const groups = new Map<string, { title: string; kinds: string[]; proposers: EngineId[] }>();
  for (const plan of plans) {
    for (const t of plan.tasks) {
      const key = norm(t.text);
      if (!key) continue;
      const g = groups.get(key) ?? { title: t.text, kinds: [], proposers: [] };
      if (!g.kinds.includes(t.kind)) g.kinds.push(t.kind);
      if (!g.proposers.includes(plan.engine)) g.proposers.push(plan.engine);
      groups.set(key, g);
    }
  }
  return [...groups].map(([key, g]) => {
    const base = { key, title: g.title, proposers: g.proposers };
    if (g.kinds.length > 1) return { ...base, kind: null, kindText: g.kinds.join(" / "), owner: "person" as const, reason: `tie: kinds differ (${g.kinds.join(", ")})` };
    const k = g.kinds[0] ?? "";
    if (!isKind(k)) return { ...base, kind: null, kindText: k, owner: "person" as const, reason: `unknown kind "${k}"` };
    const route = routeTask({ kind: k, lane: null });
    return route.to === "engine"
      ? { ...base, kind: k, kindText: k, owner: route.engine, reason: route.reason }
      : { ...base, kind: k, kindText: k, owner: "person" as const, reason: route.reason };
  });
}

/** Decide once the window ends or everyone answered. `answers` is each seat's first message body, if any. */
export function decide(seats: AskSeat[], answers: Partial<Record<EngineId, string>>): AskResult {
  const plans: AskedPlan[] = [];
  const unreadable: AskResult["unreadable"] = [];
  const silent: AskResult["silent"] = [];
  for (const s of seats) {
    const a = answers[s.engine];
    if (a === undefined) { silent.push({ engine: s.engine, name: s.name }); continue; }
    const p = parseAnswer(s.engine, a);
    if (p.ok) plans.push(p.plan); else unreadable.push({ engine: s.engine, name: s.name, reason: p.reason });
  }
  return { plans, unreadable, silent, tasks: mergeAsked(plans) };
}

/** Is it time? Everyone answered, or the clock reached the deadline (the edge counts as late). */
export function askDue(state: Pick<AskState, "deadline" | "seats">, answered: number, now: number): boolean {
  return now >= state.deadline || (state.seats.length > 0 && answered >= state.seats.length);
}

// ── The round ───────────────────────────────────────────────────────────────

/** Tasks engines can claim: a known single kind. Others are shown to a person only. */
function claimable(result: AskResult): MergedAskTask[] {
  return result.tasks.filter((t) => t.kind !== null);
}

export function formatAskedPlan(result: AskResult): string {
  const lines = result.tasks.map((t) => {
    const who = t.owner === "person" ? "**a person**" : `**${t.owner}**`;
    const by = t.proposers.join(", ");
    return `- ${who} ← \`${t.kindText || "?"}\` ${t.title} (${t.reason}; from ${by})`;
  });
  const status = [
    ...result.plans.map((p) => `- ${p.engine}: ${p.tasks.length} task${p.tasks.length === 1 ? "" : "s"}`),
    ...result.unreadable.map((u) => `- ${u.name}: couldn't read the answer (${u.reason}); left out`),
    ...result.silent.map((s) => `- ${s.name}: no answer`),
  ];
  return [
    `📋 **Merged plan** (${PLANNING_ASK_VERSION}) from ${result.plans.length} answer${result.plans.length === 1 ? "" : "s"}`,
    ...status, "", ...lines, "",
    "_Nothing starts from this. A person approves it as before; Harbor never merges or deploys from this round._",
  ].join("\n");
}

/** Today's fixed-plan notice. */
export function fixedNotice(reason: string): string {
  return `📋 **Planning round** (${PLANNING_ASK_VERSION}): ${plain(reason, 200)}. Using the fixed plan instead. A person still approves it.`;
}

/** The merged answers as a round with every claimable task owned. Pure; the same input gives the same round. */
export function roundFromAsk(sprint: ReadySprint, result: AskResult, now: number, loopCap: number = LOOP_CAP): { round: PlanningRound; plan: MergedPlan } {
  const lane: Lane = sprint.stories[0]?.lane ?? "engine";
  const tasks = claimable(result);
  const owned: OwnedTask[] = tasks.map((t, i) => ({
    id: `${sprint.id}:ask:${i + 1}`,
    title: t.title,
    lane,
    kind: t.kind!,
    storyId: `${sprint.id}:ask`,
    owner: t.owner === "person" ? "connor" : t.owner,
    source: t.owner === "person" ? "connor" : t.proposers.length === 1 ? "sole" : "routing",
    claimants: t.proposers,
  }));
  const enginePlans: EnginePlan[] = result.plans.map((p) => ({
    engine: p.engine,
    summary: `${p.tasks.length} task${p.tasks.length === 1 ? "" : "s"} asked for`,
    wants: owned.filter((o) => o.claimants.includes(p.engine)).map((o) => o.id),
  }));
  const plan: MergedPlan = {
    version: PLANNING_ROUND_VERSION,
    prompt: `${PLANNING_ASK_VERSION}: ${plain(sprint.title, 120)}`,
    enginePlans,
    tasks: owned,
    tiesForConnor: owned.filter((o) => o.owner === "connor").map((o) => o.id),
    loopCap,
    stop: "plan",
  };
  const tagged: TaggedTask[] = owned.map((o) => ({ id: o.id, sprintId: sprint.id, storyId: o.storyId, title: `${o.kind}: ${o.title}`, lane: o.lane, kind: o.kind, owner: o.owner }));
  const round: PlanningRound = { sprintId: sprint.id, phase: "claiming", prompt: plan.prompt, mergedPlan: plan, tasks: tagged, claims: [], openLoops: 0, prUrls: [], startedAt: now };
  return { round, plan };
}

// ── The step ────────────────────────────────────────────────────────────────

export interface AskIO {
  /** Runway 209: who gets a kind the table does not know. Left out, a person decides. */
  routeKind?: (title: string, kind: string) => Promise<RouteDecision>;
  load(): Promise<AskState | null>;
  save(state: AskState | null): Promise<void>;
  /** Post the question as a new message in the project thread; returns its id. */
  postQuestion(body: string): Promise<string>;
  /** Post a message in the project thread (the merged plan or the notice). */
  postNote(body: string): Promise<void>;
  /** First message body from each asked member in the question's thread, by member id. */
  readAnswers(rootId: string): Promise<Record<string, string>>;
  seats(): Promise<AskSeat[]>;
  isPrivate(): Promise<boolean>;
}

export type AskOutcome =
  | { kind: "off" }
  | { kind: "waiting"; note: string }
  | { kind: "fixed"; note: string }
  | { kind: "round"; round: PlanningRound; note: string };

export interface AskInput { setting?: string | null; minutes?: string | null; sprint: ReadySprint; now: number }

/**
 * One look. Safe to call again and again, from two places at once or after a restart: the asked state is saved before
 * the question is posted, nothing is posted twice, and the decision is kept in the state.
 */
export function planningAskStep(io: AskIO, input: AskInput): Promise<AskOutcome> {
  // Two events at once on the same storage wait their turn: the second sees the first one's saved state.
  const prev = turns.get(io) ?? Promise.resolve();
  const mine = prev.then(() => stepOnce(io, input), () => stepOnce(io, input));
  turns.set(io, mine.then(() => undefined, () => undefined));
  return mine;
}

const turns = new WeakMap<AskIO, Promise<void>>();

/** At most this many unknown kinds are asked in one round; the rest stay with a person. */
const MAX_KIND_ASKS = 3;
/** Runway 209: one unknown kind, all proposers agreeing on it, may be placed by the model behind the decision gate. Anything unsure stays with a person. */
async function askUnknownKinds(routeKind: NonNullable<AskIO["routeKind"]>, result: AskResult): Promise<void> {
  for (const t of result.tasks.filter((x) => x.kind === null && x.reason.startsWith("unknown kind")).slice(0, MAX_KIND_ASKS)) {
    const d = await routeKind(t.title, t.kindText).catch(() => null);
    if (d?.route.to === "engine" && d.kind) Object.assign(t, { kind: d.kind, owner: d.route.engine, reason: d.line });
    else if (d) t.reason = `${t.reason}; ${d.line}`;
  }
}

async function stepOnce(io: AskIO, input: AskInput): Promise<AskOutcome> {
  const { sprint, now } = input;
  let state = await io.load();
  if (state && state.sprintId !== sprint.id) { await io.save(null); state = null; }

  if (!state) {
    if (!askEnabled(input.setting, await io.isPrivate())) return { kind: "off" };
    const seats = await io.seats();
    if (!seats.length) return { kind: "fixed", note: "no agent is seated, so the fixed plan is used" };
    const idea = `${sprint.title}: ${sprint.stories.map((s) => s.title).join("; ")}`;
    state = { version: PLANNING_ASK_VERSION, sprintId: sprint.id, idea, stage: "asking", seats, askedAt: now, deadline: now + askWindowMs(input.minutes), rootId: null, result: null, posted: false };
    await io.save(state); // before the post: a restart or a second caller never asks again
    try {
      state = { ...state, rootId: await io.postQuestion(askBody(idea, seats)) };
      await io.save(state);
    } catch {
      return { kind: "waiting", note: "the question may or may not have been posted; it is not asked again" };
    }
    return { kind: "waiting", note: `asked ${seats.map((s) => s.engine).join(", ")}` };
  }

  if (state.stage === "asking") {
    let answers: Record<string, string> = {};
    let readFailed = false;
    if (state.rootId) {
      try { answers = await io.readAnswers(state.rootId); } catch { readFailed = true; }
    }
    const byEngine: Partial<Record<EngineId, string>> = {};
    for (const s of state.seats) if (Object.prototype.hasOwnProperty.call(answers, s.memberId)) byEngine[s.engine] = answers[s.memberId];
    const answered = Object.keys(byEngine).length;
    if (!askDue(state, answered, now)) return { kind: "waiting", note: `${answered}/${state.seats.length} answered` };
    const result = readFailed ? null : decide(state.seats, byEngine);
    if (result && io.routeKind) await askUnknownKinds(io.routeKind, result);
    const usable = result && claimable(result).length > 0;
    state = {
      ...state, stage: "decided", result: usable ? result : null,
      ...(usable ? {} : { fixedReason: readFailed ? "the answers could not be read" : result?.plans.length ? "the answers held no task to own" : "no answer could be used" }),
    };
    await io.save(state);
  }

  // decided: rebuild from the saved decision (the same after a restart); post once.
  if (!state.posted) {
    const body = state.result ? formatAskedPlan(state.result) : fixedNotice(state.fixedReason ?? "no answer");
    // A lost answer from the post counts as posted: never repost blindly.
    state = { ...state, posted: true };
    await io.save(state);
    await io.postNote(body).catch(() => {});
  }
  if (state.result) {
    const { round } = roundFromAsk(sprint, state.result, now);
    return { kind: "round", round, note: `merged ${state.result.plans.length} plan(s), ${round.tasks.length} tasks owned` };
  }
  return { kind: "fixed", note: state.fixedReason ?? "no answer" };
}

/** Turn a thread's messages into first-answer-per-member. Only the listed members count; later messages are ignored. */
export function firstAnswers(messages: { authorId?: string | null; body?: unknown; deleted?: boolean }[], memberIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of messages) {
    const id = m.authorId ?? "";
    if (m.deleted || !id || !memberIds.includes(id) || Object.prototype.hasOwnProperty.call(out, id)) continue;
    out[id] = typeof m.body === "string" ? m.body : "";
  }
  return out;
}
