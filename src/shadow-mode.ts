/**
 * Shadow mode (runway 157, part 1): watch a new helper on real work before it may act.
 *
 * No network, no model, no clock: the caller passes the time in. Part 2 stores what the cross-check said against what the person did (shadow_events) and writes the report; the first half of the file is pure.
 * A record holds ids and short outcomes only: never message text, never a key.
 *
 * Three different answers are kept apart and never turned into one another:
 *   - agreed / disagreed: both sides answered.
 *   - pending ("no answer yet"): one side has not answered. It is never agreement and never a disagreement.
 *   - unreadable: the entry itself could not be read. It is counted by itself, never as agreed.
 */

export interface ShadowRecord {
  name: string;
  /** A short id of the item (an issue, a card). Optional. */
  id: string | null;
  /** What the helper would have done. null = no answer. */
  intended: string | null;
  /** What a person or the old way did. null = no answer yet. */
  actual: string | null;
  /** The caller's time in ms since 1970 (UTC), or null when not given or not a real time. */
  at: number | null;
  /** The caller says this disagreement would have mattered. */
  serious: boolean;
}

export interface ShadowOptions { id?: string | null; at?: number | null; serious?: boolean }
export interface Pair { record: ShadowRecord; intended: string; actual: string }
export interface Comparison {
  agreed: ShadowRecord[];
  disagreed: Pair[];
  /** "No answer yet". Not agreement. */
  pending: ShadowRecord[];
  /** Entries that could not be read as records. */
  unreadable: number;
}
export interface Rule {
  /** Fewest decided cases (both sides answered). */
  minCases: number;
  /** Share of decided cases that agreed, 0 to 1. */
  minShare: number;
  /** Fewest different days. Never below FIVE_DAYS. */
  minDays?: number;
}
export interface Advice { ok: boolean; missing: string[]; cases: number; agreed: number; serious: number; days: number }
export interface Cap { allowed: boolean; calls: number | null; limit: number | null; why: "ok" | "at-limit" | "unreadable"; text: string }

export const FIVE_DAYS = 5;
const OUTCOME_MAX = 64;
const NAME_MAX = 60;
const ID_MAX = 64;

/** Control and line characters out, whitespace squeezed, cut to length. */
const tidy = (s: string, max: number): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Anything shaped like a key or token is replaced, so a record can never carry one by accident. */
const KEYISH = /\b(?:sk|pk|ghp|gho|ghs|github_pat|xox[abp]|AKIA|eyJ)[A-Za-z0-9_\-.]{8,}|\b[A-Za-z0-9+/_\-]{32,}={0,2}/g;

function outcome(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = tidy(v.replace(KEYISH, "[redacted]"), OUTCOME_MAX);
  return t === "" ? null : t;
}

function dayOf(at: number | null): string | null {
  if (at === null || !Number.isFinite(at)) return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** A record of what the helper would have done and what was actually done. A missing side stays missing. */
export function shadow(name: string, intended: string | null | undefined, actual: string | null | undefined, opts: ShadowOptions = {}): ShadowRecord {
  const at = typeof opts.at === "number" && dayOf(opts.at) !== null ? opts.at : null;
  const id = typeof opts.id === "string" ? tidy(opts.id.replace(KEYISH, "[redacted]"), ID_MAX) : "";
  return {
    name: tidy(typeof name === "string" ? name : "", NAME_MAX),
    id: id === "" ? null : id,
    intended: outcome(intended),
    actual: outcome(actual),
    at,
    serious: opts.serious === true,
  };
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function readable(r: unknown): r is ShadowRecord {
  if (typeof r !== "object" || r === null) return false;
  const o = r as Record<string, unknown>;
  const side = (v: unknown) => v === null || typeof v === "string";
  return typeof o.name === "string" && side(o.intended) && side(o.actual);
}

type Verdict = "agreed" | "disagreed" | "pending";
const verdictOf = (r: ShadowRecord): Verdict => {
  const i = outcome(r.intended), a = outcome(r.actual);
  if (i === null || a === null) return "pending";
  return same(i, a) ? "agreed" : "disagreed";
};

/**
 * Two events for the same name and id are one case. It agrees only if every event agrees; any disagreement stands
 * (serious if any is), and a case with no disagreement and no agreement is still pending.
 */
function cases(records: unknown): { list: ShadowRecord[]; unreadable: number } {
  if (!Array.isArray(records)) return { list: [], unreadable: records === undefined || records === null ? 0 : 1 };
  const byKey = new Map<string, ShadowRecord[]>();
  const loose: ShadowRecord[][] = [];
  let unreadable = 0;
  for (const r of records) {
    if (!readable(r)) { unreadable++; continue; }
    const id = typeof r.id === "string" && r.id !== "" ? r.id : null;
    if (id === null) { loose.push([r]); continue; }
    const k = `${r.name}\u0000${id}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const list = [...byKey.values(), ...loose].map((g): ShadowRecord => {
    const vs = g.map(verdictOf);
    const pick = vs.indexOf("disagreed") >= 0 ? "disagreed" : vs.indexOf("agreed") >= 0 ? "agreed" : "pending";
    const first = g[vs.indexOf(pick)]!;
    const ats = g.map((x) => (typeof x.at === "number" && dayOf(x.at) !== null ? x.at : null)).filter((x): x is number => x !== null);
    return { ...first, at: ats.length ? Math.min(...ats) : null, serious: pick === "disagreed" && g.some((x, i) => vs[i] === "disagreed" && x.serious === true) };
  });
  return { list, unreadable };
}

/** Agreed, disagreed (each with the pair), and no answer yet. A missing answer is never agreement. */
export function compare(records: readonly ShadowRecord[] | unknown): Comparison {
  const { list, unreadable } = cases(records);
  const out: Comparison = { agreed: [], disagreed: [], pending: [], unreadable };
  for (const r of list) {
    const v = verdictOf(r);
    if (v === "agreed") out.agreed.push(r);
    else if (v === "pending") out.pending.push(r);
    else out.disagreed.push({ record: r, intended: outcome(r.intended)!, actual: outcome(r.actual)! });
  }
  return out;
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Advice only: a person switches it on. Yes needs the cases, the share, no serious disagreement and five different days. */
export function mayGoLive(records: readonly ShadowRecord[] | unknown, rule: Rule): Advice {
  const c = compare(records);
  const decided = [...c.agreed, ...c.disagreed.map((d) => d.record)];
  const days = new Set(decided.map((r) => dayOf(r.at)).filter((d): d is string => d !== null)).size;
  const serious = c.disagreed.filter((d) => d.record.serious).length;
  const missing: string[] = [];
  const r = (rule ?? {}) as Partial<Rule>;
  const minDays = r.minDays === undefined ? FIVE_DAYS : r.minDays;
  const ruleOk = count(r.minCases) && count(r.minShare) && r.minShare <= 1 && count(minDays);
  if (!Array.isArray(records) && records !== undefined && records !== null) missing.push("the records could not be read");
  if (c.unreadable > 0 && Array.isArray(records)) missing.push(`${c.unreadable} record(s) could not be read`);
  if (!ruleOk) missing.push("the rule could not be read (needs minCases, minShare from 0 to 1)");
  else {
    if (decided.length < r.minCases!) missing.push(`needs ${r.minCases} cases with both answers, has ${decided.length}`);
    if (decided.length === 0) missing.push("no case has both answers yet");
    else if (c.agreed.length < r.minShare! * decided.length - 1e-9) missing.push(`needs ${Math.round(r.minShare! * 100)}% agreed, has ${c.agreed.length} of ${decided.length}`);
    const need = Math.max(FIVE_DAYS, Math.ceil(minDays));
    if (days < need) missing.push(`needs cases on ${need} different days, has ${days}`);
  }
  if (serious > 0) missing.push(`${serious} serious disagreement(s)`);
  return { ok: missing.length === 0, missing, cases: decided.length, agreed: c.agreed.length, serious, days };
}

/** A limit on tool calls for one item. `calls` is how many were already made. At the limit it stops and says so. */
export function capped(calls: number, limit: number): Cap {
  if (!Number.isInteger(calls) || calls < 0 || !Number.isInteger(limit) || limit < 0) {
    return { allowed: false, calls: Number.isInteger(calls) && calls >= 0 ? calls : null, limit: Number.isInteger(limit) && limit >= 0 ? limit : null, why: "unreadable", text: "refused: the call count or the limit could not be read" };
  }
  if (calls >= limit) return { allowed: false, calls, limit, why: "at-limit", text: `stopped: ${calls} of ${limit} tool calls used here today. It starts again at midnight UTC. The limit counts only the calls Harbor makes itself, not what an agent does in its own app.` };
  return { allowed: true, calls, limit, why: "ok", text: `${calls} of ${limit} tool calls used` };
}


// ── Part 2 (runway 157): the cross-check, watched beside the person ─────────────────────────────────────────────────
// Advice only. Every function below returns a word and never throws, so it can sit beside a merge event, a message or a build.

export interface SqlLike { exec(q: string, ...a: unknown[]): { toArray(): Record<string, unknown>[] } }
export const HELPER = "cross-check";
/** What "ready to go live" asks of the cross-check. Advice: nothing reads this to switch anything on. */
export const GO_LIVE_RULE: Rule = { minCases: 20, minShare: 0.9 };
/** Tool calls Harbor makes itself in one thread in one day (UTC). A day, so a long thread is never shut for good. */
export const TOOL_CALL_LIMIT = 20;
const KEEP_ROWS = 2000;
const REPORT_LINES = 12;
const EVENTS = "CREATE TABLE IF NOT EXISTS shadow_events (helper TEXT NOT NULL, repo TEXT NOT NULL, pr INTEGER NOT NULL, intended TEXT, actual TEXT, at INTEGER, serious INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (helper, repo, pr))";
const CALLS = "CREATE TABLE IF NOT EXISTS shadow_calls (card TEXT NOT NULL, day INTEGER NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY (card, day))";

/** The helper's answer from a cross_checks row: "clean", "needs work", or null (no answer, or an answer about an older commit or unreadable). */
function intendedOf(row: Record<string, unknown>, head = ""): string | null {
  if (row.state !== "answered" || (head && row.head && String(row.head) !== head)) return null; // an answer about older code is no answer
  return row.note === "none" ? "clean" : row.note === "read" ? "needs work" : null;
}

/**
 * A pull request closed. Stores what the cross-check said (if it had answered by now) and what the person did.
 * Only a pull request the check really asked about is stored, and never one it skipped (that includes every private repo).
 */
export function onPullClosed(sql: SqlLike, ev: { repo: unknown; pr: unknown; merged: unknown; now: number; head?: unknown }): string {
  try {
    const repo = typeof ev.repo === "string" ? ev.repo.toLowerCase() : "";
    const pr = Number(ev.pr);
    if (!repo || !Number.isInteger(pr) || pr < 1 || typeof ev.merged !== "boolean") return "not enough to go on";
    let rows: Record<string, unknown>[];
    try { rows = sql.exec("SELECT * FROM cross_checks WHERE repo = ? AND pr = ? ORDER BY round", repo, pr).toArray(); } catch { return "could not read the check record: nothing stored"; }
    const last = rows[rows.length - 1];
    if (!last) return "no check was asked: nothing to watch";
    if (["skipped", "checking"].includes(String(last.state))) return "the check did not run on this one: nothing stored";
    const intended = intendedOf(last, typeof ev.head === "string" ? ev.head : "");
    const actual = ev.merged ? "merged" : "closed";
    const at = typeof ev.now === "number" && Number.isFinite(ev.now) ? ev.now : null;
    const serious = intended === "clean" && !ev.merged ? 1 : 0;
    sql.exec(EVENTS);
    sql.exec("INSERT OR REPLACE INTO shadow_events (helper, repo, pr, intended, actual, at, serious) VALUES (?,?,?,?,?,?,?)", HELPER, repo, pr, intended, actual, at, serious);
    sql.exec("DELETE FROM shadow_events WHERE rowid IN (SELECT rowid FROM shadow_events ORDER BY at DESC LIMIT -1 OFFSET ?)", KEEP_ROWS);
    return intended === null ? "stored: no answer yet" : "stored";
  } catch (err) {
    console.error(JSON.stringify({ msg: "shadow store failed", error: String(err).slice(0, 200) }));
    return "failed: nothing stored";
  }
}

/** Counts one tool call Harbor makes itself for a card, and refuses at the limit. A counter that can't be read refuses, saying so. Never throws. */
export function spendCall(sql: SqlLike, card: unknown, limit: number = TOOL_CALL_LIMIT, now: number = Date.now()): Cap {
  try {
    const key = typeof card === "string" ? tidy(card, ID_MAX) : "";
    if (!key) return capped(NaN, limit);
    const day = Math.floor(now / 86_400_000);
    if (!Number.isFinite(day)) return capped(NaN, limit);
    sql.exec(CALLS);
    sql.exec("DELETE FROM shadow_calls WHERE day < ?", day);
    const row = sql.exec("SELECT calls FROM shadow_calls WHERE card = ? AND day = ?", key, day).toArray()[0];
    const calls = row === undefined ? 0 : Number(row.calls);
    const c = capped(calls, limit);
    if (c.allowed) sql.exec("INSERT INTO shadow_calls (card, day, calls) VALUES (?, ?, 1) ON CONFLICT(card, day) DO UPDATE SET calls = calls + 1", key, day);
    return c.allowed ? { ...c, calls: calls + 1, text: `${calls + 1} of ${c.limit} tool calls used here today` } : c;
  } catch { return capped(NaN, limit); }
}

const toRecord = (r: Record<string, unknown>): ShadowRecord | null => {
  if (typeof r.helper !== "string" || typeof r.repo !== "string" || !Number.isInteger(Number(r.pr))) return null;
  const at = r.at === null || r.at === undefined ? null : Number(r.at);
  const actual = r.actual === "merged" ? "clean" : r.actual === "closed" ? "needs work" : null; // what a clean answer means for each thing a person did
  return shadow(r.helper, typeof r.intended === "string" ? r.intended : null, actual, { id: `${r.repo}#${r.pr}`, at, serious: Number(r.serious) === 1 });
};

/** "@lld Agent shadow report": at most 12 lines. Could not read, nothing on record and a count are three different answers. */
export function shadowReport(sql: SqlLike): string {
  try {
    let rows: Record<string, unknown>[];
    try { sql.exec(EVENTS); rows = sql.exec("SELECT * FROM shadow_events ORDER BY at DESC LIMIT ?", KEEP_ROWS).toArray(); }
    catch { return "Shadow report: could not read the records. That is not the same as nothing on record."; }
    if (!rows.length) return "Shadow report: nothing on record yet. A pull request has to close after the cross-check asked about it.";
    const names = [...new Set(rows.map((r) => (typeof r.helper === "string" ? r.helper : "")))];
    const lines = ["Shadow report: each helper beside the person. Advice only; nothing switches itself on."];
    for (const name of names) {
      const mine = rows.filter((r) => (typeof r.helper === "string" ? r.helper : "") === name).map((r) => toRecord(r) ?? null);
      const c = compare(mine);
      const a = mayGoLive(mine, GO_LIVE_RULE);
      lines.push(`${name || "(unnamed)"}: ${a.cases} cases, ${a.agreed} agreed, ${c.pending.length} no answer yet${c.unreadable ? `, ${c.unreadable} could not be read` : ""}.`);
      const misses = c.disagreed.filter((d) => d.record.serious).sort((x, y) => (y.record.at ?? 0) - (x.record.at ?? 0));
      for (const m of misses.slice(0, 4)) lines.push(`Serious miss ${m.record.id ?? "?"}: said ${m.intended}, closed without merging.`);
      if (misses.length > 4) lines.push(`…and ${misses.length - 4} more serious misses.`);
      lines.push(`Watched ${a.days} day(s). ${a.ok ? "Ready to go live (advice)." : `Not ready: ${a.missing.join("; ")}.`} A person decides.`);
    }
    const cut = lines.length > REPORT_LINES ? [...lines.slice(0, REPORT_LINES - 1), `…and ${lines.length - REPORT_LINES + 1} more lines.`] : lines;
    return cut.map((l) => l.slice(0, 220)).join("\n");
  } catch { return "Shadow report: could not read the records. That is not the same as nothing on record."; }
}

export const shadowIntent = (text: string): boolean => /^shadow report[.!?]?$/i.test(String(text ?? "").trim());
