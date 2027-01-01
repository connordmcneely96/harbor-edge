// Runway 196 (part 1): short, dated list of models worth testing, with free ones first and every claim marked.
// Pure code: no network, no model, no clock (caller passes `now` in ms), no real prices, no secrets.

export const DAY_MS = 86_400_000;
export const MAX_PRICE_AGE_MS = 30 * DAY_MS;
export const MAX_WORTH_A_TEST = 3;

export type ClaimSource = "maker" | "someone else" | "our own test";

export interface FreeLimits {
  requestsPerDay?: number;
  tokensPerDay?: number;
  requestsUsedToday?: number;
  tokensUsedToday?: number;
}

export interface ModelWatchRecord {
  /** Model identifier (same role as `model` in free-pool.ts / models.ts). */
  model: string;
  maker: string;
  whatFor: string;
  /** Made-up/caller-supplied USD per 1M tokens. Never hardcoded in this module. */
  priceInPerMillion: number | null;
  priceOutPerMillion: number | null;
  freeLimits?: FreeLimits | null;
  /** True/false only when explicitly known; anything else treated as unknown (unsafe for private text). */
  trainsOnPrompts: boolean | "unknown";
  /** Timestamp (ms) when price/limits were last read. */
  readAt: number | null;
  /** Link to the source page. */
  source: string;
  /** Who made the claim: maker, someone else, or our own test. */
  whoSaysSo: ClaimSource;
  /** Optional score/benchmark claim for testing consideration. */
  note?: string;
}

export interface TestPick {
  model: string;
  maker: string;
  reason: string;
  freeAvailable: boolean;
  whoSaysSo: ClaimSource;
  source: string;
  switchAllowed: false;
}

export type WorthATestResult =
  | { status: "ok"; picks: TestPick[] }
  | { status: "none on record" | "could not read" | "nothing new" | "all need checking again"; picks: [] };

export interface StaleEntry {
  model: string;
  status: "check again";
  reason: string;
}

export interface BackupChainReport {
  status: "ok" | "issues" | "none on record" | "could not read";
  /** Original chain, never added to, swapped, or reordered. */
  chain: string[];
  issues: Array<{ model: string; reason: string }>;
}

export interface TokenUse {
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export type CostResult =
  | { status: "ok"; totalCost: number; inputCost: number; outputCost: number }
  | { status: "not logged" | "check again" | "could not read"; reason: string };

function clean(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function isFiniteNonNeg(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

export function isStale(model: ModelWatchRecord, now: number): boolean {
  if (!Number.isFinite(now)) return true;
  if (model.readAt === null || !Number.isFinite(model.readAt)) return true;
  return now - model.readAt > MAX_PRICE_AGE_MS || model.readAt > now + DAY_MS; // a date that has not come yet is a mistake, not a fresh price
}

/**
 * True only when both prices are explicitly 0 AND free limits (if present) are not yet reached.
 * A free model with its limit reached is NOT "free".
 */
export function isFreeNow(model: ModelWatchRecord): boolean {
  if (model.priceInPerMillion !== 0 || model.priceOutPerMillion !== 0) return false;
  const lim = model.freeLimits;
  if (!lim) return true;
  if (isFiniteNonNeg(lim.requestsPerDay) && isFiniteNonNeg(lim.requestsUsedToday)) {
    if (lim.requestsUsedToday >= lim.requestsPerDay) return false;
  }
  if (isFiniteNonNeg(lim.tokensPerDay) && isFiniteNonNeg(lim.tokensUsedToday)) {
    if (lim.tokensUsedToday >= lim.tokensPerDay) return false;
  }
  return true;
}

/**
 * Return entries whose price or limit is older than 30 days (or undated) as "check again".
 * Stale entries are never used in a sum.
 */
export function stale(
  models: readonly ModelWatchRecord[] | null | undefined,
  now: number,
): StaleEntry[] | null {
  if (!Array.isArray(models) || !Number.isFinite(now)) return null; // could not read: not the same as "all fresh"
  const out: StaleEntry[] = [];
  for (const m of models) {
    if (!m || typeof m !== "object") continue;
    if (m.readAt === null || !Number.isFinite(m.readAt)) {
      out.push({ model: clean(m.model) || "unknown", status: "check again", reason: "no read date on record." });
    } else if (m.readAt > now + DAY_MS) {
      out.push({ model: clean(m.model) || "unknown", status: "check again", reason: "its read date has not come yet." });
    } else if (now - m.readAt > MAX_PRICE_AGE_MS) {
      const days = Math.floor((now - m.readAt) / DAY_MS);
      out.push({ model: clean(m.model) || "unknown", status: "check again", reason: `price/limit is ${days} days old (> 30 days).` });
    }
  }
  return out;
}

/**
 * Pick at most 3 models worth testing this week, free ones first.
 * A maker's own score is only ever a reason to test, never a reason to switch.
 */
export function worthATest(
  models: readonly ModelWatchRecord[] | null | undefined,
  current: readonly string[] | null | undefined,
  now: number,
): WorthATestResult {
  if (!Array.isArray(models) || !Number.isFinite(now)) {
    return { status: "could not read", picks: [] };
  }
  if (models.length === 0) {
    return { status: "none on record", picks: [] };
  }

  const currentSet = new Set(Array.isArray(current) ? current.map((c) => clean(c).toLowerCase()) : []);
  const readable = models.filter((m) => m && typeof m === "object" && clean(m.model));
  const fresh = readable.filter((m) => !currentSet.has(clean(m.model).toLowerCase()));
  const candidates = fresh.filter((m) => !isStale(m, now));

  // Four different answers: nothing readable, nothing we don't use already, only old prices, or a list.
  if (candidates.length === 0) return { status: !readable.length ? "could not read" : !fresh.length ? "nothing new" : "all need checking again", picks: [] };

  const rankSource = (s: ClaimSource): number => (s === "our own test" ? 0 : s === "someone else" ? 1 : 2);

  candidates.sort((a, b) => {
    const aFree = isFreeNow(a) ? 0 : 1;
    const bFree = isFreeNow(b) ? 0 : 1;
    if (aFree !== bFree) return aFree - bFree;
    const sr = rankSource(a.whoSaysSo) - rankSource(b.whoSaysSo);
    if (sr !== 0) return sr;
    return clean(a.model).localeCompare(clean(b.model));
  });

  const picks: TestPick[] = candidates.slice(0, MAX_WORTH_A_TEST).map((m) => {
    const freeAvailable = isFreeNow(m);
    let reason: string;
    if (m.whoSaysSo === "maker") {
      reason = `${freeAvailable ? "Free now; " : ""}maker's own claim only — reason to test, never to switch.`;
    } else if (m.whoSaysSo === "our own test") {
      reason = `${freeAvailable ? "Free now; " : ""}backed by our own test.`;
    } else {
      reason = `${freeAvailable ? "Free now; " : ""}reported by someone else — worth a test.`;
    }
    if (m.trainsOnPrompts !== false) reason += m.trainsOnPrompts === true ? " It may train on our text: public text only." : " Whether it trains on our text is not on record: public text only.";
    return {
      model: clean(m.model),
      maker: clean(m.maker) || "not on record",
      reason,
      freeAvailable,
      whoSaysSo: m.whoSaysSo,
      source: clean(m.source) || "not on record",
      switchAllowed: false,
    };
  });

  return { status: "ok", picks };
}

/**
 * Check a backup chain set by a person. Never adds, swaps, or reorders entries.
 * Names paid models, models that may train on our text (or unknown), and missing models.
 */
export function backupChain(
  chain: readonly string[] | null | undefined,
  models: readonly ModelWatchRecord[] | null | undefined,
): BackupChainReport {
  if (!Array.isArray(chain) || !Array.isArray(models)) {
    return { status: "could not read", chain: [], issues: [] };
  }
  if (chain.length === 0) {
    return { status: "none on record", chain: [], issues: [] };
  }

  const byId = new Map<string, ModelWatchRecord>();
  for (const m of models) {
    if (m && typeof m === "object" && clean(m.model)) {
      byId.set(clean(m.model).toLowerCase(), m);
    }
  }

  const original = chain.map((c) => (typeof c === "string" ? c : ""));
  const issues: Array<{ model: string; reason: string }> = [];

  for (const name of original) {
    const key = clean(name).toLowerCase();
    const rec = byId.get(key);
    if (!rec) {
      issues.push({ model: name, reason: "missing from model list." });
      continue;
    }
    if (rec.priceInPerMillion === null || rec.priceOutPerMillion === null) {
      issues.push({ model: rec.model, reason: "price not on record." });
    } else if (rec.priceInPerMillion > 0 || rec.priceOutPerMillion > 0) {
      issues.push({ model: rec.model, reason: "paid model." });
    } else if (!isFreeNow(rec)) {
      issues.push({ model: rec.model, reason: "free limit reached (not free right now)." });
    }
    if (rec.trainsOnPrompts === true) {
      issues.push({ model: rec.model, reason: "may train on our text." });
    } else if (rec.trainsOnPrompts !== false) {
      issues.push({ model: rec.model, reason: "training policy not on record." });
    }
  }

  return {
    status: issues.length > 0 ? "issues" : "ok",
    chain: original,
    issues,
  };
}

/**
 * Compute cost strictly from real token counts and a fresh (< 30d) price record.
 * Missing counts return "not logged". Stale prices return "check again" and no cost.
 */
export function costOf(
  use: TokenUse | null | undefined,
  model: ModelWatchRecord | null | undefined,
  now: number,
): CostResult {
  if (!use || typeof use !== "object" || !model || typeof model !== "object") {
    return { status: "could not read", reason: "could not read usage or model record." };
  }
  if (!isFiniteNonNeg(use.inputTokens) || !isFiniteNonNeg(use.outputTokens)) {
    return { status: "not logged", reason: "real token counts are missing." };
  }
  if (isStale(model, now)) {
    return { status: "check again", reason: "price is older than 30 days or undated." };
  }
  if (!isFiniteNonNeg(model.priceInPerMillion) || !isFiniteNonNeg(model.priceOutPerMillion)) {
    return { status: "check again", reason: "model price is not on record." };
  }
  const inputCost = (use.inputTokens / 1_000_000) * model.priceInPerMillion;
  const outputCost = (use.outputTokens / 1_000_000) * model.priceOutPerMillion;
  return {
    status: "ok",
    inputCost,
    outputCost,
    totalCost: inputCost + outputCost,
  };
}
