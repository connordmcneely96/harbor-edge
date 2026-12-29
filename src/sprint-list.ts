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
export interface SprintList { asOf: string; groups: [string, string][]; sprints: SprintEntry[] }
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
  return { asOf: String(d.asOf ?? ""), groups: d.groups, sprints: d.sprints };
}

type Issue = { number?: number; title?: string; html_url?: string; state?: string; state_reason?: string | null; created_at?: string; labels?: ({ name?: string } | string)[]; pull_request?: unknown };

/** Build issues by sprint number, read from titles such as "Loop limit (runway 268, part 1)" or "(runway 67, 88)". */
export function buildsByRunway(issues: unknown): Record<string, SprintBuild[]> {
  const out: Record<string, SprintBuild[]> = {};
  for (const i of (Array.isArray(issues) ? issues : []) as Issue[]) {
    if (!i || typeof i.number !== "number" || i.pull_request) continue;
    const m = String(i.title ?? "").match(/\(runway ([^)]*)\)/i);
    if (!m) continue;
    const labels = (i.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name ?? ""));
    const state: SprintBuild["state"] = i.state === "closed" ? (i.state_reason === "completed" ? "merged" : "closed")
      : labels.includes("building") ? "building" : labels.includes("ready") ? "ready" : "waiting";
    // "268, part 1" is one sprint; "67, 88" is two.
    for (const n of new Set(m[1]!.replace(/part \d+/gi, "").match(/\b\d+[a-z]?\b/g) ?? [])) (out[n] ??= []).push({ number: i.number, url: String(i.html_url ?? ""), state, at: String(i.created_at ?? "") });
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.number - a.number);
  return out;
}

/** Done, set aside, or already open as a build: nothing to approve. */
export function whyNotApprovable(s: SprintEntry, builds: SprintBuild[] | undefined): string | null {
  if (s.status === "done") return "It's done already.";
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
