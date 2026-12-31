// Stuck flags on a task (runway 268, part 2, #251).
//
// Three flags: "no_record" (finished with no record), "quiet" (24 hours with no news), "stuck" (48 hours).
// A fourth, "no_briefing" (started without the briefing), waits for runway 264: it is in the type and raised nowhere.
// These sit on top of src/stall.ts (the 3 or 12 hour alert) and the dispatcher's `needs-human` label. They add no
// second failure counter and send no phone alert; they show in the morning standup, `status` and `bridge()`.
// One flag of a kind per task (the table key), so a repeat sweep or a repeat webhook raises nothing new.
// Pure SQL on the Durable Object's SQLite, so tests run it on node:sqlite.

import { RECORD_MARK, scrub, type AttemptSql } from "./attempts";
import { ensureHandoffs } from "./handoff-line";

export type FlagKind = "no_record" | "quiet" | "stuck" | "no_briefing";
export const QUIET_MS = 24 * 3_600_000;
export const STUCK_MS = 48 * 3_600_000;
const KINDS: FlagKind[] = ["no_record", "quiet", "stuck", "no_briefing"];

export interface FlagTask { repo: string; number: number; title: string; private: boolean; kinds: FlagKind[]; since: number }

export function ensureFlags(sql: AttemptSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS task_flags (
    repo TEXT NOT NULL,
    issue INTEGER NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    private INTEGER NOT NULL DEFAULT 0,
    raised_at INTEGER NOT NULL,
    closed_at INTEGER,
    closed_by TEXT,
    closed_note TEXT,
    PRIMARY KEY (repo, issue, kind)
  )`);
  try { ensureHandoffs(sql); } catch { /* the hand-over table never stops the flags table or the start */ }
}

/** Raise a flag unless this task already has one of the kind (open or closed). Returns true when it is new. */
export function raiseFlag(sql: AttemptSql, repo: string, issue: number, kind: FlagKind, title: string, priv: boolean, now = Date.now()): boolean {
  if (!repo || !Number.isInteger(issue) || issue <= 0 || !KINDS.includes(kind)) return false;
  const r = repo.toLowerCase();
  if (sql.exec("SELECT 1 AS n FROM task_flags WHERE repo = ? AND issue = ? AND kind = ?", r, issue, kind).toArray().length) return false;
  sql.exec("INSERT OR IGNORE INTO task_flags (repo, issue, kind, title, private, raised_at) VALUES (?,?,?,?,?,?)", r, issue, kind, priv ? "" : scrub(title, 80), priv ? 1 : 0, now);
  return true;
}

/** Close an open flag, with who and a short note. Returns true when one was open. The note is kept. */
export function closeFlag(sql: AttemptSql, repo: string, issue: number, kind: FlagKind, note: string, by: string, now = Date.now()): boolean {
  const r = repo.toLowerCase();
  const open = sql.exec("SELECT 1 AS n FROM task_flags WHERE repo = ? AND issue = ? AND kind = ? AND closed_at IS NULL", r, issue, kind).toArray().length;
  if (!open) return false;
  sql.exec("UPDATE task_flags SET closed_at = ?, closed_by = ?, closed_note = ? WHERE repo = ? AND issue = ? AND kind = ? AND closed_at IS NULL", now, scrub(by, 40), scrub(note, 140), r, issue, kind);
  return true;
}

const labelNames = (labels: unknown): string[] =>
  (Array.isArray(labels) ? labels : []).map((l) => String((typeof l === "string" ? l : (l as { name?: unknown })?.name) ?? "").toLowerCase());

/** Which silence flags an open `building` issue has earned: quiet from 24 hours, stuck from 48 (both at exactly the limit). */
export function silenceKinds(issue: Record<string, any>, now: number, inReview: Set<number> = new Set()): FlagKind[] {
  if (!issue || typeof issue.number !== "number" || issue.pull_request || (issue.state && issue.state !== "open") || inReview.has(issue.number)) return [];
  const names = labelNames(issue.labels);
  if (!names.includes("building") || names.includes("needs-human")) return []; // needs-human is its own card
  const at = Date.parse(String(issue.updated_at ?? ""));
  if (!Number.isFinite(at)) return [];
  const age = now - at;
  return age >= STUCK_MS ? ["quiet", "stuck"] : age >= QUIET_MS ? ["quiet"] : [];
}

/** News takes the silence flags down: a building task that moved again, or is not building any more. The row goes, so a later silence flags again. */
export function clearSilence(sql: AttemptSql, repo: string, building: Array<Record<string, any>>, now: number, inReview: Set<number>): void {
  const still = new Map((Array.isArray(building) ? building : []).map((i) => [Number(i.number), silenceKinds(i, now, inReview)]));
  for (const r of sql.exec("SELECT issue, kind FROM task_flags WHERE repo = ? AND kind IN ('quiet','stuck') AND closed_at IS NULL", repo.toLowerCase()).toArray())
    if (!still.get(Number(r.issue))?.includes(r.kind as FlagKind)) sql.exec("DELETE FROM task_flags WHERE repo = ? AND issue = ? AND kind = ?", repo.toLowerCase(), Number(r.issue), String(r.kind));
}

/** harbor-edge is public, so anyone can comment. Only the team and its bots can write a record, a note or a builder's result. */
export function fromTeam(c: { author_association?: unknown; user?: { type?: unknown } | null } | null | undefined): boolean {
  return ["OWNER", "MEMBER", "COLLABORATOR"].includes(String(c?.author_association ?? "").toUpperCase()) || c?.user?.type === "Bot";
}

/** Raise the silence flags for a list of open building issues. Returns the flags that are new. */
export function raiseSilence(sql: AttemptSql, repo: string, issues: Array<Record<string, any>>, now: number, inReview: Set<number>, isPrivate: (n: number) => boolean): string[] {
  const out: string[] = [];
  for (const i of Array.isArray(issues) ? issues : []) {
    for (const kind of silenceKinds(i, now, inReview)) if (raiseFlag(sql, repo, i.number, kind, String(i.title ?? ""), isPrivate(i.number), now)) out.push(`${i.number}:${kind}`);
  }
  return out;
}

// A comment counts as a record when it says what was done. Harbor's and the dispatcher's own notes, the builder's
// "working" and "error" notes and anything too short to say anything do not.
const AUTOMATED = /^\s*(?:📌|🧭|📒|⏸|🔔)/;
const DONE_WORD = /\b(?:done|finished|implemented|added|fixed|built|changed|merged|shipped|created|wrote|written|updated|removed|opened)\b/i;
export function isRecordComment(c: { body?: unknown } | null | undefined): boolean {
  const body = String(c?.body ?? "").trim();
  if (body.length < 30 || AUTOMATED.test(body) || body.includes(RECORD_MARK)) return false;
  if (/^\*\*Claude (?:encountered an error|is working)/.test(body) || /^\/flag\b/i.test(body)) return false;
  return DONE_WORD.test(body);
}

/** A task has a record when its own pull request exists or one comment on it says what was done. */
export function hasRecord(issue: number, pullIssues: Set<number>, comments: Array<{ body?: unknown; author_association?: unknown; user?: { type?: unknown } | null }>): boolean {
  return pullIssues.has(issue) || (Array.isArray(comments) ? comments : []).some((c) => fromTeam(c) && isRecordComment(c));
}

/** Writing the record closes "no record" on that same task, and only that one. */
export function closeNoRecord(sql: AttemptSql, repo: string, issue: number, how: string, now = Date.now()): boolean {
  return closeFlag(sql, repo, issue, "no_record", how, "harbor", now);
}

/** A task that is finished is no longer quiet or stuck: those two close with the task. The note says so. */
export function closeSilence(sql: AttemptSql, repo: string, issue: number, now = Date.now()): void {
  for (const k of ["quiet", "stuck"] as FlagKind[]) closeFlag(sql, repo, issue, k, "task closed", "harbor", now);
}

/** `/flag close <kind> <short note>` in a comment on the task. */
export function parseCloseCommand(body: unknown): { kind: FlagKind; note: string } | null {
  const m = String(body ?? "").trim().match(/^\/flag\s+close\s+(no[_ -]?record|quiet|stuck|no[_ -]?briefing)\b[:\s-]*([^\n]*)/i);
  if (!m) return null;
  const note = scrub(m[2], 140);
  if (note.length < 3) return null; // a note is required
  return { kind: m[1]!.toLowerCase().replace(/[ -]/g, "_") as FlagKind, note };
}

/** Only a person who works on the repo may close a flag. */
export function mayCloseFlag(comment: { user?: { type?: unknown } | null; author_association?: unknown } | null | undefined): boolean {
  return comment?.user?.type !== "Bot" && ["OWNER", "MEMBER", "COLLABORATOR"].includes(String(comment?.author_association ?? ""));
}

/** Open flags grouped by task, oldest first. */
export function openFlags(sql: AttemptSql): FlagTask[] {
  const tasks = new Map<string, FlagTask>();
  for (const r of sql.exec("SELECT repo, issue, kind, title, private, raised_at FROM task_flags WHERE closed_at IS NULL ORDER BY raised_at ASC, rowid ASC").toArray()) {
    const k = `${r.repo}#${r.issue}`;
    const t = tasks.get(k) ?? { repo: String(r.repo), number: Number(r.issue), title: String(r.title ?? ""), private: !!r.private, kinds: [], since: Number(r.raised_at) };
    t.kinds.push(String(r.kind) as FlagKind);
    tasks.set(k, t);
  }
  return [...tasks.values()];
}

export const KIND_WORDS: Record<FlagKind, string> = {
  no_record: "finished with no record", quiet: "quiet 24h", stuck: "stuck 48h", no_briefing: "started without the briefing",
};

/** One line for `status`; empty when nothing is flagged. A private task shows its number only. */
export function flagsLine(tasks: FlagTask[]): string {
  if (!tasks.length) return "";
  const show = tasks.slice(0, 5).map((t) => `${t.repo.split("/")[1] ?? t.repo} #${t.number}${t.private ? "" : t.title ? " " + t.title : ""} (${t.kinds.map((k) => KIND_WORDS[k]).join(", ")})`);
  return `🚩 Task flags: ${tasks.length} open · ${show.join(" · ")}${tasks.length > 5 ? ` · and ${tasks.length - 5} more` : ""}`;
}
