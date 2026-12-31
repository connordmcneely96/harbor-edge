/**
 * Shadow mode (runway 157, part 1): watch a new helper on real work before it may act.
 *
 * Pure code. No network, no model, no clock: the caller passes the time in. Nothing in Harbor calls this yet.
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
  s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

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
  if (calls >= limit) return { allowed: false, calls, limit, why: "at-limit", text: `stopped: ${calls} of ${limit} tool calls used` };
  return { allowed: true, calls, limit, why: "ok", text: `${calls} of ${limit} tool calls used` };
}
