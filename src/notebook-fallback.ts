// When the notebook is down, use the plain document (runway 45, part 1, #494).
// Pure code: no network, no model, no storage, no clock read. The caller passes `now`.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MIN_FAILS_FOR_DOWN = 3;
export const RECOVERY_SUCCESSES = 2;

export type NotebookState = "working" | "shaky" | "down" | "never set up";
export type NotebookRoute = "notebook" | "document feed";

export interface BridgeEvent {
  at: number;
  ok: boolean;
}
export interface BridgeHistory {
  configured?: boolean;
  events: BridgeEvent[];
}
export interface SourceInput {
  title?: string;
  link?: string;
  url?: string;
  date?: string | number;
  lines?: string[];
  summary?: string;
  private?: boolean;
}
export interface FeedEntry {
  key: string;
  title: string;
  link: string;
  date: string;
  lines: [string, string, string];
}

function cleanText(v: unknown, maxLen = 200): string {
  if (typeof v !== "string") return "";
  return v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeKey(raw: string): string {
  const t = cleanText(raw, 400);
  // Only the site's name ignores case: in a path it counts (two videos can differ by one capital letter).
  const s = t.replace(/^([a-z][a-z0-9+.-]*:\/\/)?([^/?#]+)/i, (m) => m.toLowerCase());
  return s.replace(/\/+$/, "");
}

function validEvents(events: unknown, now: number): BridgeEvent[] {
  if (!Array.isArray(events)) return [];
  return events
    .filter(
      (e): e is BridgeEvent =>
        Boolean(e && typeof e === "object" && typeof e.at === "number" && Number.isFinite(e.at) && e.at >= 0 && e.at <= now && typeof e.ok === "boolean"),
    )
    .slice()
    .sort((a, b) => a.at - b.at);
}

/**
 * Determine notebook bridge state at caller-supplied timestamp `now`.
 * Never turns "never set up" into "down".
 * One bad answer changes nothing; down requires >= 24h without success AND >= 3 tries.
 * Coming back from down requires 2 good answers in a row.
 */
export function state(history: BridgeHistory | BridgeEvent[] | null | undefined, now: number): NotebookState {
  if (typeof now !== "number" || !Number.isFinite(now)) return "never set up";
  if (!history || typeof history !== "object") return "never set up";
  const configured = Array.isArray(history) ? true : history.configured !== false;
  const rawEvents = Array.isArray(history) ? history : history.events;
  if (!configured || !Array.isArray(rawEvents) || rawEvents.length === 0) return "never set up";
  const events = validEvents(rawEvents, now);
  if (events.length === 0) return "never set up";

  // Walk chronologically to know if the bridge had ever gone down prior to a recovery streak.
  let wasDown = false;
  let lastSuccessAt: number | null = null;
  let failSinceSuccess = 0;
  let firstFailAt: number | null = null;
  let okStreak = 0;
  for (const ev of events) {
    if (ev.ok) {
      okStreak += 1;
      failSinceSuccess = 0;
      firstFailAt = null;
      lastSuccessAt = ev.at;
      if (wasDown && okStreak >= RECOVERY_SUCCESSES) {
        wasDown = false;
      }
    } else {
      okStreak = 0;
      failSinceSuccess += 1;
      if (firstFailAt === null) firstFailAt = ev.at;
      const refTime: number = lastSuccessAt ?? firstFailAt;
      if (ev.at - refTime >= DAY_MS && failSinceSuccess >= MIN_FAILS_FOR_DOWN) {
        wasDown = true;
      }
    }
  }

  const last = events[events.length - 1]!;
  if (last.ok) {
    // Only return to "working" after two good answers in a row when recovering from down.
    if (wasDown && okStreak < RECOVERY_SUCCESSES) return "shaky";
    return "working";
  }
  const refTime: number = lastSuccessAt ?? firstFailAt ?? last.at;
  const elapsed = now - refTime;
  if (elapsed >= DAY_MS && failSinceSuccess >= MIN_FAILS_FOR_DOWN) {
    return "down";
  }
  if (failSinceSuccess === 1 && elapsed < DAY_MS) {
    return "working";
  }
  return "shaky";
}

/** Status-preserving wrapper keeping "could not read", "not on record", and "nothing found" distinct. */
export function stateWithStatus(
  history: unknown,
  now: number,
): { status: "ok" | "could not read" | "not on record" | "nothing found"; state: NotebookState | null } {
  if (typeof now !== "number" || !Number.isFinite(now)) return { status: "could not read", state: null };
  if (history === null || history === undefined) return { status: "not on record", state: null };
  if (typeof history !== "object") return { status: "could not read", state: null };
  const rawEvents = Array.isArray(history) ? history : (history as BridgeHistory).events;
  if (!Array.isArray(rawEvents)) return { status: "could not read", state: null };
  if (rawEvents.length === 0) return { status: "nothing found", state: "never set up" };
  return { status: "ok", state: state(history as BridgeHistory | BridgeEvent[], now) };
}

/**
 * Where questions go. `current` is where they go now. Shaky changes nothing: before it is down the notebook keeps its turn, and
 * on the way back the document keeps its turn until two good answers in a row.
 */
export function route(currentState: NotebookState, current: NotebookRoute = "notebook"): NotebookRoute {
  if (currentState === "shaky") return current;
  return currentState === "working" ? "notebook" : "document feed";
}

/** One line for #team when questions start going somewhere else, and null when they don't. `current` is where they went until now. */
export function say(before: NotebookState, after: NotebookState, current: NotebookRoute = before === "down" || before === "never set up" ? "document feed" : "notebook"): string | null {
  if (before === after || route(after, current) === current) return null;
  if (after === "down") {
    return "Notebook bridge is down; using the plain document feed (questions answered from the document, no audio).";
  }
  if (after === "working") {
    return "Notebook bridge is working again; routing back to the notebook (audio available).";
  }
  return "Notebook bridge is not set up; using the plain document feed (questions answered from the document, no audio).";
}

/** Build a plain three-line document entry. Private sources return null and never go to the shared document. */
export function feedEntry(source: SourceInput | null | undefined): FeedEntry | null {
  if (!source || typeof source !== "object") return null;
  if (source.private === true) return null;
  const title = cleanText(source.title, 120) || "Untitled";
  const link = cleanText(source.link ?? source.url, 300);
  if (!link) return null;
  const date =
    typeof source.date === "number" && Number.isFinite(source.date)
      ? new Date(source.date).toISOString().slice(0, 10)
      : cleanText(source.date, 40) || "not on record";
  const rawLines = Array.isArray(source.lines)
    ? source.lines.map((l) => cleanText(l, 180)).filter(Boolean)
    : cleanText(source.summary, 500)
        .split(/(?<=[.!?])\s+/)
        .map((l) => l.trim())
        .filter(Boolean);
  const lines: [string, string, string] = [rawLines[0] ?? "not on record", rawLines[1] ?? "", rawLines[2] ?? ""];
  return { key: normalizeKey(link), title, link, date, lines };
}

/** Append a source to a shared feed, deduplicating so the same source twice is one entry. */
export function appendFeed(feed: FeedEntry[], source: SourceInput): { feed: FeedEntry[]; added: boolean } {
  const entry = feedEntry(source);
  if (!entry) return { feed: [...feed], added: false };
  if (feed.some((existing) => existing.key === entry.key)) {
    return { feed: [...feed], added: false };
  }
  return { feed: [...feed, entry], added: true };
}

/** Return feed entries missing from the notebook so they can be added back after recovery. */
export function missing(notebookSources: Array<{ link?: string; url?: string; key?: string }>, feed: FeedEntry[]): FeedEntry[] {
  const have = new Set(
    (Array.isArray(notebookSources) ? notebookSources : [])
      .map((s) => normalizeKey(String(s?.key ?? s?.link ?? s?.url ?? "")))
      .filter(Boolean),
  );
  return (Array.isArray(feed) ? feed : []).filter((entry) => entry && !have.has(entry.key));
}
