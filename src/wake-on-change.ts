// Wake only when something changed (runway 193, part 1).
// Pure code: no network, no model, no clock. The caller passes the time and stores the returned `next`.
// Nothing in Harbor calls this yet.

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
