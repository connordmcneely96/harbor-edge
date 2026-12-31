/**
 * The tide (runway 32, part 1): the harbor picture rises for work that is live, never for taps.
 * Pure code. No network, no model, no clock: the caller passes the time in. Nothing calls this yet (part 2 connects it).
 *
 * Three answers are never mixed up: "not known" (the facts could not be read), "calm" (they were read and hold no result)
 * and a number. Only a number is ever 0..100, and "calm" is never reported as a loss.
 */

export type FactKind = "live" | "seen" | "fixed" | "rollback" | (string & {});
export interface Fact {
  /** One id per event: a replayed or doubled event with the same id counts once. */
  id: string;
  kind: FactKind;
  /** Milliseconds since the epoch. */
  at: number;
  title?: string;
  /** Link to the proof (https). */
  proof?: string;
  /** For `kind: "rollback"`: the id of the result that was undone. */
  of?: string;
  rolledBack?: boolean;
}

const DAY = 86_400_000, WINDOW_DAYS = 14, SKEW = 5 * 60_000;
/** Only these count. Opening the app, taps, messages and open pull requests are not here, so they count nothing. */
const WEIGHT: Record<string, number> = { live: 10, fixed: 6, seen: 4 };
const SCALE = 20;
const isResultKind = (k: unknown): k is string => typeof k === "string" && Object.prototype.hasOwnProperty.call(WEIGHT, k);

interface Read { results: Fact[]; /** Every result, rolled back or not: what was earned stays earned (flags). */ earned: Fact[]; skipped: number }
/** Reads the facts once: drops repeats, unreadable rows and rolled back results. Never throws. */
function read(facts: unknown): Read | null {
  if (!Array.isArray(facts)) return null;
  const seen = new Set<string>(), undone = new Set<string>(), results: Fact[] = [], earned: Fact[] = [];
  let skipped = 0;
  for (const raw of facts) {
    const f = raw as Partial<Fact> | null;
    if (!f || typeof f !== "object" || typeof f.id !== "string" || !f.id || typeof f.at !== "number" || !Number.isFinite(f.at)) { skipped++; continue; }
    if (f.kind === "rollback") { if (typeof f.of === "string" && f.of) undone.add(f.of); else skipped++; continue; }
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    if (isResultKind(f.kind)) { earned.push(f as Fact); if (f.rolledBack !== true) results.push(f as Fact); }
  }
  return { results: results.filter((f) => !undone.has(f.id)), earned, skipped };
}

export type Tide =
  | { state: "known"; value: number; results: number; skipped: number }
  | { state: "calm"; value: 0; results: 0; skipped: number; message: "calm" }
  | { state: "not_known"; value: null; message: "not known" };
const NOT_KNOWN: Tide = { state: "not_known", value: null, message: "not known" };

/** 0 to 100 from results in the last 14 days, each counting less with age. Age 14 days counts nothing. */
export function tide(facts: unknown, now: number): Tide {
  const r = read(facts);
  if (!r || typeof now !== "number" || !Number.isFinite(now)) return NOT_KNOWN;
  let sum = 0, n = 0;
  for (const f of r.results) {
    const age = now - f.at;
    if (age < -SKEW) { r.skipped++; continue; }
    const left = 1 - Math.max(0, age) / (WINDOW_DAYS * DAY);
    if (left <= 0) continue;
    sum += WEIGHT[f.kind]! * left; n++;
  }
  if (Array.isArray(facts) && facts.length > 0 && r.skipped === facts.length) return NOT_KNOWN;
  if (n === 0) return { state: "calm", value: 0, results: 0, skipped: r.skipped, message: "calm" };
  const value = Math.min(100, Math.max(0, Math.round(100 * (1 - Math.exp(-sum / SCALE)))));
  return { state: "known", value, results: n, skipped: r.skipped };
}

const clean = (s: unknown, max = 80): string => (typeof s === "string" ? s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

export interface Sprint { id: string; goal?: string; name?: string; live?: boolean }
export interface Voyage {
  goal: string | null; total: number; live: number;
  /** Sprints not live yet (not counting any whose state is not known). */
  left: number; unknown: number;
  next: { id: string; name: string } | null;
  line: string;
}
/** Sprints grouped under one goal, in the order the goals first appear. Data only: names are cleaned, never trusted as markup. */
export function voyages(sprints: unknown): Voyage[] | null {
  if (!Array.isArray(sprints)) return null;
  const groups = new Map<string, { goal: string | null; rows: Sprint[] }>(), ids = new Set<string>();
  for (const s of sprints as Partial<Sprint>[]) {
    if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id || ids.has(s.id)) continue;
    ids.add(s.id);
    const goal = clean(s.goal, 120).normalize("NFC") || null, key = goal === null ? "\u0000none" : goal;
    const g = groups.get(key) ?? { goal, rows: [] }; g.rows.push(s as Sprint); groups.set(key, g);
  }
  return [...groups.values()].map(({ goal, rows }) => {
    const live = rows.filter((s) => s.live === true).length, unknown = rows.filter((s) => typeof s.live !== "boolean").length;
    const todo = rows.find((s) => s.live === false), left = rows.length - live - unknown;
    const next = todo ? { id: todo.id, name: clean(todo.name) || todo.id } : null, label = goal ?? "No goal named";
    const line = live === 0 && unknown === 0 ? `${label}: none live yet${next ? `, next: ${next.name}` : ""}` : `${label}: ${live} of ${rows.length} live${unknown ? `, ${unknown} not known` : ""}${left ? `, ${left} left` : ""}${next ? `, next: ${next.name}` : ""}`;
    return { goal, total: rows.length, live, left, unknown, next, line };
  });
}

export interface Watch { state: "known"; days: number; running: boolean; line: string }
export interface WatchOpts { tz: string; now: number }
const dayKey = (t: number, fmt: Intl.DateTimeFormat): number => { const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, x.value])); return Date.UTC(+p.year!, +p.month! - 1, +p.day!) / DAY; };
/**
 * Days in a row with at least one result, in the given time zone. One quiet day does not break it, two do.
 * `results` are the times (ms) of results. A bad zone, time or list is "not known", never 0.
 */
export function watches(results: unknown, opts: WatchOpts): Watch | { state: "not_known"; days: null; message: "not known" } {
  const nk = { state: "not_known", days: null, message: "not known" } as const;
  if (!Array.isArray(results) || !opts || typeof opts.now !== "number" || !Number.isFinite(opts.now) || typeof opts.tz !== "string") return nk;
  let fmt: Intl.DateTimeFormat;
  try { fmt = new Intl.DateTimeFormat("en-US", { timeZone: opts.tz, year: "numeric", month: "2-digit", day: "2-digit" }); } catch { return nk; }
  const today = dayKey(opts.now, fmt), set = new Set<number>();
  for (const t of results) if (typeof t === "number" && Number.isFinite(t) && t <= opts.now + SKEW) set.add(dayKey(t, fmt));
  const days = [...set].filter((d) => d <= today).sort((a, b) => b - a);
  const none: Watch = { state: "known", days: 0, running: false, line: "No watch running. The next result starts one." };
  if (!days.length) return none;
  // Today is not over, so only whole days after the last result can be quiet.
  if (today - days[0]! - 1 > 1) return none;
  let n = 1;
  for (let i = 1; i < days.length && days[i - 1]! - days[i]! <= 2; i++) n++;
  return { state: "known", days: n, running: true, line: `${n} ${n === 1 ? "day" : "days"} on watch` };
}

export interface Flag { id: string; kind: string; title: string; proof: string; at: number }
const proofOf = (p: unknown): string | null => {
  if (typeof p !== "string") return null;
  try { const u = new URL(p.trim()); return u.protocol === "https:" && u.hostname && !u.username && !u.password ? u.href : null; } catch { return null; }
};
/** At most three things to be proud of in the last 7 days, each with its proof link. No proof, no flag. A later rollback takes none away: what was earned stays earned (it lowers the tide only). */
export function flags(facts: unknown, now: number): Flag[] | null {
  const r = read(facts);
  if (!r || typeof now !== "number" || !Number.isFinite(now)) return null;
  const out: (Flag & { w: number; at: number })[] = [];
  for (const f of r.earned) {
    const age = now - f.at, proof = proofOf(f.proof);
    if (age < -SKEW || age >= 7 * DAY || !proof) continue;
    out.push({ id: f.id, kind: f.kind, title: clean(f.title) || `A ${f.kind} result`, proof, w: WEIGHT[f.kind]!, at: f.at });
  }
  out.sort((a, b) => b.w - a.w || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out.slice(0, 3).map(({ id, kind, title, proof, at }) => ({ id, kind, title, proof, at }));
}

export interface TideReport {
  tide: Tide | null; voyages: Voyage[] | null; watches: ReturnType<typeof watches> | null; flags: Flag[] | null;
  /** At most two short lines for under the picture. "Not known" gives none of its own. */
  lines: { voyage: string | null; flag: { title: string; proof: string } | null; calm: boolean };
}
/** Closest to done: the most live of its sprints, with some still left. A voyage with nothing live, or nothing left, is not named. */
function closest(v: Voyage[] | null): string | null {
  let best: Voyage | null = null;
  for (const x of v ?? []) if (x.live > 0 && x.left > 0 && (!best || x.live / x.total > best.live / best.total)) best = x;
  return best ? best.line : null;
}
/** The Bridge's tide part. Each piece stands alone: one that cannot be read is null, never 0, and never stops the others. */
export function tideReport(i: { facts: unknown; sprints: unknown; now: number; tz?: string }): TideReport {
  const safe = <T>(fn: () => T): T | null => { try { return fn(); } catch { return null; } };
  const input = i ?? ({} as { facts: unknown; sprints: unknown; now: number; tz?: string });
  const t = safe(() => tide(input.facts, input.now)), v = safe(() => voyages(input.sprints)), fl = safe(() => flags(input.facts, input.now));
  const results = safe(() => (Array.isArray(input.facts) ? (input.facts as Partial<Fact>[]).filter((f) => f && isResultKind(f.kind) && typeof f.at === "number").map((f) => f.at as number) : null));
  const w = safe(() => watches(results, { tz: input.tz ?? "America/Chicago", now: input.now }));
  const newest = fl && fl.length ? [...fl].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))[0]! : null;
  return { tide: t, voyages: v, watches: w, flags: fl, lines: { voyage: closest(v), flag: newest ? { title: newest.title, proof: newest.proof } : null, calm: t?.state === "calm" } };
}
