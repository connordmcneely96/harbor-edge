// Silence is an alarm too (runway 185, part 1, #426).
// Pure code: no network, no model, no storage, no clock read. The caller passes `now` and `state`.

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const BURST_WINDOW_MS = 10 * MINUTE_MS;

export interface SilenceRuleInput {
  name: string;
  /** How often the event should happen, in ms. */
  intervalMs: number;
  /** How late it may be beyond intervalMs before it counts as late, in ms. */
  graceMs?: number;
  /** Optional ms beyond which "late" becomes "silent". */
  silentAfterMs?: number;
}

export interface SilenceRule {
  name: string;
  intervalMs: number;
  graceMs: number;
  silentAfterMs: number;
}

export interface SilenceEvent {
  /** Rule name or event kind. */
  name: string;
  /** Epoch milliseconds (UTC). Future or missing times are counted as "bad time" and ignored. */
  time?: number | null;
  level?: string;
  error?: string;
  message?: string;
}

export type RuleStatus = "fine" | "late" | "silent" | "never seen";

export interface RuleState {
  active: boolean;
  lastAlarmAt: number | null;
  lastStatus: RuleStatus;
  /** The last good time seen, kept so an old event leaving the caller's list does not turn "silent" into "never seen". */
  lastSeenAt?: number | null;
}

export type SilenceState = Record<string, RuleState>;

export interface SilenceAlarm {
  rule: string;
  kind: "late" | "silent" | "reminder" | "recovered";
  message: string;
  at: number;
}

export interface RuleResult {
  name: string;
  status: RuleStatus;
  lastSeenAt: number | null;
  ageMs: number | null;
  limitMs: number;
}

export interface CheckOutput {
  status: "ok" | "nothing found" | "could not read";
  results: RuleResult[];
  alarms: SilenceAlarm[];
  badTimeCount: number;
  /** Rules that could not be read. They watch nothing, so they are named. */
  badRules: string[];
  state: SilenceState;
}

export interface BurstOutput {
  status: "ok" | "nothing found" | "could not read";
  count: number;
  limit: number;
  badTimeCount: number;
  mostCommon: string | null;
  alarm: { kind: "error-burst"; count: number; mostCommon: string; message: string; at: number } | null;
}

function cleanName(v: unknown, fallback = "unknown"): string {
  if (typeof v !== "string") return fallback;
  const s = v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function validTime(v: unknown, now: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= now;
}

/** Validate and normalize a silence rule. */
export function expect(input: SilenceRuleInput): SilenceRule {
  if (!input || typeof input !== "object") throw new Error("silence: rule must be an object");
  const name = cleanName(input.name, "");
  if (!name) throw new Error("silence: rule name is required");
  if (typeof input.intervalMs !== "number" || !Number.isFinite(input.intervalMs) || input.intervalMs <= 0) {
    throw new Error("silence: intervalMs must be a positive finite number");
  }
  const graceMs = input.graceMs ?? 0;
  if (typeof graceMs !== "number" || !Number.isFinite(graceMs) || graceMs < 0) {
    throw new Error("silence: graceMs must be a non-negative finite number");
  }
  const limit = input.intervalMs + graceMs;
  const defaultSilent = graceMs > 0 ? limit + graceMs : input.intervalMs * 2;
  const silentAfterMs = input.silentAfterMs ?? defaultSilent;
  if (typeof silentAfterMs !== "number" || !Number.isFinite(silentAfterMs) || silentAfterMs < limit) {
    throw new Error("silence: silentAfterMs must be >= intervalMs + graceMs");
  }
  return { name, intervalMs: input.intervalMs, graceMs, silentAfterMs };
}

/**
 * Check all rules against events at caller-supplied timestamp `now`.
 * "never seen" is never turned into "silent". Bad times (missing or future) are counted and ignored.
 */
export function check(
  rules: unknown,
  events: unknown,
  now: number,
  prevState: SilenceState = {},
): CheckOutput {
  if (!Array.isArray(rules) || !Array.isArray(events) || typeof now !== "number" || !Number.isFinite(now)) {
    return { status: "could not read", results: [], alarms: [], badTimeCount: 0, badRules: [], state: prevState && typeof prevState === "object" ? { ...prevState } : {} };
  }
  if (rules.length === 0) {
    return { status: "nothing found", results: [], alarms: [], badTimeCount: 0, badRules: [], state: { ...prevState } };
  }

  let badTimeCount = 0;
  const latestByName = new Map<string, number>();
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
    const e = ev as SilenceEvent;
    if (!validTime(e.time, now)) {
      badTimeCount++;
      continue;
    }
    const name = cleanName(e.name, "");
    if (!name) continue;
    const prev = latestByName.get(name);
    if (prev === undefined || e.time > prev) latestByName.set(name, e.time);
  }

  const nextState: SilenceState = {};
  const results: RuleResult[] = [];
  const alarms: SilenceAlarm[] = [];
  const badRules: string[] = [];

  for (const rawRule of rules) {
    let rule: SilenceRule;
    try {
      rule = expect(rawRule as SilenceRuleInput);
    } catch {
      badRules.push(cleanName((rawRule as { name?: unknown } | null)?.name, "a rule with no name"));
      continue;
    }
    const prev = prevState && typeof prevState === "object" ? prevState[rule.name] : undefined;
    const limitMs = rule.intervalMs + rule.graceMs;
    const kept = validTime(prev?.lastSeenAt, now) ? prev!.lastSeenAt! : null;
    const heard = latestByName.get(rule.name) ?? null;
    const lastSeenAt = heard === null ? kept : kept === null ? heard : Math.max(heard, kept);
    const ageMs = lastSeenAt === null ? null : now - lastSeenAt;
    let status: RuleStatus;
    if (lastSeenAt === null) {
      status = "never seen";
    } else if (ageMs! <= limitMs) {
      status = "fine";
    } else if (ageMs! > rule.silentAfterMs) {
      status = "silent";
    } else {
      status = "late";
    }
    results.push({ name: rule.name, status, lastSeenAt, ageMs, limitMs });

    const wasActive = Boolean(prev?.active);
    let lastAlarmAt = typeof prev?.lastAlarmAt === "number" && Number.isFinite(prev.lastAlarmAt) ? prev.lastAlarmAt : null;

    if (status === "late" || status === "silent") {
      if (!wasActive) {
        alarms.push({ rule: rule.name, kind: status, message: `${rule.name} is ${status}`, at: now });
        lastAlarmAt = now;
      } else if (lastAlarmAt !== null && now - lastAlarmAt >= DAY_MS) {
        alarms.push({ rule: rule.name, kind: "reminder", message: `${rule.name} is still ${status}`, at: now });
        lastAlarmAt = now;
      }
      nextState[rule.name] = { active: true, lastAlarmAt, lastStatus: status, lastSeenAt };
    } else if (status === "fine") {
      if (wasActive) {
        alarms.push({ rule: rule.name, kind: "recovered", message: `${rule.name} is back`, at: now });
      }
      nextState[rule.name] = { active: false, lastAlarmAt: null, lastStatus: "fine", lastSeenAt };
    } else {
      nextState[rule.name] = { active: false, lastAlarmAt: null, lastStatus: "never seen" };
    }
  }

  return { status: "ok", results, alarms, badTimeCount, badRules, state: nextState };
}

/** Count errors in the last 10 minutes; emit ONE alarm when strictly above `limit`. */
export function errorBurst(events: unknown, now: number, limit: number): BurstOutput {
  if (
    !Array.isArray(events) ||
    typeof now !== "number" ||
    !Number.isFinite(now) ||
    typeof limit !== "number" ||
    !Number.isFinite(limit) ||
    limit < 0
  ) {
    return { status: "could not read", count: 0, limit: 0, badTimeCount: 0, mostCommon: null, alarm: null };
  }
  if (events.length === 0) {
    return { status: "nothing found", count: 0, limit, badTimeCount: 0, mostCommon: null, alarm: null };
  }

  const windowStart = now - BURST_WINDOW_MS;
  let badTimeCount = 0;
  let count = 0;
  const counts = new Map<string, number>();
  for (const raw of events) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const e = raw as SilenceEvent;
    const isErr = e.level === "error" || typeof e.error === "string" || cleanName(e.name, "").toLowerCase() === "error";
    if (!isErr) continue;
    if (!validTime(e.time, now)) {
      badTimeCount++;
      continue;
    }
    if (e.time < windowStart) continue;
    count++;
    const label = cleanName(e.error ?? e.message ?? e.name, "error");
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  let mostCommon: string | null = null;
  let topCount = 0;
  for (const [label, n] of counts.entries()) {
    if (n > topCount) {
      topCount = n;
      mostCommon = label;
    }
  }

  const alarm =
    count > limit && mostCommon !== null
      ? {
          kind: "error-burst" as const,
          count,
          mostCommon,
          message: `Error burst: ${count} errors in 10 minutes (most common: ${mostCommon})`,
          at: now,
        }
      : null;

  return { status: "ok", count, limit, badTimeCount, mostCommon, alarm };
}
