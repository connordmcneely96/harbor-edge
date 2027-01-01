// Runway 284 (part 1): hours, start rules, parking, and morning note for the night shift.
// Pure code: no network, no model, no clock (caller passes `now` in ms), no secrets.

export const STALL_PARK_MS = 20 * 60_000;
export const DEFAULT_CLOSING_MINUTES = 15;
export const MAX_MORNING_LINES = 12;

export type WindowState = "before" | "open" | "closing" | "closed" | "off";

export interface NightSettings {
  enabled: boolean;
  /** Stop switch beats everything, including an open window and in-progress runs. */
  stopSwitch?: boolean;
  /** Local start time in minutes after midnight (e.g. 23 * 60 = 1380 for 23:00). */
  startMinutes: number;
  /** Local stop time in minutes after midnight (e.g. 5 * 60 = 300 for 05:00). */
  stopMinutes: number;
  /** IANA time zone (e.g. "America/Chicago"). */
  tz: string;
  /** Minutes before stopMinutes during which no new tickets start (default 15). */
  closingMinutes?: number;
}

export interface NightTicket {
  id: string;
  title?: string;
  outcome?: string;
  limits?: string;
  checkCommand?: string;
  budget?: { minutes?: number; tries?: number; lines?: number };
  /** Tags/paths indicating categories never allowed at night. */
  categories?: readonly string[];
  paths?: readonly string[];
}

export type MayStartResult =
  | { allowed: true }
  | { allowed: false; status: "needs a person" | "waiting" | "stopped"; question: string };

export interface NightRun {
  id: string;
  lastNewProgressAt: number;
  tried?: readonly string[];
  nextToTry?: string;
  stopSwitch?: boolean;
}

export type ParkResult =
  | { parked: false; status: "running" }
  | { parked: true; status: "parked" | "stopped"; reason: string; tried: string[]; nextToTry: string };

export interface MorningEntry {
  id: string;
  title?: string;
  status: "parked" | "done" | "stopped" | "skipped";
  changedLines?: number | null;
  note?: string;
}

const NEVER_AT_NIGHT_CATEGORIES = new Set([
  "product-choice",
  "product choice",
  "live-data",
  "live data",
  "money",
  "payment",
  "sign-in",
  "signin",
  "auth",
  "secrets",
  "secret",
]);

function getLocalParts(
  now: number,
  tz: string,
): { year: number; month: number; day: number; minuteOfDay: number } | null {
  if (!Number.isFinite(now)) return null;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const parts = fmt.formatToParts(new Date(now));
    const num = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const year = num("year");
    const month = num("month");
    const day = num("day");
    const hour = num("hour") % 24;
    const minute = num("minute");
    if (![year, month, day, hour, minute].every(Number.isFinite)) return null;
    return { year, month, day, minuteOfDay: hour * 60 + minute };
  } catch {
    return null;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function prevDateKey(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day - 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function minutesUntilStop(minuteOfDay: number, stopMinutes: number): number {
  const diff = stopMinutes - minuteOfDay;
  return diff >= 0 ? diff : diff + 1440;
}

/**
 * Determine window state: "before", "open", "closing", "closed", or "off".
 * Stop switch always wins. Handles windows crossing midnight and DST days.
 * Exact stop time (e.g. 05:00 for 23:00–05:00) is "closed".
 */
export function windowState(settings: NightSettings | null | undefined, now: number): WindowState {
  if (!settings || typeof settings !== "object") return "off";
  if (settings.stopSwitch === true || settings.enabled !== true) return "off";
  if (
    !Number.isFinite(settings.startMinutes) ||
    !Number.isFinite(settings.stopMinutes) ||
    settings.startMinutes < 0 ||
    settings.startMinutes >= 1440 ||
    settings.stopMinutes < 0 ||
    settings.stopMinutes >= 1440 ||
    settings.startMinutes === settings.stopMinutes
  ) {
    return "off";
  }
  const local = getLocalParts(now, settings.tz);
  if (!local) return "off";
  const { startMinutes: start, stopMinutes: stop } = settings;
  const m = local.minuteOfDay;
  const crossesMidnight = start > stop;
  const inWindow = crossesMidnight ? m >= start || m < stop : m >= start && m < stop;
  if (!inWindow) {
    if (crossesMidnight) return m < start && m >= stop ? "closed" : "before";
    return m < start ? "before" : "closed";
  }
  const closingWindow =
    typeof settings.closingMinutes === "number" &&
    Number.isFinite(settings.closingMinutes) &&
    settings.closingMinutes >= 0
      ? settings.closingMinutes
      : DEFAULT_CLOSING_MINUTES;
  const remaining = minutesUntilStop(m, stop);
  if (remaining > 0 && remaining <= closingWindow) return "closing";
  return "open";
}

/**
 * Stable per-night key (the local date on which the window started).
 * Ensures the night the clocks fall back only runs once, and missed nights are skipped.
 */
export function nightKey(settings: NightSettings, now: number): string | null {
  const local = getLocalParts(now, settings.tz);
  if (!local) return null;
  const crossesMidnight = settings.startMinutes > settings.stopMinutes;
  if (crossesMidnight && local.minuteOfDay < settings.stopMinutes) {
    return prevDateKey(local.year, local.month, local.day);
  }
  return `${local.year}-${pad2(local.month)}-${pad2(local.day)}`;
}

/**
 * True only if the night window is open and this night's key has not already run.
 * Missed nights are never caught up.
 */
export function shouldRunNight(
  settings: NightSettings,
  now: number,
  alreadyRanKeys: ReadonlySet<string>,
): boolean {
  if (windowState(settings, now) !== "open") return false;
  const key = nightKey(settings, now);
  if (!key) return false;
  return !alreadyRanKeys.has(key);
}

/**
 * Check whether a ticket may start during the night shift.
 * Missing fields or forbidden categories return "needs a person" with the question to ask.
 */
export function mayStart(ticket: NightTicket | null | undefined, state: WindowState): MayStartResult {
  if (state === "off") {
    return { allowed: false, status: "stopped", question: "The night shift is off: it is not switched on, the stop switch is on, or its hours can't be read. Switch it on?" };
  }
  if (state !== "open") {
    return { allowed: false, status: "waiting", question: `Window is "${state}". Wait for the next open night shift.` };
  }
  if (!ticket || typeof ticket !== "object") {
    return { allowed: false, status: "needs a person", question: "could not read ticket. Please provide the ticket details." };
  }
  for (const rawCat of ticket.categories ?? []) {
    const cat = String(rawCat ?? "").trim().toLowerCase();
    if (NEVER_AT_NIGHT_CATEGORIES.has(cat)) {
      return {
        allowed: false,
        status: "needs a person",
        question: `Ticket touches "${cat}", which never runs at night. Can a person handle it?`,
      };
    }
  }
  for (const rawPath of ticket.paths ?? []) {
    const p = String(rawPath ?? "").replace(/\\/g, "/").trim().toLowerCase();
    if (/^\.(?:github|claude)(?:\/|$)/.test(p.replace(/^(?:\.\/)+/, ""))) {
      return {
        allowed: false,
        status: "needs a person",
        question: `Ticket touches the workflows or the agents' own settings (${rawPath}), which never runs at night. Can a person review it?`,
      };
    }
    if (/(?:^|\/)\.env(?:\.|$)|secrets?\//i.test(p)) {
      return {
        allowed: false,
        status: "needs a person",
        question: `Ticket touches secrets (${rawPath}), which never runs at night. Can a person handle it?`,
      };
    }
  }
  if (!ticket.outcome || !ticket.outcome.trim()) {
    return { allowed: false, status: "needs a person", question: "What exact outcome should this ticket reach?" };
  }
  if (!ticket.limits || !ticket.limits.trim()) {
    return { allowed: false, status: "needs a person", question: "What are the limits (files it may or may not touch)?" };
  }
  if (!ticket.checkCommand || !ticket.checkCommand.trim()) {
    return { allowed: false, status: "needs a person", question: "Which single check command proves this ticket passed?" };
  }
  const b = ticket.budget;
  if (!b || !Number.isFinite(b.minutes) || (b.minutes ?? 0) <= 0) {
    return { allowed: false, status: "needs a person", question: "What is the minute budget for this ticket?" };
  }
  if (!Number.isFinite(b.tries) || (b.tries ?? 0) <= 0) {
    return { allowed: false, status: "needs a person", question: "What is the retry budget (tries) for this ticket?" };
  }
  if (!Number.isFinite(b.lines) || (b.lines ?? 0) <= 0) {
    return { allowed: false, status: "needs a person", question: "What is the changed-lines budget for this ticket?" };
  }
  return { allowed: true };
}

/**
 * Park a run after 20 minutes with nothing new. Parked is NOT failed.
 * The stop switch stops it immediately.
 */
export function park(run: NightRun | null | undefined, now: number): ParkResult {
  if (!run || typeof run !== "object" || !Number.isFinite(now) || !Number.isFinite(run.lastNewProgressAt)) {
    return {
      parked: true,
      status: "parked",
      reason: "could not read run progress time",
      tried: [],
      nextToTry: "have a person check the run state",
    };
  }
  const tried = Array.isArray(run.tried) ? run.tried.map(String) : [];
  const nextToTry = run.nextToTry && run.nextToTry.trim() ? run.nextToTry.trim() : "not on record";
  if (run.stopSwitch === true) {
    return { parked: true, status: "stopped", reason: "stop switch turned on in the middle of the run", tried, nextToTry };
  }
  if (now - run.lastNewProgressAt >= STALL_PARK_MS) {
    return { parked: true, status: "parked", reason: "20 minutes with nothing new", tried, nextToTry };
  }
  return { parked: false, status: "running" };
}

/**
 * Build the morning note: parked first, then biggest changes, then small ones.
 * At most 12 lines. Missing line counts say "not logged", never 0.
 */
export function morning(log: readonly MorningEntry[] | null | undefined): string[] {
  if (!Array.isArray(log)) return ["could not read morning log"];
  if (log.length === 0) return ["nothing found"];
  const rank = (e: MorningEntry): number => {
    if (e.status === "parked") return 0;
    if (e.status === "stopped") return 1;
    if (e.status === "done") return 2;
    return 3;
  };
  const lines_ = (e: MorningEntry): number =>
    typeof e.changedLines === "number" && Number.isFinite(e.changedLines) ? e.changedLines : -1;
  const sorted = [...log]
    .filter((e): e is MorningEntry => Boolean(e) && typeof e === "object")
    .sort((a, b) => {
      const r = rank(a) - rank(b);
      if (r !== 0) return r;
      const d = lines_(b) - lines_(a);
      if (d !== 0) return d;
      return String(a.id).localeCompare(String(b.id));
    });
  const lines = sorted.map((e) => {
    const size =
      typeof e.changedLines === "number" && Number.isFinite(e.changedLines) ? `${e.changedLines} lines` : "not logged";
    const label = e.title ? `${e.id} (${e.title})` : e.id;
    const note = e.note ? ` — ${e.note}` : "";
    return `[${e.status}] ${label}: ${size}${note}`;
  });
  if (lines.length <= MAX_MORNING_LINES) return lines;
  const omitted = lines.length - (MAX_MORNING_LINES - 1);
  return [...lines.slice(0, MAX_MORNING_LINES - 1), `... (${omitted} more)`];
}
