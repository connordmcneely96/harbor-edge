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

// ── Part 2 (#501): the half-hourly watch. The Worker passes `WatchIO`; everything else is decided here. ──────────────────

export interface WatchAlert { level: "high" | "normal"; fyi?: true; title: string; body: string }
export interface WatchIO {
  /** One name for this watch, so two at once on the same storage run one after the other. */
  id: string;
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  paused(): Promise<boolean>;
  /** Latest webhook time: a number, null = none on record. Throws = could not read. */
  lastHook(): number | null;
  /** Times of app requests that failed (status 500+) at or after `since`. Throws = could not read. */
  errorRows(since: number): { at: number; status: number }[];
  /** When this version went live, or null when unknown. */
  deployedAt(): number | null;
  alert(a: WatchAlert): Promise<unknown>;
}

interface WatchedRule extends SilenceRuleInput {
  key: string;
  /** A pause stops it, so while paused it is never late. */
  stoppable: boolean;
}
const HOOK = "GitHub webhook";
export const WATCHED: readonly WatchedRule[] = [
  { key: "intake", name: "daily intake", intervalMs: DAY_MS, graceMs: 6 * HOUR_MS, stoppable: true },
  { key: "standup", name: "morning standup", intervalMs: DAY_MS, graceMs: 6 * HOUR_MS, stoppable: true },
  { key: "numbers", name: "Sunday numbers", intervalMs: 7 * DAY_MS, graceMs: DAY_MS, stoppable: true },
  // The monthly backup has its own alert (35 days, backupLate): it is not watched here.
  // Runway 68: the nightly copy of #team. A pause does not stop it.
  { key: "roomrec", name: "nightly room copy", intervalMs: DAY_MS, graceMs: 6 * HOUR_MS, stoppable: false },
  { key: "hook", name: HOOK, intervalMs: 2 * DAY_MS, stoppable: false },
];
export const BURST_LIMIT = 5;
export const FIRST_DAY_MS = DAY_MS;
/** Right after a deploy the health check (src/health.ts) speaks for failed requests, so this one waits: one fault, one alarm. */
export const DEPLOY_QUIET_MS = 20 * MINUTE_MS;

/** A time that is there, absent (null: not on record) or unreadable (the word "bad"). */
type Read = number | null | "bad";

async function readTimes(io: WatchIO, now: number): Promise<Record<string, Read>> {
  const out: Record<string, Read> = {};
  const safe = async (key: string, f: () => Promise<Read> | Read) => { try { out[key] = await f(); } catch { out[key] = "bad"; } };
  await safe("intake", async () => {
    const v = (await io.get("lastRun")) as { at?: unknown; log?: unknown } | undefined;
    if (v === undefined || v === null) return null;
    if (typeof v !== "object" || typeof v.at !== "string") return "bad";
    if (Array.isArray(v.log) && typeof v.log[0] === "string" && v.log[0].startsWith("skipped")) return null; // a paused day is not a run
    const t = Date.parse(v.at);
    return Number.isFinite(t) ? t : "bad";
  });
  await safe("standup", async () => {
    const v = (await io.get("standup:last")) as { sent?: unknown; at?: unknown } | undefined;
    if (v === undefined || v === null) return null;
    if (typeof v !== "object" || Array.isArray(v)) return "bad";
    if (v.sent !== true) return null; // claimed, not said
    return typeof v.at === "number" && Number.isFinite(v.at) ? v.at : "bad";
  });
  await safe("numbers", async () => {
    // The week's name is stored, not its time: the time is when the watch first saw that week named.
    const week = await io.get("quality:week");
    if (week === undefined || week === null) return null;
    if (typeof week !== "string" || !week) return "bad";
    const seen = (await io.get("silence:numbers")) as { week?: unknown; at?: unknown } | undefined;
    if (seen && seen.week === week && typeof seen.at === "number" && Number.isFinite(seen.at)) return seen.at;
    await io.put("silence:numbers", { week, at: now });
    return now;
  });
  await safe("roomrec", async () => {
    const v = (await io.get("roomrec:done")) as { at?: unknown } | undefined;
    if (v === undefined || v === null) return null; // not on record: not "late"
    return typeof v === "object" && typeof v.at === "number" && Number.isFinite(v.at) ? v.at : "bad";
  });
  await safe("hook", () => io.lastHook());
  return out;
}

const busy = new Set<string>();

export interface WatchOutcome { ran: boolean; why?: string; alarms: SilenceAlarm[]; burst: BurstOutput | null }

/** Run the silence checks once. Never throws. Alarms are marked in storage before they are said, so a restart cannot say one twice. */
export async function silenceWatch(io: WatchIO, now: number): Promise<WatchOutcome> {
  if (busy.has(io.id)) return { ran: false, why: "another watch is running", alarms: [], burst: null };
  busy.add(io.id);
  try {
    return await silenceWatchOnce(io, now);
  } catch (err) {
    return { ran: false, why: `failed: ${String(err).slice(0, 100)}`, alarms: [], burst: null };
  } finally {
    busy.delete(io.id);
  }
}

async function silenceWatchOnce(io: WatchIO, now: number): Promise<WatchOutcome> {
  const prev = ((await io.get("silence:state")) ?? {}) as SilenceState;
  const prevState = prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {};
  const paused = await io.paused();
  let pausedAt = (await io.get("silence:pausedAt")) as number | undefined;
  if (paused) { pausedAt = now; await io.put("silence:pausedAt", now); }

  // The first day this watch exists rings nothing. Later deploys do not reset it: Harbor is deployed most days, so a day of
  // quiet after each one would mean it never rings.
  let since = (await io.get("silence:since")) as number | undefined;
  if (typeof since !== "number" || !Number.isFinite(since)) { since = now; await io.put("silence:since", since); }
  const dep = io.deployedAt();
  const settling = now < since + FIRST_DAY_MS;
  const burstQuiet = settling || (dep !== null && Number.isFinite(dep) && now >= dep && now < dep + DEPLOY_QUIET_MS);

  const times = await readTimes(io, now);
  // The nightly copy (runway 68) is watched from its first finished night; before that its own status line says "not run yet".
  const watched = WATCHED.filter((r) => !(paused && r.stoppable) && !(r.key === "roomrec" && times[r.key] === null));
  const unreadable = watched.filter((r) => times[r.key] === "bad").map((r) => r.name);
  const rules = watched.filter((r) => times[r.key] !== "bad").map(({ key: _k, stoppable: _s, ...rule }) => rule);
  const events: SilenceEvent[] = [];
  for (const r of watched) {
    const t = times[r.key];
    if (typeof t === "number") events.push({ name: r.name, time: t });
    // A pause stopped it: the clock starts again from the last time the watch saw the pause.
    if (r.stoppable && typeof pausedAt === "number" && pausedAt <= now && !paused) events.push({ name: r.name, time: pausedAt });
  }
  const out = check(rules, events, now, prevState);
  const alarms = settling ? [] : out.alarms;
  if (out.status === "ok" && !settling) {
    await io.put("silence:state", { ...prevState, ...out.state });
    if (!paused && pausedAt !== undefined) await io.put("silence:pausedAt", undefined);
  }

  // Error rows health already keeps.
  let burst: BurstOutput | null = null;
  let burstBad = false;
  try {
    const rows = io.errorRows(now - BURST_WINDOW_MS);
    burst = errorBurst(rows.map((r) => ({ name: "error", level: "error", error: `HTTP ${r.status}`, time: r.at })), now, BURST_LIMIT);
    if (burst.alarm && !burstQuiet) {
      const newest = Math.max(...rows.map((r) => r.at));
      const told = (await io.get("silence:burst")) as number | undefined;
      if (typeof told === "number" && told >= newest) burst = { ...burst, alarm: null }; // this burst was already said
      else await io.put("silence:burst", newest);
    } else if (burstQuiet) burst = { ...burst, alarm: null };
  } catch { burstBad = true; }

  await io.put("silence:last", {
    at: now,
    paused,
    settling,
    results: out.results.map((r) => ({ name: r.name, status: r.status })),
    unreadable,
    burst: burstBad ? "could not read" : burst?.status ?? "could not read",
  } satisfies LastWatch);

  for (const a of alarms) {
    await io.alert(a.kind === "recovered"
      ? { level: "normal", fyi: true, title: `${a.rule} is back`, body: "It ran again." }
      : a.rule === HOOK ? { level: "normal", title: "No word from GitHub for two days", body: "Normal if nobody worked in that time. If somebody did, Harbor's GitHub webhook has stopped: look at its last deliveries on GitHub." }
      : { level: "high", title: a.message.charAt(0).toUpperCase() + a.message.slice(1), body: a.kind === "reminder" ? "Still not seen after another day. Ask @LLD Agent status." : "It should have run and has not. Ask @LLD Agent status." }).catch(() => undefined);
  }
  if (burst?.alarm) await io.alert({ level: "high", title: "Harbor is failing requests", body: `${burst.alarm.count} failed in 10 minutes (${burst.alarm.mostCommon}).` }).catch(() => undefined);
  return { ran: true, alarms, burst };
}

interface LastWatch { at: number; paused: boolean; settling: boolean; results: { name: string; status: RuleStatus }[]; unreadable: string[]; burst: string }

/** The one line for "@LLD Agent status". */
export function silenceLine(last: unknown): string {
  const l = last as Partial<LastWatch> | null | undefined;
  if (!l || typeof l !== "object" || !Array.isArray(l.results)) return "Silence watch: not checked yet.";
  const names = (s: RuleStatus) => l.results!.filter((r) => r.status === s).map((r) => r.name);
  const late = [...names("late"), ...names("silent")], never = names("never seen");
  const parts: string[] = [];
  if (late.length) parts.push(`late: ${late.join(", ")}`);
  if (never.length) parts.push(`not seen yet: ${never.join(", ")}`);
  if (Array.isArray(l.unreadable) && l.unreadable.length) parts.push(`could not read: ${l.unreadable.join(", ")}`);
  if (l.paused) parts.push("paused, so what a pause stops is not watched");
  if (l.burst === "could not read") parts.push("errors could not be read");
  if (!parts.length) parts.push(`all on time (${l.results.length})`);
  return `Silence watch: ${parts.join("; ")}.`;
}
