// Wake only when something changed (runway 193, part 1).
// Pure code: no network, no model, no clock. The caller passes the time and stores the returned `next`.
// Part 2 adds `watcher()`, which the night watch in src/intake.ts calls; the rest is unchanged.

export const FAILED_LOOKS_BEFORE_ALERT = 3;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

// ---- fingerprint -------------------------------------------------------------------------------

function canon(v: unknown, ignore: ReadonlySet<string>, seen: object[]): string {
  if (v === null) return "null";
  switch (typeof v) {
    case "string": return JSON.stringify(v);
    case "boolean": return v ? "true" : "false";
    case "number": return Object.is(v, -0) ? "0" : Number.isFinite(v) ? String(v) : `#${String(v)}`; // NaN, Infinity kept distinct
    case "bigint": return `${v}n`;
    case "undefined": return "undefined";
    case "object": break;
    default: throw new TypeError(`fingerprint: cannot read a ${typeof v}`);
  }
  const o = v as object;
  if (seen.includes(o)) throw new TypeError("fingerprint: state refers to itself");
  seen.push(o);
  let out: string;
  if (Array.isArray(o)) {
    out = "[" + o.map((x) => canon(x, ignore, seen)).join(",") + "]";
  } else if (o instanceof Date) {
    out = Number.isNaN(o.getTime()) ? "date(invalid)" : `date(${o.toISOString()})`;
  } else {
    const rec = o as Record<string, unknown>;
    const parts: string[] = [];
    for (const k of Object.keys(rec).sort()) {
      if (ignore.has(k) || rec[k] === undefined) continue; // an absent field and an undefined one are the same
      parts.push(JSON.stringify(k) + ":" + canon(rec[k], ignore, seen));
    }
    out = "{" + parts.join(",") + "}";
  }
  seen.pop();
  return out;
}

/** Same content in any key order gives the same string. Fields named in `ignore` (at any depth) do not count. Array order does count. */
export function fingerprint(state: unknown, ignore: readonly string[] = []): string {
  return canon(state, new Set(ignore), []);
}

// ---- decide ------------------------------------------------------------------------------------

export interface Rules {
  /** Local hour 0–24 (fractions allowed) quiet hours start. Equal start and end = no quiet hours. May wrap midnight. */
  quietStart: number;
  quietEnd: number;
  /** Minutes east of UTC for the local clock (Central standard = -360). Default 0. */
  utcOffsetMinutes?: number;
  /** Wakes allowed per local day. Omit for no cap. 0 holds every wake. */
  dailyCap?: number;
}

/** What the caller stores between looks. Plain JSON, safe across a restart. */
export interface WakeState {
  /** Fingerprint at the last wake (or the first look). null = no look has ever succeeded. */
  woken: string | null;
  /** A change seen but not yet woken for (held). */
  pending: string | null;
  /** Failed looks in a row. */
  fails: number;
  /** The "could not look" alert for this run of failures was already sent. */
  alerted: boolean;
  /** Local day (YYYY-MM-DD) the wake count belongs to. */
  day: string | null;
  wakesToday: number;
}

export type Look = { ok: true; fingerprint: string } | { ok: false };

export type Reason =
  | "first-look" | "unchanged" | "changed-back"
  | "changed" | "changed-while-held"
  | "quiet-hours" | "daily-cap"
  | "could-not-look" | "could-not-look-3" | "could-not-look-again";

export interface Decision {
  action: "wake" | "quiet" | "held" | "alert";
  reason: Reason;
  look: "ok" | "failed";
  next: WakeState;
}

export function emptyState(): WakeState {
  return { woken: null, pending: null, fails: 0, alerted: false, day: null, wakesToday: 0 };
}

function readState(last: unknown): WakeState {
  if (last === null || last === undefined) return emptyState(); // not on record
  const s = last as Partial<WakeState>;
  const strOrNull = (x: unknown) => x === null || typeof x === "string";
  if (
    typeof last !== "object" || !strOrNull(s.woken) || !strOrNull(s.pending) || !strOrNull(s.day) ||
    !Number.isInteger(s.fails) || (s.fails as number) < 0 ||
    !Number.isInteger(s.wakesToday) || (s.wakesToday as number) < 0 || typeof s.alerted !== "boolean"
  ) throw new TypeError("wake-on-change: the saved state is unreadable (not the same as no state)");
  return { ...(s as WakeState) };
}

function checkRules(r: Rules): void {
  const hour = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 24;
  if (!r || !hour(r.quietStart) || !hour(r.quietEnd)) throw new RangeError("wake-on-change: quiet hours must be numbers from 0 to 24");
  if (r.utcOffsetMinutes !== undefined && !(Number.isFinite(r.utcOffsetMinutes) && Math.abs(r.utcOffsetMinutes) <= 1440))
    throw new RangeError("wake-on-change: bad utcOffsetMinutes");
  if (r.dailyCap !== undefined && !(Number.isInteger(r.dailyCap) && r.dailyCap >= 0))
    throw new RangeError("wake-on-change: dailyCap must be a whole number, 0 or more");
}

function local(now: number, rules: Rules): { day: string; hour: number } {
  const d = new Date(now + (rules.utcOffsetMinutes ?? 0) * 60_000);
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600 + d.getUTCMilliseconds() / 3_600_000 };
}

/** Quiet from quietStart (inclusive) to quietEnd (exclusive): at exactly quietEnd it is already over. */
export function inQuietHours(now: number, rules: Rules): boolean {
  checkRules(rules);
  const { quietStart: a, quietEnd: b } = rules;
  const h = local(now, rules).hour;
  if (a === b) return false;
  return a < b ? h >= a && h < b : h >= a || h < b;
}

export function decide(last: WakeState | null | undefined, current: Look, now: number, rules: Rules): Decision {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new RangeError("wake-on-change: now must be a finite time in ms");
  checkRules(rules);
  const prev = readState(last);
  const { day, hour } = local(now, rules);
  const st: WakeState = { ...prev };
  if (st.day !== day) { st.day = day; st.wakesToday = 0; } // the cap is per local day

  if (!current.ok) {
    st.fails = prev.fails + 1;
    if (st.fails >= FAILED_LOOKS_BEFORE_ALERT && !prev.alerted) {
      st.alerted = true; // a person is told once per run of failures, not every look after
      return { action: "alert", reason: "could-not-look-3", look: "failed", next: st };
    }
    return { action: "quiet", reason: prev.alerted ? "could-not-look-again" : "could-not-look", look: "failed", next: st };
  }

  if (typeof current.fingerprint !== "string") throw new TypeError("wake-on-change: a good look needs a fingerprint");
  st.fails = 0; // the look worked: the next run of failures can alert again
  st.alerted = false;
  const fp = current.fingerprint;

  if (st.woken === null) { // not on record: this look is the baseline, not a change
    st.woken = fp; st.pending = null;
    return { action: "quiet", reason: "first-look", look: "ok", next: st };
  }
  if (fp === st.woken) { // same as the last wake, even if it moved in between
    const back = st.pending !== null;
    st.pending = null;
    return { action: "quiet", reason: back ? "changed-back" : "unchanged", look: "ok", next: st };
  }

  const wasHeld = st.pending !== null;
  const { quietStart: a, quietEnd: b } = rules;
  const quiet = a === b ? false : a < b ? hour >= a && hour < b : hour >= a || hour < b;
  if (quiet) { st.pending = fp; return { action: "held", reason: "quiet-hours", look: "ok", next: st }; }
  if (rules.dailyCap !== undefined && st.wakesToday >= rules.dailyCap) {
    st.pending = fp;
    return { action: "held", reason: "daily-cap", look: "ok", next: st };
  }
  st.woken = fp; st.pending = null; st.wakesToday += 1;
  return { action: "wake", reason: wasHeld ? "changed-while-held" : "changed", look: "ok", next: st };
}

// ---- week --------------------------------------------------------------------------------------

export interface LogEntry { at: number; action: Decision["action"]; look: Decision["look"] }
export interface Week { looks: number; wakes: number; held: number; failed: number; alerts: number; unreadable: number }

const ACTIONS = new Set(["wake", "quiet", "held", "alert"]);

/** Counts a log of decisions. With `now`, only the 7 days ending then; without it, everything. A bad entry is counted as unreadable, never as a look. */
export function week(log: readonly LogEntry[], now?: number): Week {
  if (!Array.isArray(log)) throw new TypeError("wake-on-change: the log could not be read");
  const w: Week = { looks: 0, wakes: 0, held: 0, failed: 0, alerts: 0, unreadable: 0 };
  for (const e of log) {
    if (!e || typeof e.at !== "number" || !Number.isFinite(e.at) || !ACTIONS.has(e.action) || (e.look !== "ok" && e.look !== "failed")) { w.unreadable++; continue; }
    if (now !== undefined && !(e.at > now - WEEK_MS && e.at <= now)) continue;
    w.looks++;
    if (e.action === "wake") w.wakes++;
    else if (e.action === "held") w.held++;
    else if (e.action === "alert") w.alerts++;
    if (e.look === "failed") w.failed++;
  }
  return w;
}

// ---- the night watch (runway 193, part 2) ------------------------------------------------------

export const SAFETY_NET_MS = 6 * 3_600_000;
/** No quiet hours and no daily cap: builds may run at night. */
export const WATCH_RULES: Rules = { quietStart: 0, quietEnd: 0 };
const KEY = { state: "nightwatch:state", start: "nightwatch:start", log: "nightwatch:log" } as const;

/** What the dispatcher looks at: open train issues with labels, open pull requests with their head, the pause switch. No times, no counters. */
export function dispatcherFingerprint(issues: unknown, pulls: unknown, paused: boolean, failed: readonly number[] = []): string {
  if (!Array.isArray(issues) || !Array.isArray(pulls)) throw new TypeError("night watch: GitHub's list could not be read");
  const label = (l: unknown) => typeof l === "string" ? l : (l as { name?: unknown } | null)?.name;
  const rows = issues.map((i: any) => {
    if (!i || typeof i.number !== "number") throw new TypeError("night watch: an issue could not be read");
    const labels = (Array.isArray(i.labels) ? i.labels : []).map(label);
    if (labels.some((n: unknown) => typeof n !== "string")) throw new TypeError("night watch: a label could not be read");
    return { n: i.number, labels: (labels as string[]).slice().sort() };
  }).sort((a, b) => a.n - b.n);
  const prs = pulls.map((p: any) => {
    if (!p || typeof p.number !== "number" || typeof p.head?.sha !== "string") throw new TypeError("night watch: a pull request could not be read");
    return { n: p.number, head: p.head.sha as string };
  }).sort((a, b) => a.n - b.n);
  return fingerprint({ issues: rows, pulls: prs, paused, failed: failed.slice().sort((a, b) => a - b) });
}
/**
 * Failed builds among these issues, one entry for each failure. A failed build changes no label: the builder only edits its
 * comment, and the dispatcher then owes a retry (scripts/dispatch.mjs, the same words). Without this it would wait six hours.
 */
export function failedBuilds(comments: unknown, building: readonly number[]): number[] {
  if (!Array.isArray(comments)) throw new TypeError("night watch: the comments could not be read");
  return comments.flatMap((c: any) => {
    const n = Number(/\/issues\/(\d+)$/.exec(String(c?.issue_url ?? ""))?.[1]);
    return c?.user?.login === "claude[bot]" && /encountered an error/i.test(String(c?.body ?? "")) && building.includes(n) ? [n] : [];
  });
}
/** While Grok or Gemini holds a build, the dispatcher may owe a move to Claude by the clock alone: look every hour then. */
export const HANDED_OUT_NET_MS = 3_600_000;

export interface WatchIO {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  /** Reads GitHub. Throws when it could not; `waiting` is true when a `ready` or `building` issue is open. */
  look(): Promise<{ fingerprint: string; waiting: boolean; handedOut?: boolean }>;
  start(): Promise<void>;
  alert(title: string, body: string): Promise<void>;
}
export interface WatchResult { outcome: string; started: boolean; startFailed: boolean }
interface WatchLog extends LogEntry { started: boolean; waiting: boolean | null }

/** Starts that were saved: a look that found work waiting and did not start the dispatcher (before, every such look started it). */
export function savedStarts(log: unknown, now: number): { saved: number; looks: number } | "unreadable" | "none" {
  if (log === undefined || log === null) return "none";
  if (!Array.isArray(log)) return "unreadable";
  const w = week(log as LogEntry[], now);
  if (w.unreadable) return "unreadable";
  const inWeek = (log as WatchLog[]).filter((e) => e.at > now - WEEK_MS && e.at <= now);
  return { saved: inWeek.filter((e) => e.waiting === true && !e.started && e.look === "ok").length, looks: w.looks };
}

/** One watcher per Durable Object: a second watch that starts while one is running does nothing, so the dispatcher starts once. */
export function watcher(): (io: WatchIO, now: number) => Promise<WatchResult> {
  let busy = false;
  return async (io, now) => {
    if (busy) return { outcome: "another watch is running", started: false, startFailed: false };
    busy = true;
    try { return await watchOnce(io, now); } finally { busy = false; }
  };
}

async function watchOnce(io: WatchIO, now: number): Promise<WatchResult> {
  let saved: unknown = null, unreadable = false;
  try { saved = (await io.get(KEY.state)) ?? null; readState(saved); } catch { unreadable = true; saved = null; } // unreadable: start anyway, then begin again
  const prevWoken = unreadable ? null : (saved as WakeState | null)?.woken ?? null;
  let look: Look = { ok: false }, waiting: boolean | null = null, netMs = SAFETY_NET_MS;
  try { const l = await io.look(); look = { ok: true, fingerprint: l.fingerprint }; waiting = l.waiting; if (l.handedOut) netMs = HANDED_OUT_NET_MS; } catch { /* a failed look is not "no change" */ }
  const d = decide(saved as WakeState | null, look, now, WATCH_RULES);
  let lastStart: unknown; try { lastStart = await io.get(KEY.start); } catch { lastStart = undefined; }
  const net = typeof lastStart !== "number" || !Number.isFinite(lastStart) || lastStart > now || now - lastStart >= netMs;
  const base = d.action === "wake" ? (waiting ? "changed" : "changed, nothing waiting") : d.action === "alert" ? "three looks failed" : unreadable ? "saved state unreadable" : net ? "six hours" : d.reason;
  const go = d.action === "alert" || unreadable || (look.ok ? (d.action === "wake" || net) && waiting === true : net);
  if (d.action === "alert") await io.alert("Night watch could not read GitHub", "Three looks in a row failed, so Harbor started the sprint dispatcher anyway. It will not say this again until a look works.").catch(() => {});
  let started = false, startFailed = false, outcome = go ? "started the dispatcher" : look.ok ? "nothing new" : "could not look";
  let next = d.next;
  if (go) {
    try { await io.start(); started = true; await io.put(KEY.start, now); outcome = "started the dispatcher"; console.log(JSON.stringify({ msg: "night watch started the dispatcher", why: base })); }
    catch (err) {
      startFailed = true; outcome = `failed: ${String(err).slice(0, 120)}`;
      next = { ...d.next, woken: prevWoken ?? d.next.woken }; // the change is still owed a start
    }
  } else if (look.ok) outcome = waiting ? `nothing new (${d.reason})` : "nothing waiting";
  try { await io.put(KEY.state, next); } catch { /* the next look starts again, which is the safe direction */ }
  try {
    const old = await io.get(KEY.log), prior = Array.isArray(old) ? (old as WatchLog[]).filter((e) => e && e.at > now - WEEK_MS) : [];
    if (old !== undefined && old !== null && !Array.isArray(old)) throw new TypeError("log unreadable"); // kept for a person; the status line says so
    await io.put(KEY.log, [...prior, { at: now, action: d.action, look: d.look, started, waiting } satisfies WatchLog]);
  } catch { /* the record must never stop the watch */ }
  return { outcome, started, startFailed };
}
