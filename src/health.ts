/**
 * After a deploy (runway 40a / 638C): is the new version worse than the last one? Harbor counts its own app requests and asks
 * its server one question. If the answers are bad it sends one alert with the way back. Nothing reverts by itself.
 *
 * This file holds the pure decisions; the Worker counts, IntakeBrain (src/intake.ts) keeps the numbers and speaks.
 */

export interface HealthSql { exec(q: string, ...a: unknown[]): { toArray(): Record<string, unknown>[] } }
export interface Hit { status: number; ms: number }
const MIN = 60_000;
/** The first fifteen minutes on every tick, then once after an hour and once after a day. */
export const LOOKS = [{ id: "15m", from: 0, to: 17 * MIN, every: true }, { id: "1h", from: 60 * MIN, to: 90 * MIN, every: false }, { id: "1d", from: 1440 * MIN, to: 1500 * MIN, every: false }] as const;
export const KEEP_MS = 3 * 86_400_000, ROWS_MAX = 6000;

export function ensureHealth(sql: HealthSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS health (at INTEGER, version TEXT, status INTEGER, ms INTEGER)");
  sql.exec("CREATE INDEX IF NOT EXISTS health_at ON health(at)");
}
/** Which look is due now, or null. `done` holds the one-time looks already made for this version. */
export function lookDue(deployedAt: number, now: number, done: readonly string[]): (typeof LOOKS)[number]["id"] | null {
  const age = now - deployedAt;
  return LOOKS.find((l) => age >= l.from && age < l.to && (l.every || !done.includes(l.id)))?.id ?? null;
}
export function p95(hits: Hit[]): number | null {
  if (!hits.length) return null;
  const s = hits.map((h) => h.ms).sort((a, b) => a - b);
  return s[Math.ceil(s.length * 0.95) - 1]!;
}
const FEW = 20;
/**
 * What is wrong, in plain words, or null. Two people make few requests, so one unlucky answer never counts: errors need two and
 * more than 1.5%; slowness needs twenty requests, over half a second, and half as slow again as before.
 */
export function verdict(now: Hit[], before: Hit[], probes: { name: string; fails: number }[]): string | null {
  const bad = now.filter((h) => h.status >= 500), out: string[] = [];
  for (const p of probes) if (p.fails >= 2) out.push(`${p.name} didn't answer twice in a row`);
  const was = before.length >= FEW ? before.filter((h) => h.status >= 500).length / before.length : 0;
  const rate = now.length ? bad.length / now.length : 0;
  if (bad.length >= 2 && rate > 0.015 && rate > was * 1.5) out.push(`${bad.length} of ${now.length} requests failed`);
  const a = p95(now), b = p95(before);
  if (now.length >= FEW && a !== null && a > 500 && (before.length >= FEW ? a > b! * 1.5 : a > 2000)) out.push(`slow: ${(a / 1000).toFixed(1)} s for the slowest requests${before.length >= FEW ? `, ${(b! / 1000).toFixed(1)} s before` : ""}`);
  return out.length ? out.join("; ") : null;
}
export const ROLLBACK_PATH = "actions/workflows/rollback.yml";
