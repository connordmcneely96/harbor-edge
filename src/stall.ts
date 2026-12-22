/**
 * T13 · Stall alerts and a rerun limit (runway 35).
 *
 * A build with no news raises one alert; a build that keeps failing is a needs-human card.
 * The dispatcher (scripts/dispatch.mjs) already labels an issue `needs-human` after two failed builds.
 * This file only READS that label; it keeps no second failure counter. Pure decisions only:
 * IntakeBrain (src/intake.ts) fetches the issues, sends the alerts and keeps the once-per-stall record.
 */

export const STALL_MS = 3 * 60 * 60 * 1000; // a `building` issue quiet this long is stalled

export interface StallIssue { number: number; title: string; url: string; updatedAt: string }

const labelNames = (labels: unknown): string[] =>
  (Array.isArray(labels) ? labels : []).map((l) => String((typeof l === "string" ? l : (l as { name?: unknown })?.name) ?? "").toLowerCase());

const toIssue = (i: Record<string, any>): StallIssue => ({
  number: i.number, title: String(i.title ?? ""), url: String(i.html_url ?? ""), updatedAt: String(i.updated_at ?? ""),
});

/** Open issues (not PRs) labelled `building`, not `needs-human`, with no news for `quietMs`. */
export function stalledBuilds(issues: Array<Record<string, any>>, now: number, quietMs = STALL_MS): StallIssue[] {
  return (Array.isArray(issues) ? issues : []).filter((i) => {
    if (!i || typeof i.number !== "number" || i.pull_request || (i.state && i.state !== "open")) return false;
    const names = labelNames(i.labels);
    if (!names.includes("building") || names.includes("needs-human")) return false; // needs-human is its own card
    const at = Date.parse(String(i.updated_at ?? ""));
    return Number.isFinite(at) && now - at >= quietMs;
  }).map(toIssue);
}

/** The issue behind an `issues` `labeled` webhook that just added `needs-human`, or null. */
export function needsHumanCard(payload: Record<string, any>): StallIssue | null {
  if (payload?.action !== "labeled" || String(payload.label?.name ?? "").toLowerCase() !== "needs-human") return null;
  const i = payload.issue as Record<string, any> | undefined;
  if (!i || typeof i.number !== "number" || i.pull_request || i.state === "closed") return null;
  return toIssue(i);
}

/** One alert per stall: the key holds the issue's last-update time, so fresh news starts a new stall. */
export const stallKey = (repo: string, i: StallIssue) => `stall:${repo.toLowerCase()}#${i.number}@${i.updatedAt}`;
/** One card per issue: needs-human is read from the label, not counted. */
export const needsHumanKey = (repo: string, n: number) => `needs-human:${repo.toLowerCase()}#${n}`;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function stallAlert(i: StallIssue, now: number) {
  const hours = Math.max(1, Math.floor((now - Date.parse(i.updatedAt)) / 3_600_000));
  return { level: "high" as const, title: `Build quiet for ${hours}h: #${i.number}`, body: `${oneLine(i.title)} is building but has had no news. Open the issue.`, url: i.url };
}

export function needsHumanAlert(i: StallIssue) {
  return { level: "high" as const, title: `Needs a person: #${i.number}`, body: `${oneLine(i.title)} failed twice and left the queue. Remove needs-human and add ready to try again.`, url: i.url };
}
