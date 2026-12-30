// What each agent used this week (runway 76, part 1). Pure code, read-only SQL, no model.
//
// Per agent, for the last 7 days and the 7 before: runs started, runs that ended in a merged pull request ("worked"),
// runs that ended with nothing ("failed" or "blocked"). The engine is the one in `attempts` (already corrected from the
// issue's label), never a branch name. A run whose engine nobody recorded is counted as "unknown", never given to anyone.
// A run seen in both `attempts` and `hub` counts once. Only counts leave this file: no title, no repo, no reason, so
// private work is counted and never named. There is no dollar figure: work on a subscription has none on record.

export interface UsageSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}
export interface UsageRow { agent: string; runs: number; merged: number; nothing: number; before: number }

export const WEEK_MS = 7 * 86_400_000;
export const UNKNOWN = "unknown";

const rowsOf = (sql: UsageSql, q: string, ...b: unknown[]): Record<string, unknown>[] => { try { return sql.exec(q, ...b).toArray(); } catch { return []; } };
const name = (s: unknown): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "").slice(0, 24) || UNKNOWN;

export function usageWeek(sql: UsageSql, now = Date.now()): UsageRow[] {
  if (!Number.isFinite(now)) return [];
  const from = now - 2 * WEEK_MS, edge = now - WEEK_MS;
  const by = new Map<string, UsageRow>();
  const get = (a: string) => { let r = by.get(a); if (!r) by.set(a, (r = { agent: a, runs: 0, merged: 0, nothing: 0, before: 0 })); return r; };
  // The last 7 days are [now-7d, now]; the 7 before are [now-14d, now-7d). A time in the future is not a run yet.
  const side = (at: number): "now" | "before" | null => (!Number.isFinite(at) || at > now || at < from ? null : at >= edge ? "now" : "before");

  const covered = new Set<string>(); // repo#issue#side already counted from attempts
  for (const r of rowsOf(sql, "SELECT repo, issue, agent, at, outcome FROM attempts WHERE at >= ? AND at <= ?", from, now)) {
    const s = side(Number(r.at)); if (!s) continue;
    covered.add(`${String(r.repo).toLowerCase()}#${Number(r.issue)}#${s}`);
    const a = get(name(r.agent));
    if (s === "before") { a.before++; continue; }
    a.runs++;
    if (r.outcome === "worked") a.merged++; else if (r.outcome === "failed" || r.outcome === "blocked") a.nothing++;
  }
  // A finished hub job is already in `attempts`, under the task its pull request closes first (a patch carried for #286 closes
  // #286 and its own #290). Only a job still running is news here; counting both would show one build twice.
  const seen = new Set<string>();
  for (const r of rowsOf(sql, "SELECT repo, issue, reported_at AS at FROM hub WHERE reported_at >= ? AND reported_at <= ? AND (state IS NULL OR state NOT IN ('merged','closed'))", from, now)) {
    const s = side(Number(r.at)); if (!s) continue;
    const k = `${String(r.repo ?? "").toLowerCase()}#${Number(r.issue)}#${s}`;
    if (covered.has(k) || seen.has(k)) continue;
    seen.add(k);
    const a = get(UNKNOWN); // the hub holds no engine, so nobody is credited
    if (s === "before") a.before++; else a.runs++;
  }
  return [...by.values()].filter((r) => r.runs || r.before).sort((x, y) => (x.agent === UNKNOWN ? 1 : 0) - (y.agent === UNKNOWN ? 1 : 0) || y.runs - x.runs || y.before - x.before || x.agent.localeCompare(y.agent));
}
