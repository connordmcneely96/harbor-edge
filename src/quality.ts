import { costView, type CostView } from "./cost-per-pass";

/**
 * Quality beside health (runway 102, and the numbers of 37): not "is Harbor up" but "is the work any good". Plain counts from
 * GitHub's pull requests and Harbor's own log of tries. Nothing is estimated: a number nobody recorded is said to be missing.
 */

export interface PullRow { title?: string; created_at?: string; merged_at?: string | null; closed_at?: string | null; draft?: boolean }
export interface Quality {
  days: number; settled: number; merged: number; unused: number; undone: number;
  /** Half of the merged ones took no longer than this, from opened to merged. */
  hours: number | null;
  tasks: number; reworked: number;
}
const DAY = 86_400_000, at = (s: string | null | undefined) => Date.parse(s ?? "") || 0;
export const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
/** "Revert "…"" is GitHub's own title for undoing a merge. */
const REVERT = /^revert\b/i;

/** The pull requests settled in the `days` before `end`, and the tasks that needed more than one try. */
export function qualityOf(pulls: PullRow[], tries: { repo: string; issue: number; at: number; outcome: string }[], end: number, days = 28): Quality {
  const from = end - days * DAY, within = (t: number) => t > from && t <= end;
  const merged = pulls.filter((p) => within(at(p.merged_at))), unused = pulls.filter((p) => !p.merged_at && within(at(p.closed_at)));
  const tasks = new Map<string, number>();
  for (const t of tries) if (within(t.at)) { const k = `${t.repo.toLowerCase()}#${t.issue}`; tasks.set(k, (tasks.get(k) ?? 0) + (t.outcome === "worked" ? 0 : 1)); }
  const took = merged.filter((p) => !REVERT.test(p.title ?? "")).map((p) => (at(p.merged_at) - at(p.created_at)) / 3_600_000).filter((h) => h >= 0 && Number.isFinite(h));
  const h = median(took);
  return { days, settled: merged.length + unused.length, merged: merged.length, unused: unused.length, undone: merged.filter((p) => REVERT.test(p.title ?? "")).length, hours: h === null ? null : Math.round(h * 10) / 10, tasks: tasks.size, reworked: [...tasks.values()].filter((n) => n > 0).length };
}
export const share = (n: number, of: number): string => (of ? `${Math.round((100 * n) / of)}%` : "–");
export const span = (h: number | null): string => (h === null ? "–" : h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h * 10) / 10} h` : `${Math.round(h / 24)} days`);

/** Sunday's message for the team. `before` is the same length of time just before, so a change is visible. */
export function weekMessage(now: Quality | null, before: Quality | null, spend: { usd: number; calls: number }): string {
  if (!now) return "⚓ **The week in numbers:** GitHub could not be read, so there are none this week.";
  const was = (text: string, x: string) => (before && before.settled ? `${text} (the week before: ${x})` : text);
  return [
    "⚓ **The week in numbers**",
    `- Merged: ${was(String(now.merged), String(before?.merged ?? 0))}. Closed unused: ${now.unused}. Undone after the merge: ${now.undone}.`,
    `- Used of what was finished: ${was(share(now.merged, now.settled), share(before?.merged ?? 0, before?.settled ?? 0))}.`,
    `- From opened to merged, half took no longer than ${was(span(now.hours), span(before?.hours ?? null))}.`,
    now.tasks ? `- Needed more than one try: ${now.reworked} of ${now.tasks} tasks.` : "- Tries per task: none on record this week.",
    `- Model spend Harbor can see: $${spend.usd.toFixed(2)} for ${spend.calls} calls. Builds run on subscriptions, so a price per merged change isn't known.`,
  ].join("\n");
}

/** Engines that build on a subscription (AGENTS.md: builds run on subscriptions): no price, so "on the plan", never $0. */
const PLAN_ENGINES = new Set(["claude", "grok", "gemini", "antigravity"]);
/**
 * Cost per passed build from the attempts Harbor already logs (nothing new is measured). The log holds no dollars,
 * so a plan engine is "on the plan" and any other engine's cost is "not recorded". Same window as qualityOf.
 */
export function costsOf(tries: { repo: string; issue: number; agent?: string; at: number; outcome: string }[], end: number, days = 28): CostView[] {
  const from = end - days * DAY;
  const runs = tries.filter((t) => t.at > from && t.at <= end).map((t) => ({ agent: t.agent, build: `${String(t.repo).toLowerCase()}#${t.issue}`, outcome: t.outcome, plan: PLAN_ENGINES.has(String(t.agent ?? "").toLowerCase()) }));
  return costView(runs);
}
