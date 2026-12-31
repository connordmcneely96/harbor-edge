// Dollars per build that passed (runway 202, part 1, #347).
//
// costPerPass(runs) groups runs by agent and kind of work. For each group it adds the recorded
// dollar cost of every try, failed and dropped tries included, and divides by the builds that
// were merged. Runs on a plan have no price: they are "on the plan" with a run count, never $0.
// A run with no recorded cost is "cost not recorded" and is counted, never treated as zero.
// Under five merged builds the row says "too few to compare". With no merged build it says
// "none passed" and what was spent. It never divides by zero and never shows Infinity.
// costLines(...) gives one line per agent, money with two decimals and a dollar sign, highest total first.
// Pure code. No network, no model, no clock, no storage. The Bridge reads costView() (part 2).

export interface CostRun {
  agent?: unknown;
  kind?: unknown;
  /** Dollars recorded for this try. Missing, null or unreadable means "cost not recorded". */
  cost?: unknown;
  usd?: unknown;
  /** True, or billing "subscription" / "plan", means the run was on a plan and has no price. */
  plan?: unknown;
  billing?: unknown;
  /** True when this try's build was merged. outcome "merged" or "worked" means the same. */
  merged?: unknown;
  outcome?: unknown;
  /** Build id. Tries that share one are one build. */
  build?: unknown;
  task?: unknown;
}

export interface PassRow {
  agent: string;
  kind: string;
  tries: number;
  merged: number;
  pricedMerged: number;
  spent: number | null;
  perPass: number | null;
  pricedRuns: number;
  planRuns: number;
  unrecorded: number;
  few: boolean;
  nonePassed: boolean;
  text: string;
}

export const FEW = 5;
export const UNKNOWN = "unknown";

const PLAN_WORDS = new Set(["subscription", "plan", "on the plan", "on-the-plan"]);
const MERGED_WORDS = new Set(["merged", "worked", "passed"]);

/** One short name: letters, digits, space, dash, underscore and dot. Odd characters are dropped. */
export function plainName(s: unknown): string {
  const t = String(s ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "")
    .replace(/[^\p{L}\p{N} ._\-]+/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  return t || UNKNOWN;
}

const truthy = (v: unknown): boolean => v === true || v === 1 || v === "true" || v === "yes";

function isPlan(r: CostRun): boolean {
  if (truthy(r.plan)) return true;
  const b = String(r.billing ?? "").trim().toLowerCase();
  return PLAN_WORDS.has(b);
}

function isMerged(r: CostRun): boolean {
  if (truthy(r.merged)) return true;
  if (r.merged === false || r.merged === 0) return false;
  return MERGED_WORDS.has(String(r.outcome ?? "").trim().toLowerCase());
}

/** Recorded dollars, or null when the cost is not on record. A recorded 0 stays 0. */
function recordedCost(r: CostRun): number | null {
  const raw = r.cost !== undefined ? r.cost : r.usd;
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "string") {
    const t = raw.trim().replace(/^\$/, "").replace(/,/g, "");
    if (!/^\d+(?:\.\d+)?$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
  return raw;
}

function buildKey(r: CostRun, i: number): string {
  const id = r.build ?? r.task;
  if (id === undefined || id === null || id === "") return "try:" + i;
  return "id:" + String(id);
}

/** Not rounded here: a hundred runs at $0.004 cost 40 cents, not nothing. */
const cents = (n: number): number => n * 100;
const money = (n: number): string => "$" + (Math.round(n * 100) / 100).toFixed(2);

interface Bucket {
  agent: string;
  kind: string;
  tries: number;
  pricedRuns: number;
  planRuns: number;
  unrecorded: number;
  spentCents: number;
  hasPriced: boolean;
  merged: Set<string>;
  pricedMerged: Set<string>;
}

function rowsOf(runs: unknown): CostRun[] {
  if (!Array.isArray(runs)) return [];
  return runs.filter((r) => r && typeof r === "object") as CostRun[];
}

/** Per agent and kind of work. */
export function costPerPass(runs: unknown): PassRow[] {
  const buckets = new Map<string, Bucket>();
  const list = rowsOf(runs);
  list.forEach((r, i) => {
    const agent = plainName(r.agent);
    const kind = plainName(r.kind);
    const key = agent + "\0" + kind;
    let b = buckets.get(key);
    if (!b) {
      b = { agent, kind, tries: 0, pricedRuns: 0, planRuns: 0, unrecorded: 0, spentCents: 0, hasPriced: false, merged: new Set(), pricedMerged: new Set() };
      buckets.set(key, b);
    }
    b.tries++;
    const id = buildKey(r, i);
    const merged = isMerged(r);
    if (isPlan(r)) {
      b.planRuns++;
      if (merged) b.merged.add(id);
      return;
    }
    const cost = recordedCost(r);
    if (cost === null) b.unrecorded++;
    else { b.pricedRuns++; b.spentCents += cents(cost); b.hasPriced = true; }
    if (merged) {
      b.merged.add(id);
      if (cost !== null) b.pricedMerged.add(id);
    }
  });

  const out: PassRow[] = [];
  for (const b of buckets.values()) {
    const merged = b.merged.size;
    const pricedMerged = b.pricedMerged.size;
    const spent = b.hasPriced ? b.spentCents / 100 : null;
    // Denominator is the merged builds that carry a price when the group is mixed with plan runs,
    // otherwise every merged build. Unrecorded runs stay in the count and are never a zero cost.
    const denom = b.planRuns > 0 && b.pricedRuns + b.unrecorded > 0 ? pricedMerged : merged;
    const nonePassed = merged === 0;
    let perPass: number | null = null;
    if (!nonePassed && denom > 0 && spent !== null) {
      const v = spent / denom;
      perPass = Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
    }
    const few = merged > 0 && merged < FEW;
    const row: PassRow = {
      agent: b.agent, kind: b.kind, tries: b.tries, merged, pricedMerged,
      spent, perPass, pricedRuns: b.pricedRuns, planRuns: b.planRuns, unrecorded: b.unrecorded,
      few, nonePassed, text: "",
    };
    row.text = describe(row);
    out.push(row);
  }
  out.sort((a, b) => a.agent.localeCompare(b.agent) || a.kind.localeCompare(b.kind));
  return out;
}

function describe(r: PassRow): string {
  const parts: string[] = [];
  const hasMoneySide = r.pricedRuns > 0 || r.unrecorded > 0;
  if (r.nonePassed) {
    parts.push("none passed");
    if (r.spent !== null) parts.push(money(r.spent) + " spent");
  } else if (r.perPass !== null) {
    // Fault fixed (part 2): with unrecorded runs the spend is only what was recorded, so the rate is a floor.
    parts.push((r.unrecorded > 0 ? "at least " : "") + money(r.perPass) + " per build that passed");
  } else if (hasMoneySide && r.spent !== null) {
    // Priced tries, but no priced build was merged. Plan merges are shown apart, so this is not a rate.
    parts.push(money(r.spent) + " spent, no priced build passed");
  }
  if (r.planRuns > 0) parts.push("on the plan, " + r.planRuns + (r.planRuns === 1 ? " run" : " runs"));
  if (r.unrecorded > 0) parts.push(r.unrecorded + (r.unrecorded === 1 ? " run" : " runs") + " cost not recorded");
  if (r.few) parts.push("too few to compare");
  return parts.join(" · ");
}

function isRow(v: unknown): v is PassRow {
  return !!v && typeof v === "object" && "agent" in (v as object) && "kind" in (v as object) && "tries" in (v as object) && "text" in (v as object);
}

/** One line per agent. Highest recorded total first. Plan-only agents follow, and never show $0. */
export function costLines(input: unknown): string[] {
  const rows: PassRow[] = Array.isArray(input) && input.length > 0 && input.every(isRow)
    ? (input as PassRow[])
    : costPerPass(input);
  const by = new Map<string, { agent: string; spent: number; hasSpent: boolean; planRuns: number; bits: string[] }>();
  for (const r of rows) {
    let a = by.get(r.agent);
    if (!a) { a = { agent: r.agent, spent: 0, hasSpent: false, planRuns: 0, bits: [] }; by.set(r.agent, a); }
    if (r.spent !== null) { a.spent += r.spent; a.hasSpent = true; }
    a.planRuns += r.planRuns;
    a.bits.push(r.kind + ": " + r.text);
  }
  const agents = [...by.values()];
  agents.sort((x, y) => {
    if (x.hasSpent !== y.hasSpent) return x.hasSpent ? -1 : 1;
    if (x.hasSpent && y.hasSpent && y.spent !== x.spent) return y.spent - x.spent;
    return x.agent.localeCompare(y.agent);
  });
  return agents.map((a) => a.agent + " · " + a.bits.join("; "));
}

export type CostState = "few" | "plan" | "price" | "atleast" | "unrecorded";
export interface CostView { agent: string; passed: number; state: CostState; perPass: number | null; text: string }

/** One short line per engine for the Bridge: engine, passed, and cost per pass, "at least" or "on the plan". Under five passed is "too few". */
export function costView(runs: unknown): CostView[] {
  const list = rowsOf(runs).map((r) => ({ ...r, kind: "build" }));
  return costPerPass(list).map((r) => {
    const money_ = r.pricedRuns > 0 || r.unrecorded > 0;
    let state: CostState, text: string;
    if (r.planRuns > 0 && !money_) { state = "plan"; text = "on the plan"; }
    else if (r.merged < FEW) { state = "few"; text = "too few"; }
    else if (r.perPass === null) { state = "unrecorded"; text = "cost not recorded"; }
    else if (r.unrecorded > 0) { state = "atleast"; text = "at least " + money(r.perPass); }
    else { state = "price"; text = money(r.perPass); }
    return { agent: r.agent, passed: r.merged, state, perPass: state === "atleast" || state === "price" ? r.perPass : null, text };
  });
}
