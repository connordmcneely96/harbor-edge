// Six-field progress note and strict review form (runway 205, part 1, #416).
//
// writeNote(fields) makes a note a person and code can both read; readNote(text) reads it back to the same fields.
//   Fields: goal, done, not done, decided (and why), ruled out, next step.
//   Lines:  note / goal: <json> / next: <json> / done: <json> ... / notdone: <json> ... / decided: <json> ... /
//           ruled: <json> ... / cut: <n>
// Every text value is a JSON string, so "|", quotes, line breaks and other languages survive the round trip.
// writeNote refuses an empty goal or next step. A "done" with no link or command behind it moves to "not done".
// readNote gives "could not read" for text it can't parse, and "not given" for a field that is not there.
// readReview reads a review form (claim, verdict, source, correction). A "does not hold" with no source is dropped
// and counted. A review has no field that changes a file, approves or merges; such text is kept as words only.
// Both fit a phone: 14 lines at most, the last one always `cut: <n>`. Lines that did not fit are counted, never hidden.
// "could not read", "not given" and an empty list ("[]" on the line) are three different answers.
// Part 1 is pure code: no network, no model, no storage, no clock.
// Part 2 (runway 205, #507, at the end) keeps the newest note per task thread and review advice per pull-request thread in two
// small tables, and reads them back for the Agents screen. It takes its storage as an argument, so it runs on node:sqlite in
// tests. Every function there catches its own faults: a note never stops the message, build or post it sits beside.

import type { AttemptSql } from "./attempts";

export const PHONE_LINES = 14;
export const COULD_NOT_READ = "could not read";
export const NOT_GIVEN = "not given";
export type NotGiven = typeof NOT_GIVEN;

export const NOTE_HEADER = "note";
export const REVIEW_HEADER = "review";
export const VERDICTS = ["holds", "does not hold", "can't tell"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface DoneItem { what: string; evidence: string }
export interface Decision { what: string; why: string }
export interface RuledOut { tried: string; why: string }

export interface NoteInput {
  goal: string;
  next: string;
  done?: readonly (DoneItem | { what: string; evidence?: string | null } | string)[] | null;
  notDone?: readonly string[] | null;
  decided?: readonly Decision[] | null;
  ruledOut?: readonly RuledOut[] | null;
}

export interface NoteFields {
  goal: string;
  next: string;
  done: DoneItem[] | NotGiven;
  notDone: string[] | NotGiven;
  decided: Decision[] | NotGiven;
  ruledOut: RuledOut[] | NotGiven;
}

export type WriteNoteResult =
  | { ok: true; text: string; cut: number; moved: number }
  | { ok: false; refused: string };
export type ReadNoteResult =
  | ({ ok: true; cut: number | NotGiven; moved: number } & NoteFields)
  | { ok: false; error: typeof COULD_NOT_READ; why: string };

export interface ReviewInput {
  claim: string;
  verdict: Verdict | string;
  source?: string | null;
  correction?: string | null;
}
export interface ReviewEntry {
  claim: string;
  verdict: Verdict;
  source: string | NotGiven;
  correction: string | NotGiven;
}
export type WriteReviewResult =
  | { ok: true; text: string; cut: number }
  | { ok: false; refused: string };
export type ReadReviewResult =
  | { ok: true; entries: ReviewEntry[]; dropped: number; cut: number | NotGiven }
  | { ok: false; error: typeof COULD_NOT_READ; why: string };

// ---- helpers ----

const INVISIBLE = /[\s​-‍⁠﻿]/g;
const blank = (s: unknown): boolean => typeof s !== "string" || s.replace(INVISIBLE, "") === "";
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A link, or a command (in backticks or after "$ "). Anything else is a claim, not evidence. */
export function hasEvidence(s: unknown): boolean {
  if (typeof s !== "string") return false;
  if (/https?:\/\/[^\s"'<>`]+/i.test(s)) return true;
  if (/`[^`\n]*[^`\s][^`\n]*`/.test(s)) return true;
  return /^\s*\$ +\S/.test(s);
}

function splitLines(text: string): string[] {
  // Only \n and \r\n end a line: U+2028 and a lone \r are text.
  return text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
}

/** Keeps `max` lines in all: the body (cut from the end) plus the final `cut: n` line. */
export function fitPhone(body: readonly string[], max = PHONE_LINES): { lines: string[]; cut: number } {
  const room = max - 1;
  const kept = body.slice(0, room);
  const cut = body.length - kept.length;
  return { lines: [...kept, `cut: ${cut}`], cut };
}

function parseLine(line: string): { key: string; value: string } | null {
  const m = /^([a-z]+): ([\s\S]*)$/.exec(line);
  return m ? { key: m[1], value: m[2] } : null;
}

function json(line: string): { ok: true; v: unknown } | { ok: false } {
  try { return { ok: true, v: JSON.parse(line) }; } catch { return { ok: false }; }
}

const bad = (why: string) => ({ ok: false as const, error: COULD_NOT_READ as typeof COULD_NOT_READ, why });

// ---- the note ----

export function writeNote(input: NoteInput): WriteNoteResult {
  if (!isObj(input)) return { ok: false, refused: "no note given" };
  if (blank(input.goal)) return { ok: false, refused: "goal is empty" };
  if (blank(input.next)) return { ok: false, refused: "next step is empty" };

  const list = <T>(name: string, v: unknown): readonly T[] | undefined | string => {
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v)) return `${name} is not a list`;
    return v as readonly T[];
  };
  const done = list<unknown>("done", input.done);
  const notDoneIn = list<unknown>("notDone", input.notDone);
  const decided = list<unknown>("decided", input.decided);
  const ruled = list<unknown>("ruledOut", input.ruledOut);
  for (const l of [done, notDoneIn, decided, ruled]) if (typeof l === "string") return { ok: false, refused: l };

  const doneOut: DoneItem[] = [];
  const notDone: string[] = [];
  let moved = 0;
  for (const [i, raw] of ((notDoneIn as readonly unknown[] | undefined) ?? []).entries()) {
    if (blank(raw)) return { ok: false, refused: `notDone[${i}] is empty` };
    notDone.push(raw as string);
  }
  for (const [i, raw] of ((done as readonly unknown[] | undefined) ?? []).entries()) {
    const item = typeof raw === "string" ? { what: raw, evidence: "" } : raw;
    if (!isObj(item) || blank(item.what)) return { ok: false, refused: `done[${i}] has no text` };
    const evidence = item.evidence;
    if (evidence !== undefined && evidence !== null && typeof evidence !== "string") {
      return { ok: false, refused: `done[${i}] evidence is not text` };
    }
    if (hasEvidence(evidence)) doneOut.push({ what: item.what as string, evidence: evidence as string });
    else { notDone.push(item.what as string); moved++; }
  }
  const decidedOut: Decision[] = [];
  for (const [i, raw] of ((decided as readonly unknown[] | undefined) ?? []).entries()) {
    if (!isObj(raw) || blank(raw.what) || blank(raw.why)) return { ok: false, refused: `decided[${i}] needs what and why` };
    decidedOut.push({ what: raw.what as string, why: raw.why as string });
  }
  const ruledOut: RuledOut[] = [];
  for (const [i, raw] of ((ruled as readonly unknown[] | undefined) ?? []).entries()) {
    if (!isObj(raw) || blank(raw.tried) || blank(raw.why)) return { ok: false, refused: `ruledOut[${i}] needs tried and why` };
    ruledOut.push({ tried: raw.tried as string, why: raw.why as string });
  }

  // goal and next come first, so a cut never takes them.
  const body = [NOTE_HEADER, `goal: ${JSON.stringify(input.goal)}`, `next: ${JSON.stringify(input.next)}`];
  const emit = (key: string, given: boolean, items: readonly unknown[]) => {
    if (!given) return;
    if (items.length === 0) body.push(`${key}: []`);
    for (const it of items) body.push(`${key}: ${JSON.stringify(it)}`);
  };
  emit("done", done !== undefined, doneOut);
  // moved items make notdone given even if the caller gave none
  emit("notdone", notDoneIn !== undefined || notDone.length > 0, notDone);
  emit("decided", decided !== undefined, decidedOut);
  emit("ruled", ruled !== undefined, ruledOut);
  // moved items exist only when done was given, so `done` is always emitted when something moved.
  const fit = fitPhone(body);
  return { ok: true, text: fit.lines.join("\n"), cut: fit.cut, moved };
}

const NOTE_KEYS = new Set(["goal", "next", "done", "notdone", "decided", "ruled", "cut"]);

export function readNote(text: unknown): ReadNoteResult {
  if (typeof text !== "string") return bad("not text");
  const lines = splitLines(text);
  if (lines.length === 0) return bad("empty");
  if (lines[0] !== NOTE_HEADER) return bad("no note header");

  const single: Record<string, unknown> = {};
  const lists: Record<string, unknown[] | undefined> = {};
  for (const line of lines.slice(1)) {
    const kv = parseLine(line);
    if (!kv || !NOTE_KEYS.has(kv.key)) return bad(`unknown line: ${line.slice(0, 20)}`);
    const { key, value } = kv;
    if (key === "goal" || key === "next" || key === "cut") {
      if (key in single) return bad(`${key} twice`);
      if (key === "cut") {
        if (!/^(0|[1-9]\d{0,8})$/.test(value)) return bad("cut is not a count");
        single.cut = Number(value);
      } else {
        const j = json(value);
        if (!j.ok || typeof j.v !== "string" || blank(j.v)) return bad(`${key} is not text`);
        single[key] = j.v;
      }
      continue;
    }
    if (value === "[]") {
      if (lists[key] !== undefined) return bad(`${key} empty and not empty`);
      lists[key] = [];
      continue;
    }
    const j = json(value);
    if (!j.ok) return bad(`${key} is not json`);
    const cur = lists[key] ?? [];
    if (lists[key] !== undefined && cur.length === 0) return bad(`${key} empty and not empty`);
    cur.push(j.v);
    lists[key] = cur;
  }
  if (!("goal" in single)) return bad("goal missing");
  if (!("next" in single)) return bad("next missing");

  let moved = 0;
  const pairs = <T>(key: string, a: string, b: string): T[] | NotGiven | null => {
    const l = lists[key];
    if (l === undefined) return NOT_GIVEN;
    const out: T[] = [];
    for (const v of l) {
      if (!isObj(v) || blank(v[a]) || blank(v[b]) && key !== "done" || typeof v[b] !== "string") return null;
      out.push({ [a]: v[a], [b]: v[b] } as T);
    }
    return out;
  };
  let done = pairs<DoneItem>("done", "what", "evidence");
  const decided = pairs<Decision>("decided", "what", "why");
  const ruledOut = pairs<RuledOut>("ruled", "tried", "why");
  if (done === null) return bad("done item is malformed");
  if (decided === null) return bad("decided item is malformed");
  if (ruledOut === null) return bad("ruled item is malformed");

  let notDone: string[] | NotGiven = NOT_GIVEN;
  if (lists.notdone !== undefined) {
    notDone = [];
    for (const v of lists.notdone) {
      if (typeof v !== "string" || blank(v)) return bad("notdone item is not text");
      notDone.push(v);
    }
  }
  if (done !== NOT_GIVEN) {
    // a hand-made note can say done with nothing behind it; same rule as writing
    const keep: DoneItem[] = [];
    for (const d of done) {
      if (hasEvidence(d.evidence)) keep.push(d);
      else { notDone = notDone === NOT_GIVEN ? [] : notDone; notDone.push(d.what); moved++; }
    }
    done = keep;
  }
  return {
    ok: true, goal: single.goal as string, next: single.next as string,
    done, notDone, decided, ruledOut,
    cut: "cut" in single ? (single.cut as number) : NOT_GIVEN, moved,
  };
}

// ---- the review form ----

const normVerdict = (s: string): Verdict | null => {
  const v = s.trim().replace(/[’‘]/g, "'");
  return (VERDICTS as readonly string[]).includes(v) ? (v as Verdict) : null;
};

export function writeReview(input: readonly ReviewInput[]): WriteReviewResult {
  if (!Array.isArray(input)) return { ok: false, refused: "no review given" };
  const chunks: string[][] = [];
  for (const [i, e] of input.entries()) {
    if (!isObj(e) || blank(e.claim)) return { ok: false, refused: `review[${i}] has no claim` };
    const verdict = typeof e.verdict === "string" ? normVerdict(e.verdict) : null;
    if (!verdict) return { ok: false, refused: `review[${i}] verdict is not one of ${VERDICTS.join(", ")}` };
    for (const k of ["source", "correction"] as const) {
      const v = e[k];
      if (v !== undefined && v !== null && typeof v !== "string") return { ok: false, refused: `review[${i}] ${k} is not text` };
    }
    if (verdict === "does not hold" && blank(e.source)) return { ok: false, refused: `review[${i}] does not hold with no source` };
    const c = [`claim: ${JSON.stringify(e.claim)}`, `verdict: ${verdict}`];
    if (!blank(e.source)) c.push(`source: ${JSON.stringify(e.source)}`);
    if (!blank(e.correction)) c.push(`correction: ${JSON.stringify(e.correction)}`);
    chunks.push(c);
  }
  // whole entries only: half an entry would not read back
  const body = [REVIEW_HEADER];
  for (const c of chunks) {
    if (body.length + c.length > PHONE_LINES - 1) break;
    body.push(...c);
  }
  const total = 1 + chunks.reduce((n, c) => n + c.length, 0);
  const fit = fitPhone(body);
  const cut = total - body.length;
  fit.lines[fit.lines.length - 1] = `cut: ${cut}`;
  return { ok: true, text: fit.lines.join("\n"), cut };
}

const REVIEW_KEYS = new Set(["claim", "verdict", "source", "correction", "cut"]);

export function readReview(text: unknown): ReadReviewResult {
  if (typeof text !== "string") return bad("not text");
  const lines = splitLines(text);
  if (lines.length === 0) return bad("empty");
  if (lines[0] !== REVIEW_HEADER) return bad("no review header");

  type Draft = { claim: string; verdict?: Verdict; source?: string; correction?: string };
  const drafts: Draft[] = [];
  let cut: number | NotGiven = NOT_GIVEN;
  for (const line of lines.slice(1)) {
    const kv = parseLine(line);
    if (!kv || !REVIEW_KEYS.has(kv.key)) return bad(`unknown line: ${line.slice(0, 20)}`);
    const { key, value } = kv;
    if (key === "cut") {
      if (cut !== NOT_GIVEN || !/^(0|[1-9]\d{0,8})$/.test(value)) return bad("cut is not a count");
      cut = Number(value);
      continue;
    }
    if (key === "claim") {
      const j = json(value);
      if (!j.ok || typeof j.v !== "string" || blank(j.v)) return bad("claim is not text");
      drafts.push({ claim: j.v });
      continue;
    }
    const d = drafts[drafts.length - 1];
    if (!d) return bad(`${key} before any claim`);
    if (key === "verdict") {
      const v = normVerdict(value);
      if (!v || d.verdict) return bad("verdict is missing, repeated or not one of the three");
      d.verdict = v;
    } else {
      const j = json(value);
      if (!j.ok || typeof j.v !== "string") return bad(`${key} is not text`);
      if (d[key as "source" | "correction"] !== undefined) return bad(`${key} twice`);
      d[key as "source" | "correction"] = j.v;
    }
  }
  const entries: ReviewEntry[] = [];
  let dropped = 0;
  for (const d of drafts) {
    if (!d.verdict) return bad("a claim has no verdict");
    if (d.verdict === "does not hold" && blank(d.source)) { dropped++; continue; }
    entries.push({
      claim: d.claim, verdict: d.verdict,
      source: blank(d.source) ? NOT_GIVEN : (d.source as string),
      correction: blank(d.correction) ? NOT_GIVEN : (d.correction as string),
    });
  }
  return { ok: true, entries, dropped, cut };
}

// ---- part 2: keep the newest note, keep review advice, read both back ----

/** What every agent is told about the form, in its briefing. test/progress-note.test.ts reads the example back with readNote. */
export const NOTE_RULE = 'When you stop or change step, post your progress as a message of its own in the task\'s thread, one field a line: note ⏎ goal: "…" ⏎ next: "…" ⏎ done: {"what":"…","evidence":"<link or command>"} ⏎ notdone: "…" (⏎ is a line break; every value is JSON; repeat done and notdone as needed; done with no evidence is shown as not done).';
/** A note is 14 lines; a line of more than this many characters in all is not a phone-sized note. */
export const NOTE_MAX_CHARS = 6000;
const SHOW_CHARS = 600;

export interface HeardMsg { spaceId: string; threadRootId: string; messageId: string; body: string; private: boolean; at?: number | null }
/** "not a note" (prose, nothing to read) and "unreadable" (it says it is a note and is not one) are different answers. */
export type HeardNote = "kept" | "older" | "not a note" | "unreadable" | "too long" | "not a task thread" | "failed";
export type HeardReview = "kept" | "older" | "not a review" | "unreadable" | "too long" | "empty review" | "no pull request" | "failed";

export function ensureNotes(sql: AttemptSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS task_notes (space TEXT NOT NULL, root TEXT NOT NULL, message_id TEXT NOT NULL, repo TEXT NOT NULL, issue INTEGER NOT NULL, body TEXT NOT NULL, at_ms INTEGER NOT NULL, private INTEGER NOT NULL DEFAULT 0, seen_at INTEGER NOT NULL, PRIMARY KEY (space, root))");
  sql.exec("CREATE TABLE IF NOT EXISTS review_advice (space TEXT NOT NULL, root TEXT NOT NULL, message_id TEXT NOT NULL, repo TEXT NOT NULL, issue INTEGER NOT NULL, body TEXT NOT NULL, at_ms INTEGER NOT NULL, private INTEGER NOT NULL DEFAULT 0, seen_at INTEGER NOT NULL, PRIMARY KEY (space, root))");
}

/** The message's own time, never later than now: a clock set far ahead must not shut out every later note. No time given means now. */
export function stamp(at: unknown, now: number): number {
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? Math.min(Math.floor(at), now) : now;
}

const firstLine = (body: string): string => splitLines(body)[0] ?? "";
const goodMsg = (m: HeardMsg | null | undefined): m is HeardMsg =>
  !!m && typeof m.body === "string" && typeof m.spaceId === "string" && !!m.spaceId && typeof m.threadRootId === "string" && !!m.threadRootId && typeof m.messageId === "string" && !!m.messageId;

/** The build issue a thread belongs to, and whether a pull request is recorded for it. Throws when storage can't be read. */
function taskOfThread(sql: AttemptSql, space: string, root: string): { repo: string; issue: number; pull: boolean } | null {
  const item = sql.exec("SELECT id, issue, issue_repo FROM items WHERE space_id = ? AND root_id = ? AND issue IS NOT NULL LIMIT 1", space, root).toArray()[0];
  if (item && item.issue_repo) {
    const pull = sql.exec("SELECT 1 AS n FROM pulls WHERE item_id = ? LIMIT 1", String(item.id)).toArray().length > 0;
    return { repo: String(item.issue_repo), issue: Number(item.issue), pull };
  }
  const hub = sql.exec("SELECT repo, issue FROM hub WHERE space_id = ? AND root_id = ? AND issue IS NOT NULL LIMIT 1", space, root).toArray()[0];
  return hub && hub.repo ? { repo: String(hub.repo), issue: Number(hub.issue), pull: false } : null;
}

function keep(sql: AttemptSql, table: "task_notes" | "review_advice", m: HeardMsg, t: { repo: string; issue: number }, body: string, now: number): "kept" | "older" {
  const at = stamp(m.at, now);
  // One statement decides: a note replaces the kept one only when it is strictly newer. Two events at once cannot both win.
  sql.exec(`INSERT INTO ${table} (space, root, message_id, repo, issue, body, at_ms, private, seen_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(space, root) DO UPDATE SET message_id = excluded.message_id, repo = excluded.repo, issue = excluded.issue, body = excluded.body, at_ms = excluded.at_ms, private = excluded.private, seen_at = excluded.seen_at
    WHERE excluded.at_ms > ${table}.at_ms`, m.spaceId, m.threadRootId, m.messageId, t.repo.toLowerCase(), t.issue, body, at, m.private ? 1 : 0, now);
  const got = sql.exec(`SELECT message_id FROM ${table} WHERE space = ? AND root = ?`, m.spaceId, m.threadRootId).toArray()[0];
  return got && got.message_id === m.messageId ? "kept" : "older";
}

/** A message that is only a note, in a task's thread, is kept as that thread's newest note. It changes nothing else. Never throws. */
export function hearNote(sql: AttemptSql, m: HeardMsg, now: number): HeardNote {
  try {
    if (!goodMsg(m)) return "not a note";
    const body = m.body.trim();
    if (firstLine(body) !== NOTE_HEADER) return "not a note";
    if (body.length > NOTE_MAX_CHARS) return "too long";
    if (!readNote(body).ok) return "unreadable";
    ensureNotes(sql);
    const t = taskOfThread(sql, m.spaceId, m.threadRootId);
    return t ? keep(sql, "task_notes", m, t, body, now) : "not a task thread";
  } catch { return "failed"; }
}

/** A review form in the thread of a pull request is kept on the card as advice. Anything else is left alone: no reply, no write. Never throws. */
export function hearReview(sql: AttemptSql, m: HeardMsg, now: number): HeardReview {
  try {
    if (!goodMsg(m)) return "not a review";
    const body = m.body.trim();
    if (firstLine(body) !== REVIEW_HEADER) return "not a review";
    if (body.length > NOTE_MAX_CHARS) return "too long";
    const r = readReview(body);
    if (!r.ok) return "unreadable";
    if (r.entries.length === 0) return "empty review";
    ensureNotes(sql);
    const t = taskOfThread(sql, m.spaceId, m.threadRootId);
    return t && t.pull ? keep(sql, "review_advice", m, t, body, now) : "no pull request";
  } catch { return "failed"; }
}

const clip = (s: string): string => (s.length > SHOW_CHARS ? `${s.slice(0, SHOW_CHARS)}…` : s);

/** "none" = nothing is on record. "unreadable" = it could not be looked up or read. "private" = it exists and this reader may not see it. Never 0, never empty. */
export type NoteView =
  | { state: "none" } | { state: "unreadable" } | { state: "private" }
  | { state: "found"; at: number; goal: string; next: string; done: DoneItem[] | NotGiven; notDone: string[] | NotGiven; moved: number };
export type AdviceView =
  | { state: "none" } | { state: "unreadable" } | { state: "private" }
  | { state: "found"; at: number; entries: ReviewEntry[]; dropped: number };

/** The newest note for a build issue from a shared Space. A private Space's note is never in the answer. */
export function noteFor(sql: AttemptSql, repo: string, issue: number): NoteView {
  try {
    ensureNotes(sql);
    const row = sql.exec("SELECT body, at_ms FROM task_notes WHERE repo = ? AND issue = ? AND private = 0 ORDER BY at_ms DESC, seen_at DESC LIMIT 1", repo.toLowerCase(), issue).toArray()[0];
    if (!row) return { state: "none" };
    const r = readNote(String(row.body));
    if (!r.ok) return { state: "unreadable" };
    const list = <T>(v: T[] | NotGiven, f: (x: T) => T): T[] | NotGiven => (v === NOT_GIVEN ? v : v.map(f));
    return {
      state: "found", at: Number(row.at_ms), goal: clip(r.goal), next: clip(r.next), moved: r.moved,
      done: list(r.done, (d) => ({ what: clip(d.what), evidence: clip(d.evidence) })), notDone: list(r.notDone, clip),
    };
  } catch { return { state: "unreadable" }; }
}

/** The newest review advice for a build issue's pull request, from a shared Space only. */
export function adviceFor(sql: AttemptSql, repo: string, issue: number): AdviceView {
  try {
    ensureNotes(sql);
    const row = sql.exec("SELECT body, at_ms FROM review_advice WHERE repo = ? AND issue = ? AND private = 0 ORDER BY at_ms DESC, seen_at DESC LIMIT 1", repo.toLowerCase(), issue).toArray()[0];
    if (!row) return { state: "none" };
    const r = readReview(String(row.body));
    if (!r.ok) return { state: "unreadable" };
    const entries = r.entries.map((e) => ({ claim: clip(e.claim), verdict: e.verdict, source: e.source === NOT_GIVEN ? e.source : clip(e.source), correction: e.correction === NOT_GIVEN ? e.correction : clip(e.correction) }));
    return { state: "found", at: Number(row.at_ms), entries, dropped: r.dropped };
  } catch { return { state: "unreadable" }; }
}

/** What the Agents screen gets for one run. A private run's note stays in its own thread. */
export function progressFor(sql: AttemptSql, repo: string, issue: number, hidden: boolean): { note: NoteView; advice: AdviceView } {
  if (hidden) return { note: { state: "private" }, advice: { state: "private" } };
  return { note: noteFor(sql, repo, issue), advice: adviceFor(sql, repo, issue) };
}
