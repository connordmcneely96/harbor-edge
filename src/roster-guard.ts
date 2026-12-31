/**
 * Roster guard (runway 135, part 1): a task goes only to an agent on the plan, in a role it holds.
 *
 * Pure rules: no network, no model, no clock. Nothing in Harbor calls this yet (part 2 connects it).
 * Answers are never merged: "refused" carries one plain reason, and "could not read" is not "none".
 */

export const ROLES = ["planner", "builder", "checker", "scout", "reporter"] as const;
export type Role = (typeof ROLES)[number];

export interface RosterEntry { id: string; role: string; engine: string; maxOpen: number }
export interface Agent { id: string; role: Role; engine: string; maxOpen: number }
export interface Roster { readonly agents: ReadonlyMap<string, Agent> }

/** A task as the guard needs it. For a checker task, builtBy is who built the work: null = nobody, undefined = not on record. */
export interface Task { id: string; role: Role; builtBy?: string | null }
/** A task someone holds right now. */
export interface Held { taskId: string; agentId: string }
/** An agent that acted, and where. `at` is the caller's own time (ms). */
export interface Seen { agentId: string; where: string; at: number }

/** Same agent however it is written: case, spaces, look-alike unseen characters (zero-width, BOM, soft hyphen) and width forms. */
export function normId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.normalize("NFKC").replace(/[\p{Cf}\p{Cc}]/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
  return s === "" ? null : s;
}

export type MadeRoster = { ok: true; roster: Roster } | { ok: false; reason: string };

export function makeRoster(entries: unknown): MadeRoster {
  if (!Array.isArray(entries)) return { ok: false, reason: "the roster is not a list" };
  if (entries.length === 0) return { ok: false, reason: "the roster is empty" };
  const agents = new Map<string, Agent>();
  for (const [i, e] of entries.entries()) {
    const r = (e ?? {}) as Partial<RosterEntry>;
    const id = normId(r.id);
    if (id === null) return { ok: false, reason: `entry ${i + 1} has no readable id` };
    if (typeof r.role !== "string" || !(ROLES as readonly string[]).includes(r.role)) return { ok: false, reason: `${id} has an unknown role` };
    const engine = typeof r.engine === "string" ? r.engine.trim() : "";
    if (engine === "") return { ok: false, reason: `${id} has no engine` };
    if (typeof r.maxOpen !== "number" || !Number.isInteger(r.maxOpen) || r.maxOpen < 1) return { ok: false, reason: `${id} has no valid task limit` };
    if (agents.has(id)) return { ok: false, reason: `${id} is on the roster twice` };
    agents.set(id, { id, role: r.role as Role, engine, maxOpen: r.maxOpen });
  }
  if (![...agents.values()].some((a) => a.role === "checker")) return { ok: false, reason: "the roster has no checker" };
  return { ok: true, roster: { agents } };
}

export type Take =
  | { ok: true; agentId: string }
  | { ok: false; reason: "not on the roster" | "wrong role" | "full" | "it would check its own work" | "task already held" | "cannot tell who built it" | "unreadable request" };

/** Yes, or no with one reason. `open` is every task held now, by anyone. */
export function mayTake(roster: Roster, agentId: unknown, task: Task, open: readonly Held[]): Take {
  const id = normId(agentId);
  const taskId = normId(task?.id);
  if (id === null || taskId === null || !Array.isArray(open)) return { ok: false, reason: "unreadable request" };
  const agent = roster.agents.get(id);
  if (!agent) return { ok: false, reason: "not on the roster" };
  if (agent.role !== task.role) return { ok: false, reason: "wrong role" };
  if (task.role === "checker") {
    if (task.builtBy === undefined) return { ok: false, reason: "cannot tell who built it" };
    if (task.builtBy !== null && normId(task.builtBy) === id) return { ok: false, reason: "it would check its own work" };
  }
  let mine = 0;
  for (const h of open) {
    const t = normId(h?.taskId), a = normId(h?.agentId);
    if (t === null || a === null) return { ok: false, reason: "unreadable request" };
    if (t === taskId) return a === id ? { ok: true, agentId: id } : { ok: false, reason: "task already held" };
    if (a === id) mine++;
  }
  return mine >= agent.maxOpen ? { ok: false, reason: "full" } : { ok: true, agentId: id };
}

/**
 * Give a place. Returns the new held list, so two askers in a row share one list and the last place goes once.
 * Asking again for a task you already hold changes nothing (a restart in the middle is safe).
 */
export function take(roster: Roster, agentId: unknown, task: Task, open: readonly Held[]): { take: Take; open: readonly Held[] } {
  const t = mayTake(roster, agentId, task, open);
  if (!t.ok) return { take: t, open };
  const taskId = normId(task.id)!;
  if (open.some((h) => normId(h.taskId) === taskId)) return { take: t, open };
  return { take: t, open: [...open, { taskId, agentId: t.agentId }] };
}

export interface Unplanned { agentId: string; firstWhere: string; firstAt: number | null }

/** Agents that acted but are not on the roster, with where they were seen first. Names them; blocks nobody. */
export function unplanned(roster: Roster, seen: readonly Seen[]): { found: Unplanned[]; unreadable: number } {
  const first = new Map<string, Unplanned>();
  let unreadable = 0;
  for (const s of Array.isArray(seen) ? seen : []) {
    const id = normId(s?.agentId);
    if (id === null || typeof s.where !== "string") { unreadable++; continue; }
    if (roster.agents.has(id)) continue;
    const at = typeof s.at === "number" && Number.isFinite(s.at) ? s.at : null;
    const cur = first.get(id);
    // an unknown time never beats a known one, and never becomes 0
    if (!cur || (at !== null && (cur.firstAt === null || at < cur.firstAt))) first.set(id, { agentId: id, firstWhere: s.where, firstAt: at });
  }
  return { found: [...first.values()], unreadable };
}
