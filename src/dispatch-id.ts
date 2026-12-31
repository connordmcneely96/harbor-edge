/**
 * One number per start, so a hung build can be told from a slow one (runway 144, part 1).
 *
 * Pure functions over a plain record: the time and the random number are passed in, and nothing
 * here reads a clock, the network or storage. The record is plain JSON, so a restart loses nothing:
 * every answer comes from the record alone. Nothing in Harbor calls this yet (part 2 connects it).
 *
 * - States: planned, sent, heard (the builder said something), finished, lost. `step` only moves forward.
 * - A late word from a lost start is kept as `late` on that record. It never becomes a second result:
 *   the state stays `lost`.
 * - `check` answers fine, slow, hung, closed, or could-not-look. Hung needs both: silence longer than
 *   the rules allow AND a look that found no open run. Could not look never means hung.
 * - `mayRetry` says yes only when the last start is lost, at most two starts, and none could still finish.
 */

export type DispatchState = "planned" | "sent" | "heard" | "finished" | "lost";

export interface DispatchRecord {
  id: string;
  /** The task exactly as given. Starts of one task share it. */
  task: string;
  engine: string;
  state: DispatchState;
  plannedAt: number;
  sentAt: number | null;
  /** The builder's last word (heard or finished); null if none yet. */
  lastWordAt: number | null;
  /** When it finished or was called lost. */
  endedAt: number | null;
  /** A word that came after the start was called lost. Kept, never counted as a result. */
  late: { kind: "heard" | "finished"; at: number } | null;
}

export type DispatchEvent = { type: "sent" | "heard" | "finished" | "lost"; at: number };

export const MAX_STARTS = 2;

const SLUG_MAX = 24;

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, SLUG_MAX).replace(/-+$/, "");
}

function isTime(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/**
 * One id for one start. Only a-z, 0-9 and "-", so it is safe in a title and a branch name.
 * `attempt` (1 or 2) keeps two starts of one task apart even if `random` repeats.
 * Throws on an empty task or engine, a bad time, or a `random` outside [0, 1): never invents one.
 */
export function newDispatch(
  task: string, engine: string, now: number, random: () => number, attempt = 1,
): DispatchRecord {
  if (typeof task !== "string" || task.trim() === "") throw new RangeError("task is empty");
  if (typeof engine !== "string" || engine.trim() === "") throw new RangeError("engine is empty");
  if (!isTime(now)) throw new RangeError("now is not a time");
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt must be 1 or more");
  const r = random();
  if (!isTime(r) || r < 0 || r >= 1) throw new RangeError("random must be in [0, 1)");
  const rand = Math.floor(r * 36 ** 6).toString(36).padStart(6, "0");
  // Anything that is all odd characters (emoji, other scripts) slugs to nothing: the random part still keeps it unique.
  const id = ["d", slug(task) || "t", slug(engine) || "e", `a${attempt}`, Math.abs(Math.floor(now)).toString(36), rand].join("-");
  return { id, task, engine, state: "planned", plannedAt: now, sentAt: null, lastWordAt: null, endedAt: null, late: null };
}

/**
 * Start a task once. If a start for it could still finish, that one is returned and nothing is added
 * ("two starts at once make one"). Otherwise a new start is added, unless `mayRetry` says no (or it is
 * the first start). The list is returned as a new array.
 */
export function startOnce(
  records: readonly DispatchRecord[], task: string, engine: string, now: number, random: () => number,
): { records: DispatchRecord[]; record: DispatchRecord | null; created: boolean; reason?: RetryNo } {
  const mine = records.filter((r) => r.task === task);
  const live = mine.find(couldFinish);
  if (live) return { records: [...records], record: live, created: false, reason: "still-running" };
  if (mine.length > 0) {
    const m = mayRetry(records, task);
    if (!m.ok) return { records: [...records], record: null, created: false, reason: m.reason };
  }
  const record = newDispatch(task, engine, now, random, mine.length + 1);
  return { records: [...records, record], record, created: true };
}

function couldFinish(r: DispatchRecord): boolean {
  if (r.state === "planned" || r.state === "sent" || r.state === "heard") return true;
  // A lost start that has spoken since could still finish.
  return r.state === "lost" && r.late !== null;
}

/** Move a record on. Never backward; an event that would go backward returns the record unchanged. Throws on a malformed event. */
export function step(record: DispatchRecord, event: DispatchEvent): DispatchRecord {
  if (!event || !isTime(event.at) || !["sent", "heard", "finished", "lost"].includes(event.type)) {
    throw new TypeError("malformed event");
  }
  const { type, at } = event;
  const word = Math.max(record.lastWordAt ?? -Infinity, at);
  switch (record.state) {
    case "finished":
      return record;
    case "lost": {
      if (type !== "heard" && type !== "finished") return record;
      if (record.late && (record.late.kind === "finished" || type === "heard")) return record;
      return { ...record, late: { kind: type, at } };
    }
    case "planned":
    case "sent":
    case "heard":
      break;
  }
  switch (type) {
    case "sent":
      return record.state === "planned" ? { ...record, state: "sent", sentAt: at } : record;
    case "heard":
      return { ...record, state: "heard", lastWordAt: word };
    case "finished":
      return { ...record, state: "finished", lastWordAt: word, endedAt: at };
    case "lost":
      return { ...record, state: "lost", endedAt: at };
  }
}

/** Route an event to the start with this id. `matched: false` means the id is not on record. */
export function applyEvent(
  records: readonly DispatchRecord[], id: string, event: DispatchEvent,
): { records: DispatchRecord[]; matched: boolean } {
  const i = records.findIndex((r) => r.id === id);
  if (i < 0) return { records: [...records], matched: false };
  const next = [...records];
  next[i] = step(records[i], event);
  return { records: next, matched: true };
}

export interface CheckRules {
  /** Silence longer than this (ms) is slow. */
  slowMs: number;
  /** Silence longer than this (ms), with no open run, is hung. Must be more than slowMs. */
  hungMs: number;
}

/** What the look for an open run found: one is open, none is, or the look failed. Absent = could not look. */
export type Look = "open" | "none" | "unreadable";

export type CheckResult =
  | { status: "fine" | "slow" | "hung"; sinceMs: number }
  /** The start ended (finished or lost): nothing to watch. */
  | { status: "closed"; sinceMs: null }
  /** The clock is before the last word: the silence is not known, and nothing is hung. */
  | { status: "fine"; sinceMs: null; clockBack: true }
  | { status: "could-not-look"; sinceMs: number | null; why: string };

export function check(record: DispatchRecord, now: number, rules: CheckRules, look?: Look): CheckResult {
  if (record.state === "finished" || record.state === "lost") return { status: "closed", sinceMs: null };
  const base = record.lastWordAt ?? record.sentAt ?? record.plannedAt;
  if (!isTime(now) || !isTime(base)) return { status: "could-not-look", sinceMs: null, why: "bad time" };
  if (!rules || !isTime(rules.slowMs) || !isTime(rules.hungMs) || rules.slowMs < 0 || rules.hungMs <= rules.slowMs) {
    return { status: "could-not-look", sinceMs: null, why: "bad rules" };
  }
  if (now < base) return { status: "fine", sinceMs: null, clockBack: true };
  const since = now - base;
  if (since <= rules.slowMs) return { status: "fine", sinceMs: since };
  if (since <= rules.hungMs) return { status: "slow", sinceMs: since };
  if (look === "none") return { status: "hung", sinceMs: since };
  if (look === "open") return { status: "slow", sinceMs: since };
  return { status: "could-not-look", sinceMs: since, why: look === "unreadable" ? "look failed" : "no look" };
}

export type RetryNo =
  | "unreadable-records" | "no-task" | "not-on-record" | "still-running" | "late-answer-heard"
  | "late-answer-finished" | "last-not-lost" | "limit";

export type RetryAnswer = { ok: true } | { ok: false; reason: RetryNo };

/** Yes only when the last start is lost, there are at most two starts, and none could still finish. */
export function mayRetry(records: readonly DispatchRecord[], task: string): RetryAnswer {
  if (!Array.isArray(records) || records.some((r) => !r || typeof r !== "object" || typeof r.task !== "string")) {
    return { ok: false, reason: "unreadable-records" };
  }
  if (typeof task !== "string" || task.trim() === "") return { ok: false, reason: "no-task" };
  // The list order is the order of starts: a clock that jumped back cannot reorder them.
  const mine = records.filter((r) => r.task === task);
  if (mine.length === 0) return { ok: false, reason: "not-on-record" };
  for (const r of mine) {
    if (r.state === "planned" || r.state === "sent" || r.state === "heard") return { ok: false, reason: "still-running" };
    if (r.state === "lost" && r.late?.kind === "finished") return { ok: false, reason: "late-answer-finished" };
    if (r.state === "lost" && r.late) return { ok: false, reason: "late-answer-heard" };
  }
  if (mine[mine.length - 1].state !== "lost") return { ok: false, reason: "last-not-lost" };
  if (mine.length >= MAX_STARTS) return { ok: false, reason: "limit" };
  return { ok: true };
}
