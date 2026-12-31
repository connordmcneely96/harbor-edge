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

/** A query that could not run throws; usageWeekRead turns that into null ("could not read"), never into an empty list ("nothing found"). */
const rowsOf = (sql: UsageSql, q: string, ...b: unknown[]): Record<string, unknown>[] => sql.exec(q, ...b).toArray();
const name = (s: unknown): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "").slice(0, 24) || UNKNOWN;

/** Part 1 returned [] when a table could not be read, which says "nothing found". This says null: "could not read". */
export function usageWeekRead(sql: UsageSql, now = Date.now()): UsageRow[] | null {
  try { return usageWeek(sql, now, true); } catch { return null; }
}

export function usageWeek(sql: UsageSql, now = Date.now(), strict = false): UsageRow[] {
  if (strict) return usageRows(sql, now);
  try { return usageRows(sql, now); } catch { return []; }
}

function usageRows(sql: UsageSql, now: number): UsageRow[] {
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


// ── Runway 76, part 2: a floor on wake-ups, and one usage line per agent ─────────────────────────────────────────────────
//
// The same agent is not woken for the same thread twice within FLOOR_MS unless a person wrote. The later one waits (a row, so a
// restart keeps it) and goes out once, naming every message it holds. Nothing is dropped. The turn limit between agents stays
// in loop-guard.ts: this adds no second one. Only ids, engines and times are stored here, never a word or a Space's name.

export const FLOOR_MS = 120_000;
const KEEP_MS = 15 * 86_400_000;

export function ensureFloor(sql: UsageSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS wake_floor (id TEXT PRIMARY KEY, agent TEXT NOT NULL, thread TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, by_agent INTEGER NOT NULL DEFAULT 0, poff INTEGER)");
  sql.exec("CREATE INDEX IF NOT EXISTS wake_floor_thread ON wake_floor (agent, thread, at)");
  sql.exec("CREATE TABLE IF NOT EXISTS wake_wait (agent TEXT NOT NULL, thread TEXT NOT NULL, ids TEXT NOT NULL, wake TEXT NOT NULL, due INTEGER NOT NULL, PRIMARY KEY (agent, thread))");
}

export interface FloorWake { id: string; engine: string; spaceId: string; threadRootId: string; ids?: string[] }
export type FloorDecision<W extends FloorWake> = { action: "wake"; wake: W } | { action: "held" } | { action: "seen" };

const agentKey = (s: unknown): string => String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "").slice(0, 24) || UNKNOWN;
const threadKey = (w: FloorWake): string => `${w.spaceId}/${w.threadRootId}`.slice(0, 300);
const idsOf = (raw: unknown): string[] => { try { const x = JSON.parse(String(raw)) as unknown; return Array.isArray(x) ? x.filter((i): i is string => typeof i === "string") : []; } catch { return []; } };

/**
 * Decide one mention. `person` is true unless an agent wrote it (an author nobody can read counts as a person, as in the loop guard).
 * A person's message always wakes at once, and carries whatever was waiting for that agent in that thread. `personOffset` is the stream
 * offset of the newest person's message in the thread (null = could not read): a person who wrote since the last wake lifts the floor too.
 */
export function floorGate<W extends FloorWake>(sql: UsageSql, wake: W, isPerson: boolean, now = Date.now(), personOffset: number | null = null): FloorDecision<W> {
  ensureFloor(sql);
  let person = isPerson;
  const agent = agentKey(wake.engine), thread = threadKey(wake);
  const old = sql.exec("SELECT kind FROM wake_floor WHERE id = ?", wake.id).toArray()[0];
  if (old) return old.kind === "held" ? { action: "seen" } : { action: "wake", wake }; // asked again: the inbox adds nothing twice
  const wait = sql.exec("SELECT ids, due FROM wake_wait WHERE agent = ? AND thread = ?", agent, thread).toArray()[0];
  const last = Number(sql.exec("SELECT MAX(at) AS at FROM wake_floor WHERE agent = ? AND thread = ? AND kind = 'woke'", agent, thread).toArray()[0]?.at);
  const at = Number.isFinite(now) ? now : Date.now();
  const lastP = sql.exec("SELECT poff FROM wake_floor WHERE agent = ? AND thread = ? AND kind = 'woke' ORDER BY at DESC, rowid DESC LIMIT 1", agent, thread).toArray()[0]?.poff;
  if (!person && personOffset !== null && Number.isFinite(personOffset) && lastP !== null && lastP !== undefined && personOffset > Number(lastP)) person = true;
  const poff = personOffset !== null && Number.isFinite(personOffset) ? personOffset : null;
  if (!person && (wait || (Number.isFinite(last) && at - last < FLOOR_MS))) {
    const ids = wait ? idsOf(wait.ids) : [];
    if (!ids.includes(wake.id)) ids.push(wake.id);
    const due = wait ? Number(wait.due) : Math.min(last + FLOOR_MS, at + FLOOR_MS); // a clock that went back never waits longer than the floor
    sql.exec("INSERT INTO wake_floor (id, agent, thread, at, kind, by_agent) VALUES (?,?,?,?,'held',1)", wake.id, agent, thread, at);
    sql.exec("INSERT INTO wake_wait (agent, thread, ids, wake, due) VALUES (?,?,?,?,?) ON CONFLICT (agent, thread) DO UPDATE SET ids = excluded.ids", agent, thread, JSON.stringify(ids), JSON.stringify(wake), due);
    return { action: "held" };
  }
  const carried = wait ? idsOf(wait.ids) : [];
  sql.exec("INSERT INTO wake_floor (id, agent, thread, at, kind, by_agent, poff) VALUES (?,?,?,?,'woke',?,?)", wake.id, agent, thread, at, person ? 0 : 1, poff);
  if (!carried.length) return { action: "wake", wake };
  sql.exec("DELETE FROM wake_wait WHERE agent = ? AND thread = ?", agent, thread);
  return { action: "wake", wake: { ...wake, ids: [...carried, wake.id] } };
}

/** Waits whose time has come, each as one wake naming every message. `put` queues it (false = already queued); the wait ends only after. */
export function floorRelease(sql: UsageSql, put: (wake: FloorWake) => boolean, now = Date.now()): number {
  ensureFloor(sql);
  let n = 0;
  for (const r of sql.exec("SELECT agent, thread, ids, wake FROM wake_wait WHERE due <= ? ORDER BY due", now).toArray()) {
    let wake: FloorWake;
    try { wake = JSON.parse(String(r.wake)) as FloorWake; } catch { sql.exec("DELETE FROM wake_wait WHERE agent = ? AND thread = ?", r.agent, r.thread); continue; }
    const ids = idsOf(r.ids);
    put({ ...wake, ids: ids.length ? ids : [wake.id] }); // a throw leaves the wait where it is: the next alarm tries again
    sql.exec("INSERT OR IGNORE INTO wake_floor (id, agent, thread, at, kind, by_agent) VALUES (?,?,?,?,'woke',0)", `rel:${wake.id}`, r.agent, r.thread, now);
    sql.exec("DELETE FROM wake_wait WHERE agent = ? AND thread = ?", r.agent, r.thread);
    n++;
  }
  sql.exec("DELETE FROM wake_floor WHERE at < ?", now - KEEP_MS);
  return n;
}

/** When the next wait is due, or null when none waits. */
export function floorNext(sql: UsageSql): number | null {
  ensureFloor(sql);
  const v = sql.exec("SELECT MIN(due) AS due FROM wake_wait").toArray()[0]?.due;
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
}

export interface WakeUsageRow { agent: string; wakes: number; held: number; turns: number; wakesBefore: number; heldBefore: number; turnsBefore: number }

/** Wake-ups, held-back ones and turns between agents (an agent's mention of another), this week and the week before. null = could not read. */
export function wakeWeekRead(sql: UsageSql, now = Date.now()): WakeUsageRow[] | null {
  if (!Number.isFinite(now)) return null;
  try {
    const by = new Map<string, WakeUsageRow>();
    for (const r of sql.exec("SELECT agent, kind, by_agent, at FROM wake_floor WHERE at >= ? AND at <= ?", now - 2 * WEEK_MS, now).toArray()) {
      const a = agentKey(r.agent), cur = Number(r.at) >= now - WEEK_MS;
      let row = by.get(a); if (!row) by.set(a, (row = { agent: a, wakes: 0, held: 0, turns: 0, wakesBefore: 0, heldBefore: 0, turnsBefore: 0 }));
      if (r.kind === "woke") cur ? row.wakes++ : row.wakesBefore++; else if (r.kind === "held") cur ? row.held++ : row.heldBefore++;
      if (Number(r.by_agent) === 1) cur ? row.turns++ : row.turnsBefore++;
    }
    return [...by.values()];
  } catch { return null; }
}

const n = (v: number, w: string) => `${v} ${w}${v === 1 ? "" : "s"}`;
const label = (a: string) => (a === UNKNOWN ? "Not on record" : a[0]!.toUpperCase() + a.slice(1));

/**
 * One line per agent, only when it has something to say. null for a source means "could not read" and is said once, on its own line;
 * it is never shown as 0 and never as "nothing". `before` puts last week beside this week (the usage command, not the standup).
 */
export function usageLines(runs: UsageRow[] | null, wakes: WakeUsageRow[] | null, before = false): string[] {
  const names = new Set<string>([...(runs ?? []).map((r) => r.agent), ...(wakes ?? []).map((w) => w.agent)]);
  const lines: string[] = [];
  for (const a of [...names].sort((x, y) => (x === UNKNOWN ? 1 : 0) - (y === UNKNOWN ? 1 : 0) || x.localeCompare(y))) {
    const r = runs?.find((x) => x.agent === a), w = wakes?.find((x) => x.agent === a);
    const now: string[] = [], was: string[] = [];
    if (r && r.runs) now.push(`${n(r.runs, "run")}, ${r.merged} merged`);
    if (w && w.wakes) now.push(n(w.wakes, "wake-up"));
    if (w && w.held) now.push(`${w.held} held back`);
    if (w && w.turns) now.push(n(w.turns, "turn") + " between agents");
    if (r && r.before) was.push(n(r.before, "run"));
    if (w && w.wakesBefore) was.push(n(w.wakesBefore, "wake-up"));
    if (w && w.heldBefore) was.push(`${w.heldBefore} held back`);
    if (w && w.turnsBefore) was.push(n(w.turnsBefore, "turn") + " between agents");
    if (!now.length && !(before && was.length)) continue;
    lines.push(`${label(a)}: ${now.length ? now.join(" · ") : "nothing this week"}${before && was.length ? ` (week before: ${was.join(" · ")})` : ""}`);
  }
  if (!runs) lines.push("Runs: could not read this week's record.");
  if (!wakes) lines.push("Wake-ups: could not read this week's record.");
  return lines;
}

/** "usage", or a question about a share of a plan. Nobody gives Harbor that number, so the second only ever gets "not on record". */
export function usageIntent(text: string): "usage" | "plan" | null {
  const t = String(text ?? "").trim().toLowerCase().replace(/[?!.\s]+$/, "");
  if (/^(usage|agent usage|show usage|usage this week)$/.test(t)) return "usage";
  // "How much of the plan is done?" is about the work, so a bare "plan" is not enough: it must be somebody's subscription, or a limit.
  const share = /\b(quota|allowance|subscription|usage limit|weekly limit|(?:my|our|your|claude|grok|gemini|antigravity|max|pro) (?:\w+ )?plan)\b/, asks = /\bpercent|%|\bhow much\b|\bleft\b|\bremaining\b|\bused\b/;
  return (share.test(t) || /\bplan\b.*\bused\b|\bused\b.*\bplan\b/.test(t)) && asks.test(t) && t.split(/\s+/).length <= 14 ? "plan" : null;
}
export const PLAN_NOT_ON_RECORD = "Share of plan used: not on record. Nobody gives Harbor that number, so it shows none.";

/** The whole reply to "@lld Agent usage". */
export function usageText(runs: UsageRow[] | null, wakes: WakeUsageRow[] | null): string {
  const lines = usageLines(runs, wakes, true);
  const body = lines.length ? lines : ["Nothing found for this week or the one before."];
  return ["📊 **Usage this week**", ...body, PLAN_NOT_ON_RECORD].join("\n");
}
