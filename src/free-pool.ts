// Free models: which one, and for what (runway 71, part 1).
// Pure code: no network, no model, no clock (the caller passes `now` in ms).
// Nothing in here knows a price or a paid model, so nothing in here can choose one:
// every answer is a model that was put in the pool as free, or "none free now".
//
// Three different answers are never turned into each other:
//   "could not read" (bad input / usage record)  -> kind "refused" / ok:false
//   "not on record"  (rules unknown or stale)     -> entry not used, shown as "not on record"
//   "nothing found"  (no model has room)          -> kind "none", with when one opens

const DAY_MS = 86_400_000;
export const MAX_RULE_AGE_MS = 30 * DAY_MS;
const MAX_LINES = 8;

export type PoolEntryInput = {
  model: string;
  provider: string;
  requestsPerDay?: number;
  tokensPerDay?: number;
  /** For a provider that meters in neurons, not tokens (Workers AI). Harbor can't read neurons used, so such an entry is shown, never picked. */
  neuronsPerDay?: number;
  /** Whether the provider may train on prompts. Must be a real true/false: unknown is not false. */
  trainsOnPrompts: boolean;
  /** The https page that says so. */
  source: string;
  /** When that page was read: ms since epoch or an ISO date string. */
  readAt: number | string;
  /** The provider's own IANA time zone, e.g. "America/Los_Angeles". Its day starts at local midnight. */
  timeZone: string;
};

type Entry = {
  index: number;
  model: string;
  provider: string;
  requestsPerDay: number | null;
  tokensPerDay: number | null;
  neuronsPerDay: number | null;
  trainsOnPrompts: boolean | null;
  source: string | null;
  readAt: number | null;
  timeZone: string | null;
  /** Set when the entry can never be used, whatever the date. */
  problem: string | null;
};

export type Pool = { readonly entries: readonly Entry[] };

/** Text a job carries. Only the exact word "public" may use the free pool. */
export type Job = { text: "public" | "private" | string | undefined | null; tokens?: number };

type Row = { provider: string; day: string; model: string; requests: number; tokens: number };
type Rest = { provider: string; until: number };
export type Used = { v: 1; rows: Row[]; rests: Rest[] };

export type Pick =
  | { kind: "use"; model: string; provider: string; why: string; left: { requests: number; tokens: number } }
  | { kind: "none"; why: string; opensAt: number | null }
  | { kind: "refused"; why: string };

export type Recorded = { ok: true; used: Used } | { ok: false; why: string };

export const emptyUsed = (): Used => ({ v: 1, rows: [], rests: [] });

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isMs = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && !Number.isNaN(new Date(n).getTime());
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

// ---- time zones ----------------------------------------------------------

const fmts = new Map<string, Intl.DateTimeFormat | null>();
function fmt(tz: string): Intl.DateTimeFormat | null {
  if (fmts.has(tz)) return fmts.get(tz)!;
  let f: Intl.DateTimeFormat | null = null;
  try { f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }); } catch { f = null; }
  fmts.set(tz, f);
  return f;
}
/** The provider's calendar day for an instant, "YYYY-MM-DD", or null if the zone or instant can't be read. */
export function dayKey(ms: number, tz: string): string | null {
  const f = typeof tz === "string" ? fmt(tz) : null;
  if (!f || !isMs(ms)) return null;
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return p.year && p.month && p.day ? `${p.year}-${p.month}-${p.day}` : null;
}
/** First instant (ms) of the provider's next day after `now`, or null. */
export function nextDayStart(now: number, tz: string): number | null {
  const k0 = dayKey(now, tz);
  if (k0 === null) return null;
  let lo = now;
  let hi = now;
  for (let i = 0; i < 50; i++) {
    hi = lo + 3_600_000;
    const k = dayKey(hi, tz);
    if (k === null) return null;
    if (k !== k0) break;
    lo = hi;
    if (i === 49) return null;
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (dayKey(mid, tz) === k0) lo = mid; else hi = mid;
  }
  return hi;
}

// ---- the pool ------------------------------------------------------------

export function makePool(entries: readonly unknown[]): Pool {
  if (!Array.isArray(entries)) throw new TypeError("makePool: entries must be an array");
  const out: Entry[] = [];
  const zoneOf = new Map<string, string>();
  const seen = new Set<string>();
  entries.forEach((raw, index) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const model = typeof r.model === "string" && r.model.trim() ? r.model : `(entry ${index + 1})`;
    const provider = typeof r.provider === "string" && r.provider.trim() ? r.provider : "";
    const readAt = typeof r.readAt === "string" ? Date.parse(r.readAt) : r.readAt;
    const tz = typeof r.timeZone === "string" && fmt(r.timeZone) ? r.timeZone : null;
    const e: Entry = {
      index,
      model,
      provider,
      requestsPerDay: isCount(r.requestsPerDay) ? r.requestsPerDay : null,
      tokensPerDay: isCount(r.tokensPerDay) ? r.tokensPerDay : null,
      neuronsPerDay: isCount(r.neuronsPerDay) ? r.neuronsPerDay : null,
      trainsOnPrompts: typeof r.trainsOnPrompts === "boolean" ? r.trainsOnPrompts : null,
      source: typeof r.source === "string" && httpsUrl(r.source) ? r.source.trim() : null,
      readAt: isMs(readAt) ? readAt : null,
      timeZone: tz,
      problem: null,
    };
    if (!(typeof r.model === "string" && r.model.trim())) e.problem = "no model name";
    else if (!provider) e.problem = "no provider";
    else if (seen.has(model)) e.problem = "model listed twice";
    else if (tz && zoneOf.has(provider) && zoneOf.get(provider) !== tz) e.problem = "provider's time zone disagrees";
    if (tz && provider && !zoneOf.has(provider)) zoneOf.set(provider, tz);
    if (typeof r.model === "string") seen.add(model);
    out.push(e);
  });
  return { entries: out };
}

function httpsUrl(s: string): boolean {
  try { return new URL(s.trim()).protocol === "https:"; } catch { return false; }
}

const NEURONS = "metered in neurons; neurons used can't be read per call";
/** Why an entry's rules are not known at `now`, or null when they are. */
function unknownWhy(e: Entry, now: number): string | null {
  if (e.problem) return e.problem;
  if (e.source === null) return "no source page";
  if (e.readAt === null) return "no date read";
  if (e.readAt > now) return "date read is in the future";
  if (now - e.readAt > MAX_RULE_AGE_MS) return `rule older than 30 days, check again (read ${new Date(e.readAt).toISOString().slice(0, 10)})`;
  if (e.trainsOnPrompts === null) return "training rule not on record";
  if (e.timeZone === null) return "provider time zone not on record";
  if (e.neuronsPerDay !== null && e.requestsPerDay === null && e.tokensPerDay === null) return NEURONS;
  if (e.requestsPerDay === null || e.tokensPerDay === null) return "allowance not on record";
  return null;
}

// ---- the usage record ----------------------------------------------------

/** Validates a stored record. Anything odd is "could not read", never an empty record. */
function readUsed(u: unknown): Used | null {
  if (!u || typeof u !== "object") return null;
  const o = u as Record<string, unknown>;
  if (o.v !== 1 || !Array.isArray(o.rows) || !Array.isArray(o.rests)) return null;
  for (const r of o.rows as unknown[]) {
    const x = r as Record<string, unknown> | null;
    if (!x || typeof x.provider !== "string" || typeof x.model !== "string" || typeof x.day !== "string" || !/^\d{4,}-\d\d-\d\d$/.test(x.day) || !isCount(x.requests) || !isCount(x.tokens)) return null;
  }
  for (const r of o.rests as unknown[]) {
    const x = r as Record<string, unknown> | null;
    if (!x || typeof x.provider !== "string" || !isMs(x.until)) return null;
  }
  return u as Used;
}

function usedToday(u: Used, e: Entry, day: string): { requests: number; tokens: number } {
  let requests = 0;
  let tokens = 0;
  for (const r of u.rows) if (r.provider === e.provider && r.model === e.model && r.day === day) { requests += r.requests; tokens += r.tokens; }
  return { requests, tokens };
}
function restUntil(u: Used, provider: string, now: number): number | null {
  let m: number | null = null;
  for (const r of u.rests) if (r.provider === provider && r.until > now && (m === null || r.until > m)) m = r.until;
  return m;
}

type Room = { requests: number; tokens: number };
function roomOf(u: Used, e: Entry, now: number): Room | null {
  const day = dayKey(now, e.timeZone!);
  if (day === null) return null;
  const s = usedToday(u, e, day);
  return { requests: Math.max(0, e.requestsPerDay! - s.requests), tokens: Math.max(0, e.tokensPerDay! - s.tokens) };
}

// ---- pick ----------------------------------------------------------------

export function pick(pool: Pool, job: Job, used: unknown, now: number): Pick {
  if (!job || job.text !== "public") return { kind: "refused", why: "only public text may use a free model" };
  const want = job.tokens;
  if (want !== undefined && !isCount(want)) return { kind: "refused", why: "job size could not be read" };
  if (!isMs(now)) return { kind: "refused", why: "clock could not be read" };
  const u = readUsed(used);
  if (!u) return { kind: "refused", why: "usage record could not be read" };

  let opens: number | null = null;
  let known = 0;
  const note = (t: number | null) => { if (t !== null && (opens === null || t < opens)) opens = t; };
  for (const e of pool.entries) {
    if (unknownWhy(e, now) !== null) continue;
    known++;
    const need = want ?? 0;
    if (need > e.tokensPerDay!) continue; // never fits, never opens
    const rest = restUntil(u, e.provider, now);
    const room = roomOf(u, e, now);
    if (!room) continue;
    if (rest !== null) { note(rest); continue; }
    if (room.requests >= 1 && room.tokens >= Math.max(need, 1)) {
      return {
        kind: "use", model: e.model, provider: e.provider, left: room,
        why: `public text; free allowance on record (${clean(e.provider)}, source read ${new Date(e.readAt!).toISOString().slice(0, 10)}${e.trainsOnPrompts ? ", may train on prompts" : ""})`,
      };
    }
    note(nextDayStart(now, e.timeZone!));
  }
  if (known === 0) return { kind: "none", why: "none free now: no free model has rules on record", opensAt: null };
  if (opens === null) return { kind: "none", why: "none free now: the job is larger than any free daily allowance", opensAt: null };
  return { kind: "none", why: "none free now", opensAt: opens };
}

// ---- record / rest -------------------------------------------------------

function entryFor(pool: Pool, model: string): Entry | null {
  for (const e of pool.entries) if (e.model === model && !e.problem && e.provider && e.timeZone) return e;
  return null;
}

/** Counts one request and its tokens in the provider's own day. Going over is counted, never turned into a paid call. */
export function record(used: unknown, model: string, tokens: number, now: number, pool: Pool): Recorded {
  const u = readUsed(used);
  if (!u) return { ok: false, why: "usage record could not be read" };
  if (!isMs(now)) return { ok: false, why: "clock could not be read" };
  if (!isCount(tokens)) return { ok: false, why: "token count could not be read" };
  const e = typeof model === "string" ? entryFor(pool, model) : null;
  if (!e) return { ok: false, why: "model is not in the pool" };
  const day = dayKey(now, e.timeZone!);
  if (day === null) return { ok: false, why: "day could not be worked out" };
  const rows = u.rows.filter((r) => r.provider !== e.provider || r.day >= day).map((r) => ({ ...r }));
  const row = rows.find((r) => r.provider === e.provider && r.model === model && r.day === day);
  if (row) {
    if (!isCount(row.requests + 1) || !isCount(row.tokens + tokens)) return { ok: false, why: "count too large" };
    row.requests += 1;
    row.tokens += tokens;
  } else rows.push({ provider: e.provider, day, model, requests: 1, tokens });
  return { ok: true, used: { v: 1, rows, rests: u.rests.filter((r) => r.until > now).map((r) => ({ ...r })) } };
}

/** A provider answered "limit reached": it rests until its own next day. Other providers are untouched. */
export function limitReached(used: unknown, provider: string, now: number, pool: Pool): Recorded {
  const u = readUsed(used);
  if (!u) return { ok: false, why: "usage record could not be read" };
  if (!isMs(now)) return { ok: false, why: "clock could not be read" };
  const e = pool.entries.find((x) => x.provider === provider && !x.problem && x.timeZone);
  if (typeof provider !== "string" || !e) return { ok: false, why: "provider is not in the pool" };
  const until = nextDayStart(now, e.timeZone!);
  if (until === null) return { ok: false, why: "day could not be worked out" };
  const rests = u.rests.filter((r) => r.until > now && r.provider !== provider).map((r) => ({ ...r }));
  rests.push({ provider, until: Math.max(until, restUntil(u, provider, now) ?? 0) });
  return { ok: true, used: { v: 1, rows: u.rows.map((r) => ({ ...r })), rests } };
}

// ---- poolText ------------------------------------------------------------

const n = (x: number) => x.toLocaleString("en-US");

/** At most eight lines: each model, how much is left, or "not on record". */
export function poolText(pool: Pool, used: unknown, now: number): string {
  if (!isMs(now)) return "Free models: clock could not be read.";
  if (pool.entries.length === 0) return "Free models: none on record.";
  const u = readUsed(used);
  const lines = pool.entries.map((e) => {
    const name = `${clean(e.model)} (${clean(e.provider) || "no provider"})`;
    const why = unknownWhy(e, now);
    if (why !== null) return `${name}: not on record (${why})`;
    if (!u) return `${name}: usage could not be read`;
    const rest = restUntil(u, e.provider, now);
    const room = roomOf(u, e, now);
    if (!room) return `${name}: day could not be worked out`;
    const left = `${n(room.requests)} requests, ${n(room.tokens)} tokens left`;
    return rest !== null ? `${name}: resting until ${new Date(rest).toISOString()} (${left})` : `${name}: ${left}`;
  });
  if (lines.length <= MAX_LINES) return lines.join("\n");
  return [...lines.slice(0, MAX_LINES - 1), `+${lines.length - (MAX_LINES - 1)} more not shown`].join("\n");
}

// ---- the list, and what Harbor itself has called (runway 71, part 2) -------

/**
 * Free models, each read at the provider's own page. Only what was read goes here: a limit nobody could read is left out.
 * Workers AI: https://developers.cloudflare.com/workers-ai/platform/pricing/ read 2026-12-31: "10,000 Neurons per day at no charge",
 * "reset daily at 00:00 UTC", above it further calls fail on Free (Paid is billed, so never use Workers AI paid usage as "free").
 * Training: https://developers.cloudflare.com/workers-ai/platform/data-usage/ read 2026-12-31: Cloudflare does not use Customer Content to train.
 * Not read, so not listed: the other free models in the X post (Grok saw only part of that list).
 */
export const FREE_MODELS: readonly PoolEntryInput[] = [
  {
    model: "Workers AI models (one shared allowance)",
    provider: "Cloudflare Workers AI",
    neuronsPerDay: 10_000,
    trainsOnPrompts: false,
    source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    readAt: "2026-12-31",
    timeZone: "UTC",
  },
];

export const freePool = (): Pool => makePool(FREE_MODELS);

type Sql = { exec(q: string, ...b: unknown[]): { toArray(): Record<string, unknown>[] } };
const TABLE = "CREATE TABLE IF NOT EXISTS free_calls (day TEXT PRIMARY KEY, calls INTEGER NOT NULL)";

/** Counts one call Harbor itself made, in the UTC day. Never throws: a counting fault must not stop the call it sits beside. */
export function countCall(sql: Sql, now: number): void {
  try {
    const day = dayKey(now, "UTC");
    if (day === null) return;
    sql.exec(TABLE);
    sql.exec("INSERT INTO free_calls (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = calls + 1", day);
  } catch { /* the count is lost, the call is not */ }
}

/** Calls Harbor made on the last `days` UTC days (1 = today). null = could not be read, which is not 0. */
export function callsSince(sql: Sql, now: number, days: number): number | null {
  try {
    if (!isMs(now) || !Number.isInteger(days) || days < 1) return null;
    const from = dayKey(now - (days - 1) * DAY_MS, "UTC");
    const to = dayKey(now, "UTC");
    if (from === null || to === null) return null;
    sql.exec(TABLE);
    const r = sql.exec("SELECT COALESCE(SUM(calls), 0) AS n FROM free_calls WHERE day >= ? AND day <= ?", from, to).toArray()[0];
    const v = Number(r?.n);
    return isCount(v) ? v : null;
  } catch { return null; }
}

/** `@LLD Agent free models`: each model, room left, when it opens again, and where it may train. */
export function freeModelsText(pool: Pool, used: unknown, now: number, calls: number | null): string {
  if (!isMs(now)) return "Free models: clock could not be read.";
  const body = pool.entries.slice(0, MAX_LINES).map((e) => {
    if (unknownWhy(e, now) !== NEURONS) return poolText({ entries: [e] }, used, now);
    const opens = nextDayStart(now, e.timeZone!);
    return [
      `${clean(e.model)} (${clean(e.provider)}): ${n(e.neuronsPerDay!)} neurons a day (page read ${new Date(e.readAt!).toISOString().slice(0, 10)})`,
      `  left today: not readable. Harbor counted ${calls === null ? "its own calls: could not be read" : `${n(calls)} of its own calls`} today; calls made elsewhere on this account are not known`,
      `  opens again: ${opens === null ? "could not be worked out" : new Date(opens).toISOString()}${e.trainsOnPrompts ? "; public text only (may train on prompts)" : ""}`,
    ].join("\n");
  });
  return body.length ? body.join("\n") : "Free models: none on record.";
}

/** The Sunday line. Calls are not tagged public or private, so "could have taken a public job" is said to be not recorded, never 0. */
export function freeWeekLine(calls: number | null): string {
  if (calls === null) return "Free models: Harbor's own calls this week could not be read.";
  return `Free models: Harbor made ${n(calls)} model calls in the last 7 days (counting started with this feature). How often a free model could have taken a public job is not on record: calls are not yet marked public or private. Nothing was moved.`;
}
