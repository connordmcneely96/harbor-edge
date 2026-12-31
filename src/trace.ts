// T11 · One trace ID, end to end (runway 100).
//
// The card's tracker ID ("H-7K2Q9F", src/sprints.ts) is the only ID. This file adds a small ledger of what happened to
// that ID and when: card posted, model call, issue filed, PR opened / merged / closed, deploy. It stores the ID, a
// stage, a short reference (a repo#number, a route name, a URL) and a time. Never message text, never secrets.
// Pure SQL on the Durable Object's SQLite, so tests run it on node:sqlite.

import { describeRunModel } from "./run-model";

export interface TraceSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }

export const TRACE_STAGES = ["card", "model", "issue", "pr", "merged", "closed", "deploy"] as const;
export type TraceStage = (typeof TRACE_STAGES)[number];
export interface TraceEvent { tid: string; stage: TraceStage; ref: string; at: number; model?: string } // model: runway 177, see src/run-model.ts

const REF_MAX = 120;
const KEEP_MS = 90 * 86_400_000;

export function ensureTrace(sql: TraceSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS trace_events (tid TEXT NOT NULL, stage TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tid, stage, ref))`);
  try { sql.exec("ALTER TABLE trace_events ADD COLUMN model TEXT"); } catch { /* already there */ }
}

/** A ref is an identifier, not prose: whitespace and anything past REF_MAX is dropped. */
export function cleanRef(ref: string): string {
  return String(ref ?? "").replace(/\s+/g, "").slice(0, REF_MAX);
}

/** Add one event. Repeats of the same (ID, stage, ref) keep the first time. Best-effort: never throws into a build. */
export function recordTrace(sql: TraceSql, tid: string, stage: TraceStage, ref = "", now = Date.now(), model = ""): void {
  try {
    if (model) sql.exec("INSERT OR IGNORE INTO trace_events (tid, stage, ref, at, model) VALUES (?,?,?,?,?)", tid, stage, cleanRef(ref), now, model);
    else sql.exec("INSERT OR IGNORE INTO trace_events (tid, stage, ref, at) VALUES (?,?,?,?)", tid, stage, cleanRef(ref), now);
    sql.exec("DELETE FROM trace_events WHERE at < ?", now - KEEP_MS);
  } catch {
    /* tracing must never block work */
  }
}

export function readTrace(sql: TraceSql, tid: string): TraceEvent[] {
  let rows: Record<string, unknown>[];
  try { rows = sql.exec("SELECT tid, stage, ref, at, model FROM trace_events WHERE tid = ? ORDER BY at, rowid", tid).toArray(); }
  catch { rows = sql.exec("SELECT tid, stage, ref, at FROM trace_events WHERE tid = ? ORDER BY at, rowid", tid).toArray(); } // a table from before the column
  return rows.map((r) => ({ tid: String(r.tid), stage: String(r.stage) as TraceStage, ref: String(r.ref), at: Number(r.at), ...(typeof r.model === "string" && r.model ? { model: r.model } : {}) }));
}

/** "- pr · 2026-12-22 14:02Z · repo#12" lines, oldest first. No glyphs: the message already carries its one. */
export function renderTimeline(events: TraceEvent[]): string {
  if (!events.length) return "- Timeline: nothing recorded yet.";
  const when = (t: number) => { const d = new Date(t).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)}Z`; };
  return ["- Timeline:", ...events.map((e) => `  - ${e.stage} · ${when(e.at)}${e.ref ? ` · ${e.ref}` : ""}${e.stage === "model" ? ` · ${describeRunModel(e.model)}` : ""}`)].join("\n");
}

/**
 * A deploy of `repo` went live: every ID whose PR merged there before the run started, and has no deploy event since, gets
 * one. A PR merged while the run was going is not in it, so `startedAt` is the run's start, not its end. Returns the IDs.
 */
export function recordDeploy(sql: TraceSql, repo: string, runUrl: string, startedAt: number, now = Date.now()): string[] {
  try {
    const rows = sql.exec(
      `SELECT DISTINCT tid FROM trace_events m WHERE stage = 'merged' AND substr(ref, 1, ?) = ? AND at <= ?
         AND NOT EXISTS (SELECT 1 FROM trace_events d WHERE d.tid = m.tid AND d.stage = 'deploy' AND d.at >= m.at)`,
      repo.length + 1, `${repo}#`, startedAt,
    ).toArray();
    const ids = rows.map((r) => String(r.tid));
    for (const tid of ids) recordTrace(sql, tid, "deploy", runUrl, now);
    return ids;
  } catch {
    return []; // tracing must never block the deploy alert
  }
}
