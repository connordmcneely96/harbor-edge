// What a run cost, split into its parts (runway 158, part 1, #420).
// Pure code: no network, no model, no storage, no clock read.
// The caller passes prices and dates in.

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
