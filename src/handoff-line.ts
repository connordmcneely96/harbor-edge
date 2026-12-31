// One-line hand-off with a real blocked state (runway 204, part 1, #345).
//
// writeLine(fields) makes one line that a person and code can both read; readLine(text) reads it back to the same fields.
// Format: handoff | task=<json> | state=<state> | link=<json> | next=<json> | by=<json> | file=<json> | at=<json>
//         [| question=<json> | answerer=<json>] [| ruled=<json array, newest first>]
// Every text field is a JSON string, so "|", "=", quotes, newlines and other languages survive the round trip.
// blocked needs the exact question and who can answer it; without both, writeLine refuses and says what is missing.
// done needs a link; without one it is read as ready, and the result says so.
// A line that can't be read gives "could not read", never a guess.
// whoHolds(lines, file) gives the newest holder of a file, "nobody", or "two at once" with both names.
// Pure code: no network, no model, no storage, no clock read. The hear/keep part at the end (part 2) takes its storage and
// its two effects (a reply in the thread, a phone ping) as arguments, so it runs the same on node:sqlite in tests.

import { scrub, type AttemptSql } from "./attempts";

export const STATES = ["working", "ready", "blocked", "done"] as const;
export type HandoffState = (typeof STATES)[number];

export const PREFIX = "handoff";
export const SEP = " | ";
export const RULED_OUT_MAX = 5;
export const COULD_NOT_READ = "could not read";
export const NOBODY = "nobody";
export const TWO_AT_ONCE = "two at once";
export const DONE_NO_LINK_NOTE = "done with no link, read as ready";

export interface RuledOut { tried: string; why: string }

export interface HandoffInput {
  task: string;
  state: HandoffState | string;
  link?: string | null;
  next?: string | null;
  by?: string | null;
  file?: string | null;
  at?: string | null;
  question?: string | null;
  answerer?: string | null;
  ruledOut?: readonly (RuledOut | string)[] | null;
}

export interface HandoffFields {
  task: string;
  state: HandoffState;
  link: string;
  next: string;
  by: string;
  file: string;
  at: string;
  question: string;
  answerer: string;
  ruledOut: RuledOut[];
  /** Set only when a done line had no link and was read as ready. */
  note?: string;
}

export type WriteResult =
  | { ok: true; line: string; dropped: number }
  | { ok: false; refused: string; missing: string[] };

export type ReadResult = ({ ok: true } & HandoffFields) | { ok: false; error: typeof COULD_NOT_READ };

export type HolderResult =
  | { holder: string }
  | { holder: typeof NOBODY }
  | { holder: typeof TWO_AT_ONCE; names: string[] };

const TEXT_KEYS = ["task", "link", "next", "by", "file", "at", "question", "answerer"] as const;
const REQUIRED_KEYS = ["task", "state", "link", "next", "by", "file", "at"] as const;
const ALL_KEYS = new Set<string>([...TEXT_KEYS, "state", "ruled"]);

const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** A ruled-out entry given as a string "tried: why" is split at the first ": "; otherwise the whole text is what was tried. */
function ruledEntry(e: unknown): RuledOut | null {
  if (typeof e === "string") {
    if (!e.trim()) return null;
    const i = e.indexOf(": ");
    return i > 0 ? { tried: e.slice(0, i), why: e.slice(i + 2) } : { tried: e, why: "" };
  }
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    if (typeof o.tried !== "string" || (o.why !== undefined && typeof o.why !== "string")) return null;
    if (!o.tried.trim() && !text(o.why).trim()) return null;
    return { tried: o.tried, why: text(o.why) };
  }
  return null;
}

/** Newest first, at most five. Returns the kept list and how many older ones were dropped. */
export function keepRuledOut(list: unknown): { kept: RuledOut[]; dropped: number } | null {
  if (list === undefined || list === null) return { kept: [], dropped: 0 };
  if (!Array.isArray(list)) return null;
  const all: RuledOut[] = [];
  for (const e of list) {
    const r = ruledEntry(e);
    if (!r) return null;
    all.push(r);
  }
  return { kept: all.slice(0, RULED_OUT_MAX), dropped: Math.max(0, all.length - RULED_OUT_MAX) };
}

const q = (s: string) => JSON.stringify(s);

/**
 * Make the one line. Refuses (never throws) when the input is not an object, the task is empty, the state is not one of
 * the four, a text field is not a string, the ruled-out list is malformed, or blocked lacks its question or answerer.
 */
export function writeLine(input: HandoffInput): WriteResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, refused: "refused: no hand-off given", missing: ["task", "state"] };
  }
  const o = input as unknown as Record<string, unknown>;
  const missing: string[] = [];
  if (!filled(o.task)) missing.push("task");
  const state = typeof o.state === "string" ? o.state.trim().toLowerCase() : "";
  if (!(STATES as readonly string[]).includes(state)) missing.push("state (working, ready, blocked or done)");
  for (const k of TEXT_KEYS) {
    if (k !== "task" && o[k] !== undefined && o[k] !== null && typeof o[k] !== "string") missing.push(`${k} as text`);
  }
  const ruled = keepRuledOut(o.ruledOut);
  if (!ruled) missing.push("ruled-out list of what was tried and why it failed");
  if (state === "blocked") {
    if (!filled(o.question)) missing.push("the exact question");
    if (!filled(o.answerer)) missing.push("who can answer it");
  }
  if (missing.length) return { ok: false, refused: `refused: missing ${missing.join(", ")}`, missing };

  const parts = [
    PREFIX,
    `task=${q(o.task as string)}`,
    `state=${state}`,
    `link=${q(text(o.link))}`,
    `next=${q(text(o.next))}`,
    `by=${q(text(o.by))}`,
    `file=${q(text(o.file))}`,
    `at=${q(text(o.at))}`,
  ];
  if (state === "blocked") parts.push(`question=${q(o.question as string)}`, `answerer=${q(o.answerer as string)}`);
  if (ruled!.kept.length) parts.push(`ruled=${JSON.stringify(ruled!.kept.map((r) => [r.tried, r.why]))}`);
  return { ok: true, line: parts.join(SEP), dropped: ruled!.dropped };
}


/** End index of the JSON string or array that starts at i, or -1. Brackets and " | " inside strings are skipped. */
function jsonEnd(line: string, i: number): number {
  const open = line[i];
  if (open !== '"' && open !== "[") return -1;
  let depth = 0;
  for (let j = i; j < line.length; j++) {
    const c = line[j];
    if (c === '"') {
      // skip the whole string
      j++;
      while (j < line.length && line[j] !== '"') { if (line[j] === "\\") j++; j++; }
      if (j >= line.length) return -1;
      if (open === '"') return j + 1;
      continue;
    }
    if (open === "[") {
      if (c === "[") depth++;
      else if (c === "]") { depth--; if (depth === 0) return j + 1; }
    }
  }
  return -1;
}

const fail = (): ReadResult => ({ ok: false, error: COULD_NOT_READ });

/** Parse one JSON value that takes the whole string, or undefined. */
function jsonValue(s: string): unknown {
  try { return JSON.parse(s); } catch { return undefined; }
}

/**
 * Read one line back. Anything that is not exactly one well-formed hand-off line gives "could not read".
 * A done line with no link is read as ready, with a note that says so.
 */
export function readLine(input: unknown): ReadResult {
  if (typeof input !== "string") return fail();
  const line = input.replace(/\r?\n$/, "");
  if (!line.trim() || /[\r\n]/.test(line)) return fail();
  // Walk the line instead of splitting it, because a JSON string may itself hold " | ".
  if (!line.startsWith(PREFIX)) return fail();
  const got = new Map<string, string>();
  let pos = PREFIX.length;
  while (pos < line.length) {
    if (!line.startsWith(SEP, pos)) return fail();
    pos += SEP.length;
    const eq = line.indexOf("=", pos);
    if (eq <= pos) return fail();
    const k = line.slice(pos, eq);
    if (!ALL_KEYS.has(k) || got.has(k)) return fail();
    pos = eq + 1;
    let end: number;
    if (k === "state") {
      end = line.indexOf(SEP, pos);
      if (end < 0) end = line.length;
    } else {
      const e = jsonEnd(line, pos);
      if (e < 0) return fail();
      end = e;
    }
    got.set(k, line.slice(pos, end));
    pos = end;
  }
  for (const k of REQUIRED_KEYS) if (!got.has(k)) return fail();

  const vals: Record<string, string> = {};
  for (const k of TEXT_KEYS) {
    if (!got.has(k)) { vals[k] = ""; continue; }
    const v = jsonValue(got.get(k)!);
    if (typeof v !== "string") return fail();
    vals[k] = v;
  }
  if (!vals.task!.trim()) return fail();

  const state = got.get("state")!;
  if (!(STATES as readonly string[]).includes(state)) return fail();

  if (state === "blocked") {
    if (!filled(vals.question) || !filled(vals.answerer)) return fail();
  } else if (got.has("question") || got.has("answerer")) {
    return fail();
  }

  let ruledOut: RuledOut[] = [];
  if (got.has("ruled")) {
    const v = jsonValue(got.get("ruled")!);
    if (!Array.isArray(v) || v.length === 0 || v.length > RULED_OUT_MAX) return fail();
    for (const e of v) {
      if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== "string" || typeof e[1] !== "string") return fail();
      ruledOut.push({ tried: e[0], why: e[1] });
    }
  }

  const out: { ok: true } & HandoffFields = {
    ok: true,
    task: vals.task!,
    state: state as HandoffState,
    link: vals.link!,
    next: vals.next!,
    by: vals.by!,
    file: vals.file!,
    at: vals.at!,
    question: state === "blocked" ? vals.question! : "",
    answerer: state === "blocked" ? vals.answerer! : "",
    ruledOut,
  };
  if (state === "done" && !out.link.trim()) {
    out.state = "ready";
    out.note = DONE_NO_LINK_NOTE;
  }
  return out;
}

/** Milliseconds for an ISO time or a plain number of milliseconds; null when it can't be read as a time. */
export function timeOf(at: string): number | null {
  const s = at.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const d = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}/);
  if (!d) return null;
  // Part 2 fix: Date.parse rolls 31 February over to 3 March, so a day that does not exist is not a time.
  const day = Number(d[3]), month = Number(d[2]);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(Number(d[1]), month, 0)).getUTCDate()) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/**
 * One writer per file. Looks at readable lines for that file that name a writer (by).
 * - When every such line has a readable time, the newest time wins.
 * - Otherwise the last line in the list wins (the list is in the order written).
 * - done lines do not hold a file: if the newest line for the file is done, the answer is "nobody".
 * - Two or more different writers at the same newest moment give "two at once" with every name, in the order seen.
 * Lines that can't be read are skipped. Never throws.
 */
export function whoHolds(lines: unknown, file: unknown): HolderResult {
  if (!Array.isArray(lines) || typeof file !== "string" || !file.trim()) return { holder: NOBODY };
  type Seen = { by: string; state: HandoffState; t: number | null; i: number };
  const seen: Seen[] = [];
  lines.forEach((l, i) => {
    const r = readLine(l);
    if (!r.ok || r.file !== file || !r.by.trim()) return;
    seen.push({ by: r.by, state: r.state, t: timeOf(r.at), i });
  });
  if (!seen.length) return { holder: NOBODY };

  const timed = seen.every((s) => s.t !== null);
  let newest: Seen[];
  if (timed) {
    const max = Math.max(...seen.map((s) => s.t!));
    newest = seen.filter((s) => s.t === max);
  } else {
    newest = [seen[seen.length - 1]!];
  }
  // At one moment, a done line from a writer ends that writer's hold.
  const lastOf = new Map<string, Seen>();
  for (const s of newest) lastOf.set(s.by, s);
  const holders = [...lastOf.values()].filter((s) => s.state !== "done").map((s) => s.by);
  if (!holders.length) return { holder: NOBODY };
  if (holders.length === 1) return { holder: holders[0]! };
  return { holder: TWO_AT_ONCE, names: holders };
}

// ── Part 2: hear a hand-over line in a thread, keep the latest per task, say what a person needs to know ──────────────────

/** One sentence for the briefing, so agents start using the line. */
export const HANDOFF_RULE = 'To hand over or say you are stuck, post one line alone in the task\'s thread: handoff | task="…" | state=working|ready|blocked|done | link="…" | next="…" | by="…" | file="…" | at="<ISO time>" (blocked adds | question="…" | answerer="…"; every value is a JSON string). If you can name two to four answers, write the question like this and it goes in the next set of questions: Which key? a) the old one b) a new one (suggested: b because the old one runs out). Add "Deadline: <ISO time>Z" or "stops all work" only when that is true.';
/** The rules version agents are told when this sentence is part of the rules. */
export const HANDOFF_RULES_VERSION = "r1+h2";

export function ensureHandoffs(sql: AttemptSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS handoff_lines (task TEXT NOT NULL, space TEXT NOT NULL, line TEXT NOT NULL, state TEXT NOT NULL, file TEXT NOT NULL, by_name TEXT NOT NULL, at_ms INTEGER, private INTEGER NOT NULL DEFAULT 0, seen_at INTEGER NOT NULL, PRIMARY KEY (task, space))");
  sql.exec("CREATE TABLE IF NOT EXISTS handoff_once (key TEXT PRIMARY KEY, at INTEGER NOT NULL)");
}

export interface HeardMessage { spaceId: string; threadRootId: string; body: string; private: boolean }
export interface HearEffects {
  /** A quiet note in the same thread (no wake, no @). */
  reply(text: string): Promise<unknown>;
  /** One phone ping. Only for a person who has to answer. */
  ping(title: string, body: string): Promise<unknown>;
}
export type Heard = "unreadable" | "older" | "kept" | "blocked pinged" | "blocked already told" | "two at once noted" | "failed";

/** Take the one-time claim for a key. Synchronous, so two deliveries at once cannot both win. */
function claim(sql: AttemptSql, key: string, now: number): boolean {
  if (sql.exec("SELECT 1 AS n FROM handoff_once WHERE key = ?", key).toArray().length) return false;
  sql.exec("INSERT INTO handoff_once (key, at) VALUES (?,?)", key, now);
  return true;
}
const release = (sql: AttemptSql, key: string) => { try { sql.exec("DELETE FROM handoff_once WHERE key = ?", key); } catch { /* nothing to give back */ } };
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Read one message body. Only a body that is exactly one hand-over line counts: a line quoted in a reply, inside code or
 * among prose is not read, and nothing is said back. The latest line per (task, space) is kept; a line whose time is older
 * than the kept one does not replace it. A blocked line says its question once (same question again: silent). Two writers
 * on one file at the same moment get one quiet note in the thread. A private Space's line stays in its own thread and its
 * ping carries no words. Never throws.
 */
export async function hearHandoff(sql: AttemptSql, m: HeardMessage, fx: HearEffects, now: number): Promise<Heard> {
  try {
    if (!m || typeof m.body !== "string" || !m.spaceId || !m.threadRootId) return "unreadable";
    const body = m.body.trim();
    const r = readLine(body);
    if (!r.ok) return "unreadable";
    ensureHandoffs(sql);
    const task = norm(r.task), space = m.spaceId, t = timeOf(r.at);
    const old = sql.exec("SELECT at_ms FROM handoff_lines WHERE task = ? AND space = ?", task, space).toArray()[0];
    const oldT = old && old.at_ms !== null && old.at_ms !== undefined ? Number(old.at_ms) : null;
    if (old && t !== null && oldT !== null && t < oldT) return "older";
    sql.exec("INSERT INTO handoff_lines (task, space, line, state, file, by_name, at_ms, private, seen_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(task, space) DO UPDATE SET line = excluded.line, state = excluded.state, file = excluded.file, by_name = excluded.by_name, at_ms = excluded.at_ms, private = excluded.private, seen_at = excluded.seen_at",
      task, space, body, r.state, r.file, r.by, t, m.private ? 1 : 0, now);
    const say = (text: string) => fx.reply(text);

    if (r.state === "blocked") {
      const key = `blocked:${space}:${task}:${norm(r.question).slice(0, 300)}`;
      if (!claim(sql, key, now)) return "blocked already told";
      try {
        const who = scrub(r.by, 60) || "An agent";
        // The thread it was posted in gets the words; a ping carries them only from a shared Space.
        await say(`⏸ ${who} is blocked on ${scrub(r.task, 80)}: ${scrub(r.question, 300)} Who can answer: ${scrub(r.answerer, 80)}.`);
        await fx.ping(`⏸ ${scrub(r.task, 80)} is blocked`, m.private ? "Open the thread in your Space to answer." : `${scrub(r.question, 200)} (${scrub(r.answerer, 60)})`);
      } catch { release(sql, key); return "failed"; }
      return "blocked pinged";
    }

    if (r.file.trim()) {
      const same = sql.exec("SELECT line FROM handoff_lines WHERE space = ? AND file = ?", space, r.file).toArray().map((x) => String(x.line));
      const h = whoHolds(same, r.file);
      if (h.holder === TWO_AT_ONCE && "names" in h) {
        const key = `two:${space}:${r.file}:${[...h.names].map(norm).sort().join("+")}:${t ?? "?"}`;
        if (!claim(sql, key, now)) return "kept";
        try {
          await say(`Two agents hold ${scrub(r.file, 120)} at the same moment: ${h.names.map((n) => scrub(n, 60)).join(" and ")}. Nobody needs to act yet; one of you finish or hand it over, and the other wait.`);
        } catch { release(sql, key); return "failed"; }
        return "two at once noted";
      }
    }
    return "kept";
  } catch {
    return "failed";
  }
}

/** Blocked lines still open, newest first. A private Space's question is never in the text. */
export function blockedNow(sql: AttemptSql): { task: string; by: string; question: string | null }[] | null {
  try {
    ensureHandoffs(sql);
    return sql.exec("SELECT task, line, by_name, private FROM handoff_lines WHERE state = 'blocked' ORDER BY seen_at DESC LIMIT 20").toArray().map((x) => {
      const r = readLine(String(x.line));
      return { task: String(x.task), by: String(x.by_name), question: x.private || !r.ok ? null : scrub(r.question, 200) };
    });
  } catch { return null; } // could not look is not "none are blocked"
}
