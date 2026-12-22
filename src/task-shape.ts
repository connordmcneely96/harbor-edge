/**
 * T03 (runway 55) · One task shape for the three intakes.
 *
 * An idea, a source or a plan sprint all become the same task record, and the record
 * names where it came from. An unknown origin is refused, never guessed.
 * Pure: no network, no storage, no model call, no clock read (the caller passes createdAt).
 */

export const TASK_SHAPE_VERSION = "task-shape-v1";

/** The three intakes. Nothing else is an origin. */
export const TASK_ORIGINS = ["idea", "source", "sprint"] as const;
export type TaskOrigin = (typeof TASK_ORIGINS)[number];

/** Lanes as Harbor labels them (`lane:engine` / `lane:ui`). */
export const TASK_LANES = ["engine", "ui"] as const;
export type TaskLane = (typeof TASK_LANES)[number];

/** Kinds as the split-and-tag step names them (item 61). */
export const TASK_KINDS = ["scout", "digest", "research", "spec", "code", "check"] as const;
export type TaskKindName = (typeof TASK_KINDS)[number];

export interface TaskRecord {
  id: string;
  title: string;
  /** Which intake it came from. */
  origin: TaskOrigin;
  /** The origin's own reference: an idea id, a source URL or card id, a sprint id. */
  originRef: string;
  /** Null when the intake did not name one; never guessed. */
  lane: TaskLane | null;
  kind: TaskKindName | null;
  /** owner/name, or null when not chosen yet. */
  targetRepo: string | null;
  /** ISO 8601 time, as given by the caller. */
  createdAt: string;
}

/** What an intake hands in. Only origin, title, originRef and createdAt are required. */
export interface TaskInput {
  origin: unknown;
  title: unknown;
  originRef: unknown;
  createdAt: unknown;
  id?: unknown;
  lane?: unknown;
  kind?: unknown;
  targetRepo?: unknown;
}

export type TaskResult =
  | { ok: true; task: TaskRecord }
  | { ok: false; reasons: string[] };

export function isTaskOrigin(value: unknown): value is TaskOrigin {
  return typeof value === "string" && (TASK_ORIGINS as readonly string[]).includes(value);
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const given = (v: unknown): boolean => v !== undefined && v !== null && v !== "";

/** An ISO 8601 date-time with a zone, that is also a real date. */
function isoTime(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/);
  if (!m) return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  // Date.parse rolls 2026-02-30 over to March; refuse that instead.
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6] ?? 0) > 59) return null;
  return s;
}

/** Every problem with an input, or the record. Nothing is filled in by guessing. */
export function buildTask(input: TaskInput): TaskResult {
  const reasons: string[] = [];
  const i = (input ?? {}) as TaskInput;

  if (!isTaskOrigin(i.origin)) {
    reasons.push(`unknown origin ${JSON.stringify(i.origin ?? null)}: expected one of ${TASK_ORIGINS.join(", ")}`);
  }
  const title = text(i.title);
  if (!title) reasons.push("title is missing");
  const originRef = text(i.originRef);
  if (!originRef) reasons.push("origin reference is missing");
  const createdAt = isoTime(i.createdAt);
  if (!createdAt) reasons.push("created at must be an ISO 8601 time with a zone");

  let lane: TaskLane | null = null;
  if (given(i.lane)) {
    if (typeof i.lane === "string" && (TASK_LANES as readonly string[]).includes(i.lane)) lane = i.lane as TaskLane;
    else reasons.push(`unknown lane ${JSON.stringify(i.lane)}: expected engine or ui`);
  }
  let kind: TaskKindName | null = null;
  if (given(i.kind)) {
    if (typeof i.kind === "string" && (TASK_KINDS as readonly string[]).includes(i.kind)) kind = i.kind as TaskKindName;
    else reasons.push(`unknown kind ${JSON.stringify(i.kind)}: expected one of ${TASK_KINDS.join(", ")}`);
  }
  let targetRepo: string | null = null;
  if (given(i.targetRepo)) {
    const r = text(i.targetRepo);
    if (r && /^[\w.-]+\/[\w.-]+$/.test(r)) targetRepo = r;
    else reasons.push(`target repo ${JSON.stringify(i.targetRepo)} is not owner/name`);
  }
  let id: string | null = null;
  if (given(i.id)) {
    id = text(i.id);
    if (!id) reasons.push("id is blank");
  }

  if (reasons.length) return { ok: false, reasons };
  const origin = i.origin as TaskOrigin;
  return {
    ok: true,
    task: {
      id: id ?? `${origin}:${originRef}`,
      title: title!,
      origin,
      originRef: originRef!,
      lane,
      kind,
      targetRepo,
      createdAt: createdAt!,
    },
  };
}

type FromIntake = Omit<TaskInput, "origin">;

/** An approved or proposed idea. */
export const taskFromIdea = (input: FromIntake): TaskResult => buildTask({ ...input, origin: "idea" });
/** A saved source (link, card or note). */
export const taskFromSource = (input: FromIntake): TaskResult => buildTask({ ...input, origin: "source" });
/** A story from a plan sprint. */
export const taskFromSprint = (input: FromIntake): TaskResult => buildTask({ ...input, origin: "sprint" });

/** Checks a value already claims to be a task record. */
export function isTaskRecord(value: unknown): value is TaskRecord {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const r = buildTask({
    origin: v.origin, title: v.title, originRef: v.originRef, createdAt: v.createdAt,
    id: v.id, lane: v.lane, kind: v.kind, targetRepo: v.targetRepo,
  });
  return r.ok && typeof v.id === "string" && v.id.length > 0;
}
