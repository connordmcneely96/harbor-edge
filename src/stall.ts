/**
 * T13 · Stall alerts and a rerun limit (runway 35).
 *
 * A build with no news raises one alert; a build that keeps failing is a needs-human card.
 * The dispatcher (scripts/dispatch.mjs) already labels an issue `needs-human` after two failed builds.
 * This file only READS that label; it keeps no second failure counter. Pure decisions only:
 * IntakeBrain (src/intake.ts) fetches the issues, sends the alerts and keeps the once-per-stall record.
 */

export const STALL_MS = 3 * 60 * 60 * 1000; // a `building` issue quiet this long is stalled
/** Grok and Gemini work on their own clock, and Grok does not check at night, so they get longer. */
export const STALL_SLOW_MS = 12 * 60 * 60 * 1000;
/** How often the sweep may run: it rides on webhooks, which can come many times a minute. */
export const SWEEP_EVERY_MS = 20 * 60 * 1000;

export interface StallIssue { number: number; title: string; url: string; updatedAt: string }

const labelNames = (labels: unknown): string[] =>
  (Array.isArray(labels) ? labels : []).map((l) => String((typeof l === "string" ? l : (l as { name?: unknown })?.name) ?? "").toLowerCase());

const toIssue = (i: Record<string, any>): StallIssue => ({
  number: i.number, title: String(i.title ?? ""), url: String(i.html_url ?? ""), updatedAt: String(i.updated_at ?? ""),
});

/** Issue numbers that already have an open pull request. Those wait for a person's merge, so they are not stalled. */
export function issuesWithPull(pulls: Array<Record<string, any>>): Set<number> {
  const out = new Set<number>();
  for (const p of Array.isArray(pulls) ? pulls : []) {
    for (const m of String(p?.body ?? "").matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)) out.add(Number(m[1]));
    const branch = String(p?.head?.ref ?? "").match(/issue-(\d+)/);
    if (branch) out.add(Number(branch[1]));
  }
  return out;
}

/** Open issues (not PRs) labelled `building`, not `needs-human` and with no open pull request, quiet for too long. */
export function stalledBuilds(issues: Array<Record<string, any>>, now: number, inReview: Set<number> = new Set()): StallIssue[] {
  return (Array.isArray(issues) ? issues : []).filter((i) => {
    if (!i || typeof i.number !== "number" || i.pull_request || (i.state && i.state !== "open") || inReview.has(i.number)) return false;
    const names = labelNames(i.labels);
    if (!names.includes("building") || names.includes("needs-human")) return false; // needs-human is its own card
    const at = Date.parse(String(i.updated_at ?? ""));
    return Number.isFinite(at) && now - at >= (names.includes("engine:grok") || names.includes("engine:gemini") ? STALL_SLOW_MS : STALL_MS);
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

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function stallAlert(i: StallIssue, now: number) {
  const hours = Math.max(1, Math.floor((now - Date.parse(i.updatedAt)) / 3_600_000));
  return { level: "high" as const, title: `Build quiet for ${hours}h: #${i.number}`, body: `${oneLine(i.title)} is building but has had no news. Open the issue.`, url: i.url };
}

export function needsHumanAlert(i: StallIssue) {
  return { level: "high" as const, title: `Needs a person: #${i.number}`, body: `${oneLine(i.title)} left the queue. The reason is on the issue. Remove needs-human and add ready to try again.`, url: i.url };
}

// ---- runway 144, part 2: a hung build (decisions only; the tracker in src/dispatch-id.ts makes the calls) ----

/** Silence this long is "slow" (no alert). Hung needs the same silence as the stall alert, so one build rings once. */
export const SLOW_MS = 60 * 60 * 1000;

/** The silence limits for one engine: the same ones the stall alert uses. */
export function hungRules(engine: string): { slowMs: number; hungMs: number } {
  return { slowMs: SLOW_MS, hungMs: /^(grok|gemini)$/i.test(engine) ? STALL_SLOW_MS : STALL_MS };
}

const OPEN_RUN = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);

/**
 * Is a builder run open for this issue? `runs` are the queued and in-progress runs of the repo, or null when GitHub
 * could not be read ("unreadable", never "none"). A run waiting in line is open. A run that names another issue is
 * ignored; a run that names none might be this one, so it counts as open (a missed hung build is better than a false one).
 */
export function lookFor(runs: unknown, issue: number): "open" | "none" | "unreadable" {
  if (!Array.isArray(runs)) return "unreadable";
  for (const r of runs as Array<Record<string, any>>) {
    if (!r || typeof r !== "object" || !OPEN_RUN.has(String(r.status))) continue;
    if (!/claude/i.test(`${r.name ?? ""} ${r.path ?? ""}`)) continue;
    const other = String(r.head_branch ?? "").match(/issue-(\d+)/);
    if (other && Number(other[1]) !== issue) continue;
    return "open";
  }
  return "none";
}

/** The one alert for a hung build: the link, what was last heard, and whether another start is allowed. Private builds show no title. */
export function hungAlert(i: { number: number; title: string; url: string; heard: string | null; hours: number; retry: boolean; private?: boolean }) {
  const heard = !i.heard ? "Nothing was heard from it." : i.private ? "It did answer earlier." : `Last heard: "${oneLine(i.heard).slice(0, 120)}".`;
  const what = i.private ? "A private build" : oneLine(i.title);
  return {
    level: "high" as const,
    title: `Build hung for ${Math.max(1, i.hours)}h: #${i.number}`,
    body: `${what} has no open run and no news. ${heard} ${i.retry ? "One more start is allowed: comment @claude on the issue." : "No further start is allowed."}`,
    ...(i.private ? {} : { url: i.url }),
  };
}
