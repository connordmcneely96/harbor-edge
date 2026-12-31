/**
 * Sprint list (runway 293 / 649K): every sprint in the plans, opened and approved from Harbor.
 *
 * The list itself is a file in the private default repo (plans/sprint-list.json), never in this public one:
 * it holds the master plan. Harbor reads it with its own GitHub token and gives it to signed-in people only.
 * An approval is a person's "build this one". It is a record, not a build: nothing starts, merges or deploys here.
 */

export const SPRINT_LIST_PATH = "plans/sprint-list.json";
/** How long a read of the file and of the build issues is reused. */
export const SPRINT_LIST_TTL = 5 * 60_000;

export interface SprintEntry { id: string; title: string; group: string; section: string; status: string; [k: string]: unknown }
export interface SprintList { asOf: string; seenAt?: string; groups: [string, string][]; sprints: SprintEntry[] }
export interface SprintBuild { number: number; url: string; state: "ready" | "building" | "waiting" | "merged" | "closed"; at: string }
export interface SprintApproval { by: string; at: string; title: string }

/** The file, checked. Throws when it isn't a sprint list, so the screen says "can't read" and never shows half of one. */
export function parseSprintList(text: string): SprintList {
  const d = JSON.parse(text) as SprintList;
  const str = (v: unknown) => typeof v === "string" && v.length > 0;
  if (!d || !Array.isArray(d.sprints) || !d.sprints.length || !Array.isArray(d.groups)) throw new Error("not a sprint list");
  const seen = new Set<string>();
  for (const s of d.sprints) {
    if (!s || !str(s.id) || !str(s.title) || !str(s.group) || !str(s.section) || !str(s.status)) throw new Error("a sprint is missing a field");
    if (seen.has(s.id)) throw new Error(`two sprints share the ID ${s.id}`);
    seen.add(s.id);
  }
  return { asOf: String(d.asOf ?? ""), ...(typeof d.seenAt === "string" && Number.isFinite(Date.parse(d.seenAt)) ? { seenAt: d.seenAt } : {}), groups: d.groups, sprints: d.sprints };
}

type Issue = { number?: number; title?: string; html_url?: string; state?: string; state_reason?: string | null; created_at?: string; labels?: ({ name?: string } | string)[]; pull_request?: unknown };

/**
 * The sprints a title names, and which part of each: "(runway 268, part 1)", "(runway 39, part 1; 92, 101)", "(runway 66 and 74, part 1)".
 * A ";" ends what a part belongs to. null = the whole sprint; 0 = a slice with no number. "part 1 of 3" says how many there are.
 */
export function namedIn(title: unknown): { id: string; part: number | null; of: number | null }[] {
  const t = String(title ?? ""), m = t.match(/\(runway ([^)]*)\)/i);
  if (!m) return [];
  const partOf = (s: string) => { const p = s.match(/\bpart (\d+)(?: of (\d+))?/i); return p ? { part: Number(p[1]), of: p[2] ? Number(p[2]) : null } : /\bslice\b/i.test(s) ? { part: 0, of: null } : null; };
  const inside = /\bpart \d|\bslice\b/i.test(m[1]!), whole = inside ? null : partOf(t.replace(m[0], ""));
  const out = new Map<string, { id: string; part: number | null; of: number | null }>();
  for (const g of m[1]!.split(";")) {
    const p = partOf(g) ?? whole ?? { part: null, of: null };
    for (const id of g.replace(/part \d+(?: of \d+)?/gi, "").replace(/#\d+/g, "").match(/\b\d+[a-z]?\b/g) ?? []) if (!out.has(id)) out.set(id, { id, ...p });
  }
  return [...out.values()];
}

/** Build issues by sprint number, read from titles such as "Loop limit (runway 268, part 1)" or "(runway 67, 88)". */
export function buildsByRunway(issues: unknown): Record<string, SprintBuild[]> {
  const out: Record<string, SprintBuild[]> = {};
  for (const i of (Array.isArray(issues) ? issues : []) as Issue[]) {
    if (!i || typeof i.number !== "number" || i.pull_request) continue;
    const named = namedIn(i.title);
    if (!named.length) continue;
    const labels = (i.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name ?? ""));
    const state: SprintBuild["state"] = i.state === "closed" ? (i.state_reason === "completed" ? "merged" : "closed")
      : labels.includes("building") ? "building" : labels.includes("ready") ? "ready" : "waiting";
    // "268, part 1" is one sprint; "67, 88" is two.
    for (const { id: n } of named) (out[n] ??= []).push({ number: i.number, url: String(i.html_url ?? ""), state, at: String(i.created_at ?? "") });
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.number - a.number);
  return out;
}

/** Done, set aside, or already open as a build: nothing to approve. */
export function whyNotApprovable(s: SprintEntry, builds: SprintBuild[] | undefined): string | null {
  if (s.status === "done") return "It's done already.";
  if (s.status === "built") return "It's built already. If it doesn't work, say so in #team.";
  if (s.status === "skip") return "The plan set this one aside. Ask Claude to bring it back first.";
  const open = (builds ?? []).find((b) => b.state === "building" || b.state === "ready" || b.state === "waiting");
  return open ? `Build #${open.number} is already open for it.` : null;
}

/** Approvals no build has answered yet: one is answered when a build issue for it was opened after the yes. */
export function stillWaiting(approved: Record<string, SprintApproval>, builds: Record<string, SprintBuild[]> | null): Record<string, SprintApproval> {
  return Object.fromEntries(Object.entries(approved).filter(([id, a]) => !(builds?.[id] ?? []).some((b) => Date.parse(b.at) > Date.parse(a.at))));
}

/** The status line, for people and for the agents' room: what was approved and has no open build yet. */
export function approvedLine(approved: Record<string, SprintApproval>): string {
  const all = Object.entries(approved).sort((a, b) => a[1].at.localeCompare(b[1].at));
  if (!all.length) return "Sprints approved in Harbor: none waiting.";
  const some = all.slice(0, 10).map(([id, a]) => `${id} (${a.by}, ${a.at.slice(0, 10)})`).join(", ");
  return `✅ Sprints approved in Harbor, waiting for a build: ${some}${all.length > 10 ? ` and ${all.length - 10} more` : ""}.`;
}

// ── the map follows GitHub (runway 294 / 649L) ──────────────────────────────

/** Where a sprint stands. done = merged and live, or a person saw it work (a team setting, see DoneRule). built = merged, not done yet. left = nothing merged. */
export type SprintState = "done" | "built" | "part" | "review" | "building" | "todo" | "hold" | "skip";
export interface SprintPull { number: number; url: string; state: "open" | "merged"; at: string; part: boolean; /** Part number; 0 = a slice with no number. */ n?: number; of?: number; repo: string }
type Pull = { number?: number; title?: string; html_url?: string; state?: string; draft?: boolean; merged_at?: string | null; created_at?: string };

/** Pull requests by sprint number, from titles such as "Loop limit (runway 268, part 1)". A closed, unmerged one says nothing. */
export function pullsByRunway(repo: string, pulls: unknown): Record<string, SprintPull[]> {
  const out: Record<string, SprintPull[]> = {};
  for (const p of (Array.isArray(pulls) ? pulls : []) as Pull[]) {
    if (!p || typeof p.number !== "number" || (p.state !== "open" && !p.merged_at)) continue;
    for (const { id, part, of } of namedIn(p.title))
      (out[id] ??= []).push({ number: p.number, url: String(p.html_url ?? ""), state: p.merged_at ? "merged" : "open", at: String(p.merged_at ?? p.created_at ?? ""), part: part !== null, ...(part !== null ? { n: part } : {}), ...(of !== null ? { of } : {}), repo });
  }
  return out;
}

/** Whether this merge is the last one the sprint needs. `most` is the largest "of N" any of its titles gives. */
const finishes = (p: SprintPull, most: number): boolean => !p.part || ((p.n ?? 0) >= 2 && (p.n ?? 0) >= most) || (p.n === 1 && most === 1 && p.of === 1);

/**
 * The state now: a person's own "I saw it work" first, then what GitHub shows, then the plan. A merge counts only when it is
 * newer than the plan's last check (`seenAt`), and never makes a sprint "done": only a person does that.
 * Parts: part 1 alone is "part". Part 2 or later is the last one, so the sprint is built, unless a title says "part 2 of 3".
 */
export function stateNow(s: SprintEntry, now: { seenAt?: string; builds?: SprintBuild[]; pulls?: SprintPull[]; confirmed?: boolean }): SprintState {
  const plan = s.status as SprintState;
  if (now.confirmed || plan === "done") return "done";
  if (plan === "skip") return "skip";
  if ((now.pulls ?? []).some((p) => p.state === "open")) return "review";
  if ((now.builds ?? []).some((b) => b.state === "building" || b.state === "ready")) return "building";
  const since = Date.parse(now.seenAt ?? "");
  const merged = Number.isFinite(since) ? (now.pulls ?? []).filter((p) => p.state === "merged" && Date.parse(p.at) > since) : [];
  if (merged.length && plan !== "built") return merged.some((p) => finishes(p, Math.max(...(now.pulls ?? []).map((x) => x.of ?? 0)))) ? "built" : "part";
  return plan;
}

/**
 * Who says "done" (Connor, 30 Dec 2026): by itself once it is merged and live, or a person who saw it work. A team setting; by itself is the default.
 */
export type DoneRule = "live" | "person";
/** The time up to which each build repo's merges are live. A repo that is missing is not known, which is not "nothing is live". */
export type LiveUpTo = Record<string, string>;
/** Which workflow puts a repo's main live. */
export const DEPLOYS: Record<string, string> = { "harbor-edge": "deploy.yml", "nexus-prime-ai-os": "shell.yml" };

/**
 * When the live version was started. A run counts from its start, because that is the code it took. `version` is the running version's own
 * time: after a rollback it is an old one, so later deploys stop counting. Null = not known.
 */
export function liveUpTo(runs: unknown, version?: string | null): string | null {
  const v = version == null ? Infinity : Date.parse(version);
  if (Number.isNaN(v)) return null;
  const at = (Array.isArray(runs) ? runs : []).filter((r) => r?.conclusion === "success").map((r) => Date.parse(r?.created_at ?? "")).filter((t) => t <= v);
  return at.length ? new Date(Math.max(...at)).toISOString() : null;
}

/** A built sprint becomes done when everything merged for it is live, unless a person said it doesn't work and nothing was merged since. */
export function settle(state: SprintState, now: { rule: DoneRule; live: LiveUpTo; seenAt?: string; pulls?: SprintPull[]; broken?: SprintApproval }): SprintState {
  if (state !== "built" && state !== "done") return state;
  const merged = (now.pulls ?? []).filter((p) => p.state === "merged");
  if (now.broken && !merged.some((p) => Date.parse(p.at) > Date.parse(now.broken!.at))) return "built";
  if (state === "done" || now.rule !== "live") return state;
  const isLive = (repo: string, at: string) => Date.parse(at) <= Date.parse(now.live[repo] ?? "");
  // Merges from before the plan's last check are in the plan's own "built": live once any repo went live after that check.
  const fresh = merged.filter((p) => Date.parse(p.at) > Date.parse(now.seenAt ?? ""));
  return (fresh.length ? fresh.every((p) => isLive(p.repo, p.at)) : Object.keys(now.live).some((r) => isLive(r, now.seenAt ?? ""))) ? "done" : "built";
}

export interface Tally { done: number; built: number; doing: number; left: number; total: number }
/** Four piles a person can read at a glance. Work the plan set aside is in none of them, and not in the total. */
export function tally(states: SprintState[]): Tally {
  const t: Tally = { done: 0, built: 0, doing: 0, left: 0, total: 0 };
  for (const s of states) {
    if (s === "skip") continue;
    t.total++;
    if (s === "done") t.done++;
    else if (s === "built") t.built++;
    else if (s === "part" || s === "review" || s === "building") t.doing++;
    else t.left++;
  }
  return t;
}

/** Merges a week, oldest first, Monday to Sunday (UTC); the last one is this week so far. */
export function mergesByWeek(pulls: unknown[], now: number, weeks = 12): { start: string; merged: number }[] {
  const DAY = 86_400_000, d = new Date(now);
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ((d.getUTCDay() + 6) % 7) * DAY;
  const first = monday - (weeks - 1) * 7 * DAY;
  const out = Array.from({ length: weeks }, (_, i) => ({ start: new Date(first + i * 7 * DAY).toISOString().slice(0, 10), merged: 0 }));
  for (const p of pulls as Pull[]) {
    const at = Date.parse(p?.merged_at ?? "");
    const i = Math.floor((at - first) / (7 * DAY));
    if (at >= first && at <= now && out[i]) out[i]!.merged++;
  }
  return out;
}

/** What Harbor last read: the list, and GitHub's side of it. Null means GitHub could not be read. */
export interface SprintSource { at: number; /** Empty = could not be read. */ live?: LiveUpTo; /** title and dates only, for the quality numbers (102) */ rows?: { title?: string; created_at?: string; merged_at?: string | null; closed_at?: string | null }[] | null; list: SprintList; builds: Record<string, SprintBuild[]> | null; pulls: Record<string, SprintPull[]> | null; weeks: SprintProgress["weeks"] }
export interface SprintProgress { groups: (Tally & { key: string; name: string; sections: (Tally & { name: string })[] })[]; weeks: { start: string; merged: number }[] | null }
export function progressOf(list: SprintList, states: Record<string, SprintState>, weeks: SprintProgress["weeks"]): SprintProgress {
  return {
    groups: list.groups.map(([key, name]) => {
      const mine = list.sprints.filter((s) => s.group === key), at = (x: SprintEntry[]) => tally(x.map((s) => states[s.id] ?? "todo"));
      return { key, name, ...at(mine), sections: [...new Set(mine.map((s) => s.section))].map((sec) => ({ name: sec, ...at(mine.filter((s) => s.section === sec)) })) };
    }),
    weeks,
  };
}

/** For status and the agents' room: what people saw working, so the plan can be brought up to date. */
export function confirmedLine(confirmed: Record<string, SprintApproval>, list: SprintList | null): string {
  const open = Object.entries(confirmed).filter(([id]) => list?.sprints.find((s) => s.id === id)?.status !== "done");
  return open.length ? `Seen working, plan to update: ${open.slice(0, 20).map(([id, a]) => `${id} (${a.by}, ${a.at.slice(0, 10)})`).join(", ")}${open.length > 20 ? ` and ${open.length - 20} more` : ""}.` : "";
}
