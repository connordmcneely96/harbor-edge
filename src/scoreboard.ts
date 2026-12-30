// Scoreboard (runway 57, part 2, #286): what each engine merged, reworked and dropped, from what Harbor already stores.
//
// Rows come from the attempt log (src/attempts.ts), the miss log (src/misses.ts) and the pulls table. The counting is
// src/router.ts's (addResult, scoreboard): one task, one result. merged = merged as returned; reworked = merged after a
// fix; dropped = never merged, a failed build that never merged included. The last 28 days only, by the task's final
// outcome. A task whose engine is not on record is "not recorded", never guessed. Numbers and engine names only: no
// titles and no words from any card. It changes no routing and proposes none. No network, no model, no new table.

import { RESULTS, addResult, scoreboard, type Result, type ScoreRow } from "./router";
import { SEATED_ENGINES, type EngineId } from "./sprint-autopilot";
import { trackerId } from "./sprints";
import type { AttemptSql } from "./attempts";

export const WINDOW_DAYS = 28;
export const WINDOW_MS = WINDOW_DAYS * 86_400_000;
export const FEW = 5;
export const NOT_RECORDED = "not recorded";
export const EMPTY_LINE = `📊 Scoreboard: no finished tasks in the last ${WINDOW_DAYS} days.`;
/** Placeholder kind: the stored records do not say a task's kind, so every row carries one kind and the table is per engine. */
const KIND = "code" as const;
const SKEW_MS = 60_000;
const SEATED = new Set<string>(SEATED_ENGINES.map((s) => s.id));

type What = "merged" | "closed" | "failed" | "blocked" | "reworked" | "dropped";
interface Event { at: number; engine: string | null; what: What }
interface Task { events: Event[]; mergedPull: number | null; openPull: boolean; closedPull: number | null }
export interface EngineScore { engine: string; merged: number; reworked: number; dropped: number; total: number }

const read = (sql: AttemptSql, q: string): Array<Record<string, unknown>> => { try { return sql.exec(q).toArray(); } catch { return []; } };
const lc = (s: unknown) => String(s ?? "").toLowerCase();
const ms = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/** An engine name as stored, tidied to a short token; null when the record does not name one. */
export function engineOf(s: unknown): string | null {
  const t = lc(s).replace(/[^a-z0-9_-]+/g, "").slice(0, 24);
  return !t || t === "unknown" || t === "spec" ? null : t;
}

/** Every finished task in the window, one entry each: its engine (null = not recorded) and its one result. */
export function finishedTasks(sql: AttemptSql, now = Date.now()): Array<{ taskId: string; engine: string | null; result: Result; at: number }> {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    if (!parent.has(k)) parent.set(k, k);
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = k;
    while (parent.get(c) !== r) { const n = parent.get(c)!; parent.set(c, r); c = n; }
    return r;
  };
  const join = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };

  const pulls = read(sql, "SELECT repo, pr, item_id, state, updated_at FROM pulls");
  const attempts = read(sql, "SELECT key, repo, issue, agent, at, outcome FROM attempts");
  const misses = read(sql, "SELECT key, at, repo, ref, kind, agent, item_id FROM misses");
  const items = read(sql, "SELECT id, issue, issue_repo FROM items WHERE issue IS NOT NULL");

  const issueOfItem = new Map<string, string>();
  const itemOfTracker = new Map<string, string>();
  for (const i of items) {
    const id = String(i.id), issue = Number(i.issue);
    if (!id || !Number.isInteger(issue) || issue <= 0) continue;
    issueOfItem.set(id, `${lc(i.issue_repo)}#${issue}`);
    itemOfTracker.set(trackerId(id), id);
  }
  const itemKey = (id: string) => issueOfItem.get(id) ?? `item:${id}`;
  const prKey = (repo: unknown, pr: unknown) => `pr:${lc(repo)}#${Number(pr)}`;
  const issueKey = (repo: unknown, issue: unknown) => `${lc(repo)}#${Number(issue)}`;

  for (const p of pulls) if (p.item_id) join(prKey(p.repo, p.pr), itemKey(String(p.item_id)));
  for (const a of attempts) {
    const m = lc(a.key).match(/^pr:(.+)#(\d+)$/);
    if (m) join(issueKey(a.repo, a.issue), `pr:${m[1]}#${Number(m[2])}`);
    else find(issueKey(a.repo, a.issue));
  }
  const missTask = (m: Record<string, unknown>): string | null => {
    const key = lc(m.key);
    let d = key.match(/^dropped:(.+)#(\d+)$/);
    if (d) return `pr:${d[1]}#${Number(d[2])}`;
    d = key.match(/^failed:(.+)#(\d+):/);
    if (d) return `${d[1]}#${Number(d[2])}`;
    if (m.item_id) return itemKey(String(m.item_id));
    const c = String(m.ref ?? "").toUpperCase().match(/H-[0-9A-HJKMNP-TV-Z]{6}/);
    const id = c ? itemOfTracker.get(c[0]!) : undefined;
    if (id) return itemKey(id);
    d = String(m.ref ?? "").match(/^#(\d+)$/);
    return d ? issueKey(m.repo, d[1]) : null;
  };
  for (const m of misses) { const k = missTask(m); if (k) find(k); }

  const tasks = new Map<string, Task>();
  const task = (k: string): Task => {
    const r = find(k);
    let t = tasks.get(r);
    if (!t) { t = { events: [], mergedPull: null, openPull: false, closedPull: null }; tasks.set(r, t); }
    return t;
  };
  for (const p of pulls) {
    const t = task(prKey(p.repo, p.pr));
    if (p.state === "merged") t.mergedPull = Math.max(t.mergedPull ?? 0, ms(p.updated_at));
    else if (p.state === "closed") t.closedPull = Math.max(t.closedPull ?? 0, ms(p.updated_at));
    else t.openPull = true;
  }
  for (const a of attempts) {
    const at = ms(a.at);
    if (!at) continue;
    const what: What = a.outcome === "worked" ? "merged" : a.outcome === "failed" ? (lc(a.key).startsWith("pr:") ? "closed" : "failed") : "blocked";
    task(issueKey(a.repo, a.issue)).events.push({ at, engine: engineOf(a.agent), what });
  }
  for (const m of misses) {
    const k = missTask(m), kind = String(m.kind), at = ms(m.at);
    if (!k || !at || (kind !== "reworked" && kind !== "dropped" && kind !== "failed")) continue;
    task(k).events.push({ at, engine: engineOf(m.agent), what: kind });
  }

  const out: Array<{ taskId: string; engine: string | null; result: Result; at: number }> = [];
  const from = now - WINDOW_MS, to = now + SKEW_MS;
  for (const [root, t] of tasks) {
    const ev = t.events.sort((a, b) => a.at - b.at);
    const mergedEv = ev.filter((e) => e.what === "merged");
    const merged = mergedEv.length > 0 || t.mergedPull !== null;
    const fixed = ev.some((e) => e.what === "reworked");
    const ends = ev.filter((e) => e.what === "closed" || e.what === "failed" || e.what === "dropped");
    const settled = ends.length > 0 || t.closedPull !== null;
    let result: Result, at: number, engine: string | null;
    if (merged) {
      result = fixed ? "reworked" : "merged";
      const last = mergedEv[mergedEv.length - 1];
      at = last ? last.at : t.mergedPull ?? 0;
      engine = last?.engine ?? [...ev].reverse().find((e) => e.engine && e.what !== "reworked")?.engine ?? null;
    } else if (settled) {
      result = "dropped";
      const last = ends[ends.length - 1];
      at = Math.max(last?.at ?? 0, t.closedPull ?? 0);
      engine = [...ends].reverse().find((e) => e.engine)?.engine ?? [...ev].reverse().find((e) => e.engine && e.what !== "reworked")?.engine ?? null;
    } else continue; // still open, or only blocked: no final outcome yet
    if (!at || at < from || at > to) continue;
    out.push({ taskId: root, engine, result, at });
  }
  return out;
}

/** Per engine, counted by src/router.ts for the seated engines; "not recorded" and other named engines beside them. */
export function engineScores(sql: AttemptSql, now = Date.now()): EngineScore[] {
  let rows: ScoreRow[] = [];
  const other = new Map<string, Result[]>();
  for (const t of finishedTasks(sql, now)) {
    if (t.engine && SEATED.has(t.engine)) {
      rows = addResult(rows, { taskId: t.taskId, engine: t.engine as EngineId, kind: KIND, result: t.result, at: new Date(t.at).toISOString() });
    } else {
      const name = t.engine ?? NOT_RECORDED;
      other.set(name, [...(other.get(name) ?? []), t.result]);
    }
  }
  const byEngine = new Map<string, EngineScore>();
  for (const s of scoreboard(rows)) {
    const e = byEngine.get(s.engine) ?? { engine: s.engine, merged: 0, reworked: 0, dropped: 0, total: 0 };
    e.merged += s.merged; e.reworked += s.reworked; e.dropped += s.dropped; e.total += s.total;
    byEngine.set(s.engine, e);
  }
  for (const [engine, list] of other) {
    const n = (r: Result) => list.filter((x) => x === r).length;
    byEngine.set(engine, { engine, merged: n(RESULTS[0]), reworked: n(RESULTS[1]), dropped: n(RESULTS[2]), total: list.length });
  }
  return [...byEngine.values()].sort((a, b) => b.total - a.total || (a.engine === NOT_RECORDED ? 1 : b.engine === NOT_RECORDED ? -1 : a.engine.localeCompare(b.engine)));
}

/** `@LLD Agent scoreboard`: one short table that fits a phone, most work first. */
export function scoreboardText(sql: AttemptSql, now = Date.now()): string {
  const list = engineScores(sql, now);
  if (!list.length) return EMPTY_LINE;
  const lines = list.map((e) => {
    const head = `${e.engine} · ${e.total} task${e.total === 1 ? "" : "s"}`;
    if (e.total < FEW) return `${head} · too few to judge`;
    return [head, `  merged ${e.merged}/${e.total} · reworked ${e.reworked}/${e.total}`, `  dropped ${e.dropped}/${e.total}`].join("\n");
  });
  return [`📊 Scoreboard, last ${WINDOW_DAYS} days (records only)`, ...lines].join("\n");
}
