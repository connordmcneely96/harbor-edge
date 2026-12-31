// What a cheaper model would have cost, watching only (runway 182, part 2).
// Beside each real model call, note which model src/budget-route.ts would have picked. Nothing here changes the call.
// Saved: kind of job, model used, model it would have picked, the reason. Never the request text.
// Prices come only from PRICES in src/models.ts. No price on record = "not on record", never free, never guessed.
// Nothing here throws: a failure is `false` and the job goes on.

import { classify, route, type Answer, type Budget, type ClassifyRules, type Kind, type ModelEntry, type Risk } from "./budget-route";
import { PRICES } from "./models";

type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } };

export const MIN_JOBS = 20;
export const WINDOW_DAYS = 14;
export const KEEP_DAYS = 60;
const DAY_MS = 86_400_000;
/** Pinned rules for the watch. Changing one changes what "would have moved" means, so say so in the PR. */
export const WATCH_RULES: ClassifyRules = { easyMaxChars: 1200, easyMaxSteps: 1, hardMinChars: 20_000, hardMinSteps: 5 };
/** The date Cloudflare's list prices were read (see PRICES in src/models.ts). */
const PRICE_DATE = "2026-10-01";
/** Models that may serve the hard kind. The rest serve easy and normal. Pinned; nothing else is judged by price. */
const HARD_OK = new Set(["@cf/openai/gpt-oss-120b", "@cf/zai-org/glm-5.3-flash", "@cf/qwen/qwen3-30b-a3b-fp8"]);
/** A job named like this is a check, gate or review: it keeps the model it has, even on paper. */
const CHECKING = /check|gate|review|verify|audit/i;

/** Known models from the price record. Price = the mean of the input and output price, per million tokens (only for comparing). */
export function catalogue(): ModelEntry[] {
  return Object.entries(PRICES).map(([id, [pin, pout]]) => ({
    id, mayTrain: false, kinds: (HARD_OK.has(id) ? ["easy", "normal", "hard"] : ["easy", "normal"]) as Kind[], price: { perMillion: (pin + pout) / 2, date: PRICE_DATE },
  }));
}
const priceOfId = (id: string): number | null => { const p = Object.hasOwn(PRICES, id) ? PRICES[id] : undefined; return p ? (p[0] + p[1]) / 2 : null; };

const tidy = (s: unknown, max = 120): string => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max);

export interface WatchInput {
  now: number;
  /** ISO week label, e.g. 2026-W53. */
  week: string;
  task: string;
  agent: string;
  /** The request. Read for its length only; never saved. */
  text: string;
  used: string;
  data: "private" | "public";
  /** Saved in a private Space or a direct message: kept out of anything shared. */
  priv: boolean;
  /** What the real call cost, when it is known. */
  usd?: number | null;
  /** This week's spend and cap for the agent, in USD. Missing = not on record. */
  spentUsd?: number | null;
  capUsd?: number | null;
  highRisk?: boolean;
}
export interface WatchRow { kind: string | null; used: string; would: string | null; answer: Answer; why: string; moved: boolean; savedUsd: number | null; priceKnown: boolean }

export function ensureWatch(sql: Sql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS model_watch (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, week TEXT NOT NULL, task TEXT, agent TEXT, kind TEXT, used TEXT, would TEXT, answer TEXT, why TEXT, moved INTEGER NOT NULL, saved_usd REAL, shared INTEGER NOT NULL)");
}

const weekStartOf = (now: number): number => { const d = new Date(now), day = d.getUTCDay() || 7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (day - 1)); };

/** Decide what the watch would note for one job. Pure. */
export function judge(i: WatchInput): WatchRow {
  const used = tidy(i.used);
  const keep = (answer: Answer, why: string, kind: string | null = null): WatchRow => ({ kind, used, would: null, answer, why, moved: false, savedUsd: null, priceKnown: priceOfId(i.used) !== null });
  const risk: Risk = i.highRisk ? "high" : "normal";
  const c = classify({ text: i.text, steps: 1, risk }, WATCH_RULES);
  if (c.status !== "ok" || c.kind === null) return keep(c.status, c.rule, c.kind);
  if (CHECKING.test(i.task)) return { ...keep("ok", "a check, gate or review keeps its model", c.kind), would: used };
  const usedPrice = priceOfId(i.used);
  const spent = typeof i.spentUsd === "number" && Number.isFinite(i.spentUsd) && i.spentUsd >= 0 ? Math.round(i.spentUsd * 100 * 1e6) / 1e6 : undefined;
  const limit = typeof i.capUsd === "number" && Number.isFinite(i.capUsd) && i.capUsd >= 0 ? i.capUsd * 100 : NaN;
  const budget: Budget = { agent: i.agent, weekStart: weekStartOf(i.now), limitCents: limit, spentCents: spent, version: 0, granted: [], raisers: [] };
  // Nothing is charged: this only asks. estimateCents 0 is "nothing is spent by asking", not a price.
  const d = route(c.kind, i.agent, budget, catalogue(), { data: i.data, risk, estimateCents: 0, requestId: `${i.task}:${i.now}`, now: i.now });
  if (d.status !== "ok" || d.model === null) return keep(d.answer, `no pick: ${d.why}`, c.kind); // a stop (budget, rate limit, no price) is not "too expensive" and not a saving
  if (risk === "high") return { ...keep("ok", "high risk keeps the stronger model", c.kind), would: used };
  const wouldPrice = priceOfId(d.model);
  const moved = d.model !== i.used;
  let saved: number | null = null;
  if (moved && usedPrice !== null && usedPrice > 0 && wouldPrice !== null && typeof i.usd === "number" && Number.isFinite(i.usd) && i.usd >= 0) saved = i.usd - (i.usd * wouldPrice) / usedPrice;
  return { kind: c.kind, used, would: tidy(d.model), answer: "ok", why: tidy(d.why), moved, savedUsd: saved, priceKnown: usedPrice !== null && wouldPrice !== null };
}

/** Note one job. Returns false (and throws nothing) when it could not be noted. */
export function noteWatch(sql: Sql, i: WatchInput): boolean {
  try {
    const r = judge(i);
    ensureWatch(sql);
    sql.exec("INSERT INTO model_watch (at, week, task, agent, kind, used, would, answer, why, moved, saved_usd, shared) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      i.now, tidy(i.week, 16), tidy(i.task, 40), tidy(i.agent, 40), r.kind, r.used, r.would, r.answer, r.why, r.moved ? 1 : 0, r.savedUsd, i.priv ? 0 : 1);
    sql.exec("DELETE FROM model_watch WHERE at < ?", i.now - KEEP_DAYS * DAY_MS); // the Sunday line reads two weeks; the rest only grows
    return true;
  } catch { return false; }
}

/** The Sunday line. "" when the record cannot be read (never a 0). Private jobs are not in it. */
export function cheaperWatchLine(sql: Sql, now: number): string {
  try {
    ensureWatch(sql);
    const since = now - WINDOW_DAYS * DAY_MS;
    const r = sql.exec("SELECT COUNT(*) AS jobs, COALESCE(SUM(moved), 0) AS moved, COUNT(saved_usd) AS known, SUM(saved_usd) AS saved, COALESCE(SUM(CASE WHEN moved = 1 AND saved_usd IS NULL THEN 1 ELSE 0 END), 0) AS unpriced FROM model_watch WHERE shared = 1 AND at >= ? AND at <= ?", since, now).toArray()[0];
    if (!r) return "";
    const jobs = Number(r.jobs), moved = Number(r.moved), unpriced = Number(r.unpriced);
    if (!Number.isFinite(jobs) || !Number.isFinite(moved)) return "";
    const head = "Cheaper-model watch (watching only, nothing changed)";
    if (jobs < MIN_JOBS) return `${head}: ${jobs} job${jobs === 1 ? "" : "s"} so far, too early to say.`;
    const diff = Number(r.known) > 0 && r.saved !== null ? `known difference ${Number(r.saved) < 0 ? "-" : ""}$${Math.abs(Number(r.saved)).toFixed(4)}${unpriced ? `, ${unpriced} move${unpriced === 1 ? "" : "s"} with no price on record` : ""}` : "difference not on record";
    return `${head}: ${jobs} jobs, ${moved} would have moved, ${diff}.`;
  } catch { return ""; }
}
