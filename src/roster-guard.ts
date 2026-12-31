/**
 * Roster guard (runway 135, part 1): a task goes only to an agent on the plan, in a role it holds.
 *
 * Pure rules: no network, no model, no clock. Part 2 (bottom of this file) connects `unplanned` to what really happened.
 * Answers are never merged: "refused" carries one plain reason, and "could not read" is not "none".
 */

export const ROLES = ["planner", "builder", "checker", "scout", "reporter"] as const;
export type Role = (typeof ROLES)[number];

export interface RosterEntry { id: string; role: string; engine: string; maxOpen: number }
/** role / maxOpen are null when the records do not say: "not on record" is an answer, never a guess. */
export interface Agent { id: string; role: Role | null; engine: string; maxOpen: number | null }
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
  // whitespace first: a tab or newline between words is a space, not an unseen character to delete (part 2 fix)
  const s = raw.normalize("NFKC").replace(/\s+/gu, " ").replace(/[\p{Cf}\p{Cc}]/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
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
  | { ok: false; reason: "not on the roster" | "wrong role" | "full" | "it would check its own work" | "task already held" | "cannot tell who built it" | "role or limit not on record" | "unreadable request" };

/** Yes, or no with one reason. `open` is every task held now, by anyone. */
export function mayTake(roster: Roster, agentId: unknown, task: Task, open: readonly Held[]): Take {
  const id = normId(agentId);
  const taskId = normId(task?.id);
  if (id === null || taskId === null || !Array.isArray(open)) return { ok: false, reason: "unreadable request" };
  const agent = roster.agents.get(id);
  if (!agent) return { ok: false, reason: "not on the roster" };
  if (agent.role === null || agent.maxOpen === null) return { ok: false, reason: "role or limit not on record" };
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

// ── Part 2: who really acted, and the daily naming ────────────────────────────────────────────────────────────────────

export const WEEK_MS = 7 * 86_400_000;
export interface SqlLike { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }
/** The records this file needs; AgentRecord (src/agent-records.ts) fits. */
export interface RecordLike { id: string; names: string[]; engine: string; work: string[] | null }

/** Kinds of work (docs/delegation.md) that mean one role. A kind not listed here is not guessed. */
const ROLE_OF_WORK: Record<string, Role> = { code: "builder", check: "checker", scout: "scout", research: "scout", digest: "reporter", spec: "planner" };

const wholeWord = (name: string, text: string): boolean => {
  const n = normId(name), t = normId(text);
  return n !== null && t !== null && new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(t);
};
/** The record's id when the name is its id or answers to one of its names (whole word); else the name itself, cleaned. */
export function resolveAgent(records: readonly RecordLike[], raw: unknown): string | null {
  const id = normId(raw);
  if (id === null) return null;
  for (const r of records) if (normId(r.id) === id || r.names.some((n) => wholeWord(n, id))) return normId(r.id);
  return id;
}

/** The roster of agents Harbor knows (the connection records). Role comes from the kinds of work only when they all mean one role; the limit is not in the records, so it is null. */
export function rosterFromRecords(records: unknown): MadeRoster {
  if (!Array.isArray(records)) return { ok: false, reason: "the agent records are not a list" };
  if (records.length === 0) return { ok: false, reason: "the agent records are empty" };
  const agents = new Map<string, Agent>();
  for (const [i, r] of (records as Partial<RecordLike>[]).entries()) {
    const id = normId(r?.id);
    if (id === null) return { ok: false, reason: `record ${i + 1} has no readable id` };
    if (agents.has(id)) return { ok: false, reason: `${id} is on the records twice` };
    const roles = new Set((Array.isArray(r.work) ? r.work : []).map((w) => ROLE_OF_WORK[w]));
    const role = roles.size === 1 && !roles.has(undefined as never) ? [...roles][0]! : null;
    agents.set(id, { id, role, engine: typeof r.engine === "string" ? r.engine : "", maxOpen: null });
  }
  return { ok: true, roster: { agents } };
}

/** One plain line for a person or a thread: no mentions, markup, links or line breaks, short. */
export function safeName(raw: unknown, max = 40): string {
  const t = String(raw ?? "").normalize("NFKC").replace(/[\p{Cf}\p{Cc}]/gu, " ").replace(/[@#\[\]<>`*_~|\\:/]/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export interface Scan {
  /** "could not read" = the roster or every source failed; "ok" with an empty list = nothing found. */
  state: "ok" | "could not read";
  reason?: string;
  found: Unplanned[];
  /** Sources that could not be read this time (a partial answer, never "nothing"). */
  sourcesFailed: string[];
  unreadable: number;
}

const tableThere = (sql: SqlLike, t: string): boolean => sql.exec("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?", t).toArray().length > 0;

/**
 * Who acted in the last seven days: builds (attempts), hand-overs (handoff_lines) and agent messages (seen_agents).
 * A person can write a hand-over line too: their names are left out, and when nobody can say who is a person (`people` null) hand-overs
 * count as not read. A build whose agent nobody recorded is no agent.
 * Private work is left out entirely. A table that was never made is "nothing found"; one that fails to read is a failed source.
 */
export function actedLastWeek(sql: SqlLike, records: readonly RecordLike[], now: number, people: readonly string[] | null = []): { seen: Seen[]; sourcesFailed: string[] } {
  const seen: Seen[] = [], sourcesFailed: string[] = [], from = now - WEEK_MS;
  const source = (name: string, table: string, query: string, make: (r: Record<string, unknown>) => Seen | null, ...b: unknown[]) => {
    try {
      if (!tableThere(sql, table)) return;
      for (const r of sql.exec(query, ...b).toArray()) { const s = make(r); if (s) seen.push(s); }
    } catch { sourcesFailed.push(name); }
  };
  const num = (v: unknown) => (typeof v === "number" ? v : Number(v));
  source("builds", "attempts", "SELECT repo, issue, agent, at FROM attempts WHERE at >= ? AND at <= ?",
    (r) => (["", "unknown", "null"].includes(normId(r.agent) ?? "") || privateBuild(sql, String(r.repo), num(r.issue)) ? null : { agentId: String(r.agent), where: `a build of ${safeName(r.repo, 60)} #${num(r.issue)}`, at: num(r.at) }), from, now);
  const human = new Set((people ?? []).flatMap((p) => { const n = normId(p); return n ? [n, n.split(" ")[0]!] : []; }));
  if (people === null) sourcesFailed.push("hand-overs");
  else source("hand-overs", "handoff_lines", "SELECT task, by_name, seen_at FROM handoff_lines WHERE private = 0 AND seen_at >= ? AND seen_at <= ?",
    (r) => human.has(normId(r.by_name) ?? "") ? null : ({ agentId: String(r.by_name), where: `a hand-over of ${safeName(r.task, 60)}`, at: num(r.seen_at) }), from, now);
  source("messages", "seen_agents", "SELECT agent, place, at FROM seen_agents WHERE last >= ? AND at <= ?",
    (r) => ({ agentId: String(r.agent), where: `a message in ${safeName(r.place, 60)}`, at: num(r.at) }), from, now);
  return { seen: seen.map((s) => ({ ...s, agentId: resolveAgent(records, s.agentId) ?? "" })), sourcesFailed };
}
function privateBuild(sql: SqlLike, repo: string, issue: number): boolean {
  try { return sql.exec("SELECT 1 AS n FROM items WHERE issue = ? AND issue_repo = ? AND origin_space IS NOT NULL LIMIT 1", issue, repo).toArray().length > 0; }
  catch { return true; } // can't tell: treat as private
}

/** The whole look: roster from the records, sources from the database, strangers named. Never throws. */
export function scanUnplanned(sql: SqlLike, records: unknown, now: number, people: readonly string[] | null = []): Scan {
  try {
    const made = rosterFromRecords(records);
    if (!made.ok) return { state: "could not read", reason: made.reason, found: [], sourcesFailed: [], unreadable: 0 };
    if (!Number.isFinite(now)) return { state: "could not read", reason: "the clock is not readable", found: [], sourcesFailed: [], unreadable: 0 };
    const { seen, sourcesFailed } = actedLastWeek(sql, records as RecordLike[], now, people);
    if (sourcesFailed.length === 3) return { state: "could not read", reason: "no record of work could be read", found: [], sourcesFailed, unreadable: 0 };
    const out = unplanned(made.roster, seen);
    return { state: "ok", found: out.found.map((f) => ({ ...f, agentId: safeName(f.agentId) || "(unreadable name)", firstWhere: safeName(f.firstWhere, 90) })), sourcesFailed, unreadable: out.unreadable };
  } catch (e) {
    return { state: "could not read", reason: safeName(String(e), 80), found: [], sourcesFailed: [], unreadable: 0 };
  }
}

export interface Store { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void> }
const chains = new WeakMap<object, Promise<unknown>>();

/**
 * Once a day: say each unknown agent once, ever, in #team. The day and the name are marked before the post, so two events at once
 * or a restart in the middle say it once; a failed post takes the name back so the next day tries again. Returns the names said.
 */
export function dailyUnplanned(d: { store: Store; sql: SqlLike; records: unknown; now: number; day: string; people?: readonly string[] | null; post: (text: string) => Promise<void> }): Promise<string[]> {
  const run = (chains.get(d.store) ?? Promise.resolve()).then(async () => {
    if ((await d.store.get("unplanned:day")) === d.day) return [];
    const scan = scanUnplanned(d.sql, d.records, d.now, d.people);
    if (scan.state !== "ok") { await d.store.put("unplanned:last", { day: d.day, state: scan.state, reason: scan.reason ?? "" }); return []; } // try again at the next tick
    await d.store.put("unplanned:day", d.day);
    const said = new Set(Array.isArray(await d.store.get("unplanned:said")) ? ((await d.store.get("unplanned:said")) as string[]) : []);
    const fresh = scan.found.filter((f) => !said.has(f.agentId));
    if (!fresh.length) return [];
    await d.store.put("unplanned:said", [...said, ...fresh.map((f) => f.agentId)].slice(-500));
    try {
      await d.post(`👀 An agent nobody planned: ${fresh.map((f) => `**${f.agentId}** (first seen: ${f.firstWhere})`).join("; ")}. It is not on the roster. I only name it; I stop nobody.`);
    } catch {
      await d.store.put("unplanned:said", [...said].slice(-500));
      return [];
    }
    return fresh.map((f) => f.agentId);
  });
  chains.set(d.store, run.catch(() => undefined));
  return run;
}

/** Remember that an agent spoke in a shared Space (first and last time; private Spaces are never passed in). Never throws; true when a row was added. */
export function noteAgentSeen(sql: SqlLike, agentName: unknown, place: unknown, at: number): boolean {
  try {
    const agent = safeName(agentName, 60), where = safeName(place, 60);
    if (!agent || !where || !Number.isFinite(at)) return false;
    sql.exec("CREATE TABLE IF NOT EXISTS seen_agents (agent TEXT NOT NULL, place TEXT NOT NULL, at INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (agent, place))");
    sql.exec("DELETE FROM seen_agents WHERE last < ?", at - 2 * WEEK_MS);
    const had = sql.exec("SELECT 1 AS n FROM seen_agents WHERE agent = ? AND place = ?", agent, where).toArray().length;
    if (had) { sql.exec("UPDATE seen_agents SET last = MAX(last, ?) WHERE agent = ? AND place = ?", at, agent, where); return false; } // still at work: it stays on the screen
    sql.exec("INSERT OR IGNORE INTO seen_agents (agent, place, at, last) VALUES (?,?,?,?)", agent, where, at, at);
    return true;
  } catch { return false; }
}
