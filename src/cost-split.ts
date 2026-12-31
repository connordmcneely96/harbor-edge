// What a run cost, split into its parts (runway 158, part 1, #420).
// Pure code: no network, no model, no clock read. The ledger below reads and writes only the SQL handed to it.
// The caller passes prices and dates in.

import { privateTask } from "./attempts";

export const PART_NAMES = ["freshInput", "cachedInput", "output", "helpers"] as const;
export type CostPartName = (typeof PART_NAMES)[number];
export type SplitStatus = "ok" | "not on record" | "could not read" | "nothing found";

export interface ModelPrice {
  /** USD per 1,000,000 fresh (uncached) input tokens. */
  freshInputPerMillion: number;
  /** USD per 1,000,000 cached input tokens. */
  cachedInputPerMillion: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMillion: number;
}

export interface PriceBook {
  /** ISO date or plain date string for when these prices were read. */
  date?: string;
  readAt?: string;
  models: Record<string, ModelPrice>;
}

export interface RunUsage {
  id?: string;
  name?: string;
  model?: string;
  freshInputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  /** Optional helper runs. Each helper's own cost is counted once under `helpers`, never inside its parent. */
  helpers?: RunUsage[];
  /** Set here, never by the caller: a count was there but could not be read, so the total is not the whole cost. */
  unreadable?: boolean;
}

export interface CostPart {
  part: CostPartName;
  label: string;
  tokens: number | null;
  /** Integer cents, or null when not known / not on record. */
  cents: number | null;
  dollars: number | null;
  status: "ok" | "price not known" | "not on record" | "nothing found";
}

export interface CostSplit {
  status: SplitStatus;
  runName: string;
  priceDate: string | null;
  parts: CostPart[];
  /** Integer cents across all known parts. Null when no part is priced. */
  totalCents: number | null;
  totalDollars: number | null;
  /** True when a non-zero token part has an unknown model price, or a count could not be read. */
  incomplete: boolean;
  /** Models encountered that had no valid price entry. */
  unknownModels: string[];
  /** Helper IDs/keys counted, so duplicates or parents are never double-counted. */
  helpersCounted: number;
  /** Human-readable total: e.g. "$1.23", "at least $1.23", "price not known", "not on record", "could not read". */
  totalText: string;
}

const PART_LABELS: Readonly<Record<CostPartName, string>> = {
  freshInput: "Fresh input",
  cachedInput: "Cached input",
  output: "Output",
  helpers: "Helpers",
};

const ALLOWED_RUN_KEYS = new Set([
  "id",
  "name",
  "model",
  "freshInputTokens",
  "cachedInputTokens",
  "outputTokens",
  "helpers",
]);

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function isRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

/** Keep letters, digits, spaces, dots, dashes, slashes, and underscores only. */
export function cleanName(v: unknown, fallback = "unknown"): string {
  if (typeof v !== "string") return fallback;
  const s = v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g, "")
    .replace(/[^\p{L}\p{N} ._\-/]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
  return s || fallback;
}

function readTokens(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.floor(v);
}

function readPrice(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return v;
}

function priceFor(book: PriceBook | null, model: string | null): ModelPrice | null {
  if (!book || !model || !isRecord(book.models) || !own(book.models, model)) return null;
  const entry = book.models[model];
  if (!isRecord(entry)) return null;
  const freshInputPerMillion = readPrice(entry.freshInputPerMillion);
  const cachedInputPerMillion = readPrice(entry.cachedInputPerMillion);
  const outputPerMillion = readPrice(entry.outputPerMillion);
  if (freshInputPerMillion === null || cachedInputPerMillion === null || outputPerMillion === null) return null;
  return { freshInputPerMillion, cachedInputPerMillion, outputPerMillion };
}

function centsFor(tokens: number, perMillion: number): number {
  return (tokens / 1_000_000) * perMillion * 100; // not rounded here: a hundred small helpers would round to nothing
}

function money(cents: number): string {
  return "$" + (cents / 100).toFixed(2);
}

/** Drop any message text or unrecognised fields, keeping counts, names, model, and helpers only. */
function pickRun(raw: unknown): RunUsage | null {
  if (!isRecord(raw)) return null;
  const out: RunUsage = {};
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_RUN_KEYS.has(key)) continue;
    const val = raw[key];
    if (key === "id" && typeof val === "string") out.id = val;
    else if (key === "name" && typeof val === "string") out.name = val;
    else if (key === "model" && typeof val === "string") out.model = val;
    else if (key === "freshInputTokens") {
      const n = readTokens(val);
      if (n !== null) out.freshInputTokens = n; else if (val != null) out.unreadable = true;
    } else if (key === "cachedInputTokens") {
      const n = readTokens(val);
      if (n !== null) out.cachedInputTokens = n; else if (val != null) out.unreadable = true;
    } else if (key === "outputTokens") {
      const n = readTokens(val);
      if (n !== null) out.outputTokens = n; else if (val != null) out.unreadable = true;
    } else if (key === "helpers" && Array.isArray(val)) {
      out.helpers = val as RunUsage[];
    }
  }
  return out;
}

function parseBook(prices: unknown): PriceBook | null {
  if (!isRecord(prices) || !isRecord(prices.models)) return null;
  const dateRaw =
    typeof prices.date === "string" ? prices.date : typeof prices.readAt === "string" ? prices.readAt : undefined;
  const date = dateRaw ? cleanName(dateRaw, "") || undefined : undefined;
  return { date, models: prices.models as Record<string, ModelPrice> };
}

function hasAnyNumbers(u: RunUsage): boolean {
  return u.freshInputTokens !== undefined || u.cachedInputTokens !== undefined || u.outputTokens !== undefined;
}

interface Acc {
  tokens: number;
  cents: number;
  hasTokens: boolean;
  hasPriced: boolean;
  unknownPrice: boolean;
}

const emptyAcc = (): Acc => ({ tokens: 0, cents: 0, hasTokens: false, hasPriced: false, unknownPrice: false });

function buildPart(name: CostPartName, acc: Acc): CostPart {
  if (!acc.hasTokens) {
    return {
      part: name,
      label: PART_LABELS[name],
      tokens: null,
      cents: null,
      dollars: null,
      status: name === "helpers" ? "nothing found" : "not on record",
    };
  }
  if (acc.unknownPrice && !acc.hasPriced) {
    return { part: name, label: PART_LABELS[name], tokens: acc.tokens, cents: null, dollars: null, status: "price not known" };
  }
  return {
    part: name,
    label: PART_LABELS[name],
    tokens: acc.tokens,
    cents: Math.round(acc.cents),
    dollars: Math.round(acc.cents) / 100,
    status: acc.unknownPrice ? "price not known" : "ok",
  };
}

/**
 * Split a run's cost into fresh input, cached input, output, and helpers.
 * Helper costs are counted once under `helpers` (deduplicated by `id` when present), never in their parent.
 */
export function splitCost(run: unknown, prices?: unknown): CostSplit {
  const emptyResult = (status: SplitStatus, totalText: string): CostSplit => ({
    status,
    runName: "unknown",
    priceDate: null,
    parts: PART_NAMES.map((part) => ({
      part,
      label: PART_LABELS[part],
      tokens: null,
      cents: null,
      dollars: null,
      status: status === "not on record" ? "not on record" : "nothing found",
    })),
    totalCents: null,
    totalDollars: null,
    incomplete: false,
    unknownModels: [],
    helpersCounted: 0,
    totalText,
  });

  try {
    const root = pickRun(run);
    if (!root) return emptyResult("could not read", "could not read");
    const book = prices === undefined || prices === null ? null : parseBook(prices);
    if (prices !== undefined && prices !== null && !book) {
      return emptyResult("could not read", "could not read");
    }
    const runName = cleanName(root.name ?? root.id, "run");
    const priceDate = book?.date ?? null;

    const fresh = emptyAcc();
    const cached = emptyAcc();
    const output = emptyAcc();
    const helpers = emptyAcc();
    const unknownModels = new Set<string>();
    const seenIds = new Set<string>();
    let helpersCounted = 0;
    let unreadable = root.unreadable === true;
    if (root.id) seenIds.add(root.id);

    const applySelf = (u: RunUsage) => {
      if (!hasAnyNumbers(u)) return;
      const model = u.model ? cleanName(u.model, "") : "";
      const rate = model ? priceFor(book, u.model!) : null;
      const markUnknown = () => {
        unknownModels.add(model || "unnamed model");
      };
      if (u.freshInputTokens !== undefined) {
        fresh.hasTokens = true;
        fresh.tokens += u.freshInputTokens;
        if (rate) {
          fresh.hasPriced = true;
          fresh.cents += centsFor(u.freshInputTokens, rate.freshInputPerMillion);
        } else if (u.freshInputTokens > 0) {
          fresh.unknownPrice = true;
          markUnknown();
        }
      }
      if (u.cachedInputTokens !== undefined) {
        cached.hasTokens = true;
        cached.tokens += u.cachedInputTokens;
        if (rate) {
          cached.hasPriced = true;
          cached.cents += centsFor(u.cachedInputTokens, rate.cachedInputPerMillion);
        } else if (u.cachedInputTokens > 0) {
          cached.unknownPrice = true;
          markUnknown();
        }
      }
      if (u.outputTokens !== undefined) {
        output.hasTokens = true;
        output.tokens += u.outputTokens;
        if (rate) {
          output.hasPriced = true;
          output.cents += centsFor(u.outputTokens, rate.outputPerMillion);
        } else if (u.outputTokens > 0) {
          output.unknownPrice = true;
          markUnknown();
        }
      }
    };

    const visitHelper = (raw: unknown) => {
      const h = pickRun(raw);
      if (!h) { unreadable = true; return; }
      if (h.unreadable) unreadable = true;
      if (h.id) {
        if (seenIds.has(h.id)) return;
        seenIds.add(h.id);
      }
      if (hasAnyNumbers(h)) {
        helpersCounted++;
        const totalHelperTokens = (h.freshInputTokens ?? 0) + (h.cachedInputTokens ?? 0) + (h.outputTokens ?? 0);
        helpers.hasTokens = true;
        helpers.tokens += totalHelperTokens;
        const model = h.model ? cleanName(h.model, "") : "";
        const rate = model ? priceFor(book, h.model!) : null;
        if (rate) {
          let c = 0;
          if (h.freshInputTokens !== undefined) c += centsFor(h.freshInputTokens, rate.freshInputPerMillion);
          if (h.cachedInputTokens !== undefined) c += centsFor(h.cachedInputTokens, rate.cachedInputPerMillion);
          if (h.outputTokens !== undefined) c += centsFor(h.outputTokens, rate.outputPerMillion);
          helpers.hasPriced = true;
          helpers.cents += c;
        } else if (totalHelperTokens > 0) {
          helpers.unknownPrice = true;
          unknownModels.add(model || "unnamed model");
        }
      }
      if (h.helpers) {
        for (const child of h.helpers) visitHelper(child);
      }
    };

    applySelf(root);
    if (root.helpers) {
      for (const h of root.helpers) visitHelper(h);
    }

    const anyNumbers = fresh.hasTokens || cached.hasTokens || output.hasTokens || helpers.hasTokens;
    if (!anyNumbers && unreadable) return { ...emptyResult("could not read", "could not read"), runName, priceDate };
    if (!anyNumbers) {
      return { ...emptyResult("not on record", "not on record"), runName, priceDate };
    }

    const parts: CostPart[] = [
      buildPart("freshInput", fresh),
      buildPart("cachedInput", cached),
      buildPart("output", output),
      buildPart("helpers", helpers),
    ];
    const incomplete = unreadable || fresh.unknownPrice || cached.unknownPrice || output.unknownPrice || helpers.unknownPrice;

    let totalCents = 0;
    let anyPriced = false;
    for (const p of parts) {
      if (p.cents !== null) {
        totalCents += p.cents;
        anyPriced = true;
      }
    }
    const finalCents = anyPriced ? totalCents : null;
    const totalDollars = finalCents === null ? null : finalCents / 100;
    let totalText: string;
    if (finalCents === null) totalText = "price not known";
    else if (incomplete) totalText = "at least " + money(finalCents);
    else totalText = money(finalCents);

    return {
      status: "ok",
      runName,
      priceDate,
      parts,
      totalCents: finalCents,
      totalDollars,
      incomplete,
      unknownModels: [...unknownModels].sort(),
      helpersCounted,
      totalText,
    };
  } catch {
    return emptyResult("could not read", "could not read");
  }
}

/** At most five lines for a phone. Biggest part first. */
export function splitText(split: CostSplit | null | undefined): string {
  if (!isRecord(split) || typeof split.status !== "string") return "could not read";
  if (split.status === "could not read") return "could not read";
  if (split.status === "not on record") return "Run cost: not on record";
  if (split.status === "nothing found") return "Run cost: nothing found";

  const dateSuffix = split.priceDate ? " (prices " + cleanName(split.priceDate, "") + ")" : "";
  const header = cleanName(split.runName, "run") + ": " + (/^(?:at least )?\$\d+\.\d\d$/.test(split.totalText) ? split.totalText : cleanName(split.totalText, "not on record")) + dateSuffix;

  const parts = Array.isArray(split.parts) ? [...split.parts] : [];
  parts.sort((a, b) => {
    const ca = a && typeof a.cents === "number" ? a.cents : -1;
    const cb = b && typeof b.cents === "number" ? b.cents : -1;
    if (cb !== ca) return cb - ca;
    const ta = a && typeof a.tokens === "number" ? a.tokens : -1;
    const tb = b && typeof b.tokens === "number" ? b.tokens : -1;
    return tb - ta;
  });

  const lines = [header];
  for (const p of parts) {
    if (lines.length >= 5) break;
    if (!isRecord(p)) continue;
    const label = cleanName(p.label, "Part");
    if (p.status === "not on record" || p.status === "nothing found") continue;
    const tokens = typeof p.tokens === "number" ? p.tokens.toLocaleString("en-US") + " tok" : "no tokens";
    if (p.status === "price not known" && p.cents === null) {
      lines.push(label + ": price not known (" + tokens + ")");
    } else if (typeof p.cents === "number") {
      const note = p.status === "price not known" ? " (partial)" : "";
      lines.push(label + ": " + (p.cents === 0 && Number(p.tokens) > 0 && p.dollars === 0 ? "under $0.01" : money(p.cents)) + note + " (" + tokens + ")");
    }
  }
  return lines.slice(0, 5).join("\n");
}

// ── The ledger (runway 158, part 2) ──────────────────────────────────────────
// One row per model call Harbor's own agents make. Counts only: no prompt, no answer, no title. Every value is a
// number or a pick from a fixed list; a card id and a model name must match a strict pattern or they are dropped.
// A count nobody reported is NULL ("not on record"), never 0. Kept 30 days. Everything here is best-effort: a failure
// returns false / a plain sentence and never reaches the message, build or post that sits beside it.

export interface CostSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}
/** What a call leaves behind. Counts as the provider reported them; null = not reported. */
export interface CallNote {
  model?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  cachedIn?: number | null;
  card?: string | null;
  /** Set when the call worked on a private Space's card: its cost is told only in that Space. */
  space?: string | null;
}
export const COST_AGENTS = ["intake", "sprint", "spec", "lld"] as const;
export const COST_KEEP_MS = 30 * 86_400_000;
export const WEEK_MS = 7 * 86_400_000;
/** Builds on these plans have no dollar figure on record. */
export const PLAN_ENGINES = ["claude", "grok", "gemini", "antigravity"] as const;
export const PLAN_WORDS = "on a plan, no price on record";
/** When the Workers AI prices in `models.ts` were read (its comment: Cloudflare pricing page, Oct 2026). */
export const PRICE_DATE = "Oct 2026";
const LINES_MAX = 12;

const MODEL_RE = /^[A-Za-z0-9@._:/-]{1,80}$/;
const CARD_RE = /^[A-Za-z0-9._#/-]{1,64}$/;
const SPACE_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Plain, serialisable note of a call, from a reply that carries token counts. Holds no text. */
export function callNote(done: { model?: unknown; tokensIn?: unknown; tokensOut?: unknown; cachedIn?: unknown } | null | undefined, card?: string | null, space?: string | null): CallNote {
  const n = (v: unknown): number | null => (typeof v === "number" ? readTokens(v) : null);
  return { model: typeof done?.model === "string" ? done.model : null, tokensIn: n(done?.tokensIn), tokensOut: n(done?.tokensOut), cachedIn: n(done?.cachedIn), card: card ?? null, space: space ?? null };
}

/** The price book for Workers AI: [input, output] per million. Cached input is priced as fresh (no discount is on record). */
export function bookFrom(prices: Record<string, [number, number]>, date = PRICE_DATE): PriceBook {
  const models: Record<string, ModelPrice> = {};
  for (const k of Object.keys(prices)) {
    const [i, o] = prices[k];
    models[k] = { freshInputPerMillion: i, cachedInputPerMillion: i, outputPerMillion: o };
  }
  return { date, models };
}

export function ensureCostLedger(sql: CostSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS cost_calls (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, agent TEXT NOT NULL, model TEXT, card TEXT, fresh INTEGER, reused INTEGER, output INTEGER, space TEXT)");
  sql.exec("CREATE INDEX IF NOT EXISTS cost_calls_at ON cost_calls (at)");
}

/** Write one row. Returns false (and writes nothing) when it cannot; never throws. */
export function recordCall(sql: CostSql, agent: string, note: CallNote | null | undefined, now = Date.now()): boolean {
  try {
    if (!Number.isFinite(now) || !isRecord(note ?? null)) return false;
    const a = (COST_AGENTS as readonly string[]).includes(agent) ? agent : "other";
    const model = typeof note!.model === "string" && MODEL_RE.test(note!.model) ? note!.model : null;
    const card = typeof note!.card === "string" && CARD_RE.test(note!.card) ? note!.card.toLowerCase() : null;
    const space = typeof note!.space === "string" && SPACE_RE.test(note!.space) ? note!.space : note!.space ? "unreadable" : null; // a space we cannot name still keeps the row private
    const tin = typeof note!.tokensIn === "number" ? readTokens(note!.tokensIn) : null;
    const out = typeof note!.tokensOut === "number" ? readTokens(note!.tokensOut) : null;
    let reused = typeof note!.cachedIn === "number" ? readTokens(note!.cachedIn) : null;
    if (tin !== null && reused !== null && reused > tin) reused = null; // a reuse count bigger than the input is not a count we can trust
    const fresh = tin === null ? null : tin - (reused ?? 0); // reuse unknown: all input shows as fresh, and the reused line says "not on record"
    ensureCostLedger(sql);
    sql.exec("INSERT INTO cost_calls (at, agent, model, card, fresh, reused, output, space) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", Math.floor(now), a, model, card, fresh, reused, out, space);
    sql.exec("DELETE FROM cost_calls WHERE at < ?", now - COST_KEEP_MS);
    return true;
  } catch {
    return false;
  }
}

export type CostAsk = { kind: "week" } | { kind: "card"; target: string };

/** "cost this week" / "cost of <card>" / "cost of repo#12", after the agent's name is dropped. Anything else: null. */
export function costCommand(text: string): CostAsk | null {
  const t = String(text ?? "").replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  if (/^cost (?:of )?this week$/i.test(t)) return { kind: "week" };
  const m = /^cost of \[?([A-Za-z0-9._#/-]{1,64})\]?(?:#(\d{1,7}))?$/i.exec(t);
  if (!m) return null;
  const target = (m[2] ? `${m[1]}#${m[2]}` : m[1]).toLowerCase();
  if (!/[\d#-]/.test(target)) return null; // "cost of living" is a question for the agent, not a card
  return /^this week$/i.test(target) ? { kind: "week" } : { kind: "card", target };
}

interface Row { agent: string; model: string | null; card: string | null; fresh: number | null; reused: number | null; output: number | null; space: string | null }

function mergeSplits(name: string, splits: CostSplit[]): CostSplit {
  const parts: CostPart[] = PART_NAMES.map((part) => {
    const ps = splits.map((s) => s.parts.find((p) => p.part === part)!).filter((p) => p.tokens !== null);
    if (!ps.length) return { part, label: PART_LABELS[part], tokens: null, cents: null, dollars: null, status: "not on record" as const };
    const priced = ps.filter((p) => p.cents !== null);
    const cents = priced.length ? priced.reduce((n, p) => n + (p.cents as number), 0) : null;
    const unknown = ps.some((p) => p.status === "price not known");
    return { part, label: PART_LABELS[part], tokens: ps.reduce((n, p) => n + (p.tokens as number), 0), cents, dollars: cents === null ? null : cents / 100, status: unknown ? ("price not known" as const) : ("ok" as const) };
  });
  const priced = parts.filter((p) => p.cents !== null);
  const totalCents = priced.length ? priced.reduce((n, p) => n + (p.cents as number), 0) : null;
  const incomplete = splits.some((s) => s.incomplete);
  return {
    status: "ok", runName: name, priceDate: splits.find((s) => s.priceDate)?.priceDate ?? null, parts, totalCents,
    totalDollars: totalCents === null ? null : totalCents / 100, incomplete,
    unknownModels: [...new Set(splits.flatMap((s) => s.unknownModels))].sort(), helpersCounted: 0,
    totalText: totalCents === null ? "price not known" : (incomplete ? "at least " : "") + money(totalCents),
  };
}

/** The reply for either command, at most 12 lines. Never throws; "could not read" is not "nothing found". */
export function costReport(sql: CostSql, ask: CostAsk, book: PriceBook, ctx: { now?: number; spaceId?: string | null } = {}): string {
  try {
    const now = Number.isFinite(ctx.now) ? (ctx.now as number) : Date.now();
    const space = ctx.spaceId ?? null;
    const week = ask.kind === "week";
    const target = ask.kind === "card" ? ask.target : "";
    const label = week ? "this week" : cleanName(target, "that card");
    ensureCostLedger(sql);
    const all = sql.exec("SELECT agent, model, card, fresh, reused, output, space FROM cost_calls WHERE at >= ? AND at <= ?" + (week ? "" : " AND card = ?"), ...(week ? [now - WEEK_MS, now] : [now - COST_KEEP_MS, now, target])).toArray() as unknown as Row[];
    const hidden = all.filter((r) => r.space && (week || r.space !== space)).length;
    const rows = all.filter((r) => !r.space || (!week && r.space === space));
    const lines: string[] = [];
    // Builds on a plan: no price on record, never $0. From the attempt log, counts and agent names only.
    const plan = planBuilds(sql, ask, now);
    if (!rows.length) {
      if (hidden && week && !plan.lines.length) return "Cost this week: nothing found outside private Spaces, which are left out.";
      if (hidden && !plan.lines.length) return `Cost of ${label}: not shown here. It belongs to a private Space; ask in that Space.`;
      if (!plan.lines.length) return `Cost of ${label}: nothing found. No model call on record${week ? " this week" : ""}.`;
      return [`Cost of ${label}:`, ...plan.lines, ...(hidden ? ["Private Spaces are left out."] : [])].slice(0, LINES_MAX).join("\n");
    }
    const byModel = new Map<string, Row[]>();
    for (const r of rows) { const k = r.model ?? ""; byModel.set(k, [...(byModel.get(k) ?? []), r]); }
    const splits = [...byModel.entries()].map(([model, rs]) => {
      const sum = (f: (r: Row) => number | null): number | undefined => { const v = rs.map(f).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : undefined; };
      return splitCost({ name: label, ...(model ? { model } : {}), freshInputTokens: sum((r) => r.fresh), cachedInputTokens: sum((r) => r.reused), outputTokens: sum((r) => r.output) }, book);
    });
    const merged = mergeSplits(label, splits);
    const calls = rows.length;
    const noCounts = rows.filter((r) => r.fresh === null && r.output === null).length;
    const noReuse = rows.filter((r) => r.fresh !== null && r.reused === null).length;
    if (merged.parts.every((p) => p.status === "not on record")) {
      lines.push(`Cost of ${label}: not on record. ${calls} call${calls === 1 ? "" : "s"}, none with a token count.`);
    } else {
      lines.push(...splitText(merged).split("\n"));
      lines[0] = "Cost of " + lines[0];
      const re = merged.parts.find((p) => p.part === "cachedInput")!;
      if (re.tokens === null) lines.push("Reused input: not on record");
      else if (noReuse) lines.push(`Reused input: not on record for ${noReuse} of ${calls} calls`);
      if (noCounts && noCounts < calls) lines.push(`${noCounts} of ${calls} calls had no token count.`);
      lines.push(`${calls} call${calls === 1 ? "" : "s"}, by ${[...new Set(rows.map((r) => r.agent))].sort().join(", ")}.`);
    }
    lines.push(...plan.lines);
    if (hidden) lines.push("Private Spaces are left out.");
    return lines.slice(0, LINES_MAX).join("\n");
  } catch {
    return "Could not read the cost record. That is not the same as nothing found.";
  }
}

function planBuilds(sql: CostSql, ask: CostAsk, now: number): { lines: string[] } {
  try {
    let rows: Record<string, unknown>[];
    if (!sql.exec("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = 'attempts'").toArray().length) return { lines: [] }; // no table yet = no build on record, which is not a failed read
    if (ask.kind === "week") {
      rows = sql.exec("SELECT repo, issue, agent FROM attempts WHERE at >= ? AND at <= ?", now - WEEK_MS, now).toArray();
    } else {
      const m = /^(.*)#(\d{1,7})$/.exec(ask.target);
      if (!m) return { lines: [] };
      rows = sql.exec("SELECT repo, issue, agent FROM attempts WHERE issue = ?", Number(m[2])).toArray().filter((r) => !m[1] || String(r.repo).toLowerCase().split("/").pop() === m[1] || String(r.repo).toLowerCase() === m[1]);
    }
    if (!rows.length) return { lines: [] };
    rows = rows.filter((r) => !privateTask(sql, String(r.repo), Number(r.issue))); // a private task's build is never counted here
    const by = new Map<string, number>();
    for (const r of rows) { const a = String(r.agent ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "").slice(0, 24); if ((PLAN_ENGINES as readonly string[]).includes(a)) by.set(a, (by.get(a) ?? 0) + 1); }
    if (!by.size) return { lines: [] };
    return { lines: [`Builds: ${[...by.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([a, n]) => `${a} ${n}`).join(", ")}: ${PLAN_WORDS}`] };
  } catch {
    return { lines: ["Builds: could not read the attempt record. That is not the same as none."] };
  }
}
