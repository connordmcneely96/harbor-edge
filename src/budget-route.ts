// Sort the request, then pick the cheapest model that can do it (runway 182, part 1).
// Pure code: no network, no model, no storage, no clock read. The caller passes prices, budgets and the time in.
// Nothing in Harbor calls this yet.

export type Kind = "easy" | "normal" | "hard";
export type Risk = "low" | "normal" | "high";
export const KINDS: readonly Kind[] = ["easy", "normal", "hard"];
/** Three different answers, never mixed up and never turned into 0. */
export type Answer = "ok" | "could not read" | "not on record" | "nothing found";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const nonNeg = (n: unknown): n is number => num(n) && n >= 0;

// ---------- classify ----------

export interface ClassifyRequest { text?: unknown; steps?: number; code?: boolean; risk?: Risk }
export interface ClassifyRules {
  /** At most this many characters (and steps) can be easy. */
  easyMaxChars: number;
  easyMaxSteps: number;
  /** This many characters, or steps, is hard. */
  hardMinChars: number;
  hardMinSteps: number;
  /** Code is never easier than this (default normal). */
  codeMinKind?: Kind;
}
export interface Classified { status: Answer; kind: Kind | null; risk: Risk | null; rule: string }

export function classify(request: ClassifyRequest, rules: ClassifyRules): Classified {
  const bad = (rule: string): Classified => ({ status: "could not read", kind: null, risk: null, rule });
  if (!request || typeof request !== "object") return bad("request unreadable");
  if (!rules || ![rules.easyMaxChars, rules.easyMaxSteps, rules.hardMinChars, rules.hardMinSteps].every(nonNeg)) return bad("rules unreadable");
  if (rules.codeMinKind !== undefined && !KINDS.includes(rules.codeMinKind)) return bad("rules unreadable");
  if (typeof request.text !== "string") return bad("text unreadable");
  const risk = request.risk ?? "normal";
  if (risk !== "low" && risk !== "normal" && risk !== "high") return bad("risk unreadable");
  if (request.steps !== undefined && !nonNeg(request.steps)) return bad("steps unreadable");
  if (request.text.trim() === "") return { status: "nothing found", kind: null, risk, rule: "empty request" };
  const done = (kind: Kind, rule: string): Classified => ({ status: "ok", kind, risk, rule });
  const chars = [...request.text].length;
  if (risk === "high") return done("hard", "risk is high");
  if (request.steps !== undefined && request.steps >= rules.hardMinSteps) return done("hard", `steps ${request.steps} >= ${rules.hardMinSteps}`);
  if (chars >= rules.hardMinChars) return done("hard", `length ${chars} >= ${rules.hardMinChars}`);
  if (request.code === true) {
    const floor = rules.codeMinKind ?? "normal";
    return done(floor, `has code, at least ${floor}`);
  }
  if (request.steps === undefined) return done("normal", "steps not on record, so not easy");
  if (chars <= rules.easyMaxChars && request.steps <= rules.easyMaxSteps) return done("easy", `length ${chars} <= ${rules.easyMaxChars} and steps ${request.steps} <= ${rules.easyMaxSteps}`);
  return done("normal", "between the easy and hard rules");
}

// ---------- route ----------

export interface ModelEntry {
  id: string;
  /** Kinds this model may serve. Missing or empty = none. */
  kinds?: Kind[];
  /** Agents allowed to use it. Missing = every agent; empty = none. */
  agents?: string[];
  /** true = may train on what it is sent. Missing = not known = treated as may train. */
  mayTrain?: boolean;
  /** Price per million tokens in USD, with the date it was read. Missing or unreadable = no price. */
  price?: { perMillion: number; date: string };
}

export interface Granted { requestId: string; model: string; cents: number }
export interface Budget {
  agent: string;
  /** ms epoch of the start of the week this budget covers; it covers [weekStart, weekStart + 7 days). */
  weekStart: number;
  limitCents: number;
  /** Missing = not on record, never 0. */
  spentCents?: number;
  /** Bumped on every applied grant; a decision made on an older version is refused. */
  version: number;
  granted: Granted[];
  /** Who can raise it, said when it stops. */
  raisers: string[];
}

export interface RouteOptions {
  data: "private" | "public";
  risk?: Risk;
  estimateCents?: number;
  requestId: string;
  /** ms epoch. */
  now: number;
  /** Prices older than this many days are not used. Exactly this old is still used. */
  maxPriceAgeDays?: number;
}

export interface Decision {
  status: "ok" | "stop" | "refused";
  answer: Answer;
  kind: Kind;
  agent: string;
  requestId: string;
  model: string | null;
  why: string;
  steppedDown: boolean;
  risk: Risk;
  percentUsed: number | null;
  leftCents: number | null;
  raisers: string[];
  priceDate: string | null;
  estimateCents: number | null;
  budgetVersion: number | null;
}

const lower = (k: Kind): Kind | null => (k === "hard" ? "normal" : k === "normal" ? "easy" : null);

function priceOf(m: ModelEntry, now: number, maxAgeDays?: number): { perMillion: number; date: string } | null {
  const p = m.price;
  if (!p || !nonNeg(p.perMillion) || typeof p.date !== "string") return null;
  const t = Date.parse(p.date);
  if (!Number.isFinite(t) || t > now) return null;
  if (maxAgeDays !== undefined && (!nonNeg(maxAgeDays) || now - t > maxAgeDays * DAY_MS)) return null;
  return { perMillion: p.perMillion, date: p.date };
}

function cheapest(models: ModelEntry[], kind: Kind, agent: string, o: RouteOptions): { model: ModelEntry; price: { perMillion: number; date: string } } | { none: "allowed" | "priced" } {
  const allowed = models.filter(m => m && typeof m.id === "string" && m.id !== "" &&
    Array.isArray(m.kinds) && m.kinds.includes(kind) &&
    (m.agents === undefined || (Array.isArray(m.agents) && m.agents.includes(agent))) &&
    (o.data === "public" || m.mayTrain === false));
  if (allowed.length === 0) return { none: "allowed" };
  const priced = allowed.map(model => ({ model, price: priceOf(model, o.now, o.maxPriceAgeDays) }))
    .filter((x): x is { model: ModelEntry; price: { perMillion: number; date: string } } => x.price !== null);
  if (priced.length === 0) return { none: "priced" };
  priced.sort((a, b) => a.price.perMillion - b.price.perMillion || (a.model.id < b.model.id ? -1 : a.model.id > b.model.id ? 1 : 0));
  return priced[0];
}

export function route(kind: Kind, agent: string, budget: Budget, models: ModelEntry[], opts: RouteOptions): Decision {
  const risk: Risk = opts?.risk ?? "normal";
  const base: Decision = {
    status: "stop", answer: "could not read", kind, agent, requestId: String(opts?.requestId ?? ""), model: null, why: "", steppedDown: false,
    risk, percentUsed: null, leftCents: null, raisers: Array.isArray(budget?.raisers) ? [...budget.raisers] : [], priceDate: null,
    estimateCents: null, budgetVersion: num(budget?.version) ? budget.version : null,
  };
  const stop = (answer: Answer, why: string, extra: Partial<Decision> = {}): Decision => ({ ...base, answer, why, ...extra });
  if (!KINDS.includes(kind)) return stop("could not read", "kind unreadable");
  if (typeof agent !== "string" || agent === "") return stop("could not read", "agent unreadable");
  if (!opts || typeof opts.requestId !== "string" || opts.requestId === "" || !num(opts.now) || (opts.data !== "private" && opts.data !== "public") ||
      (risk !== "low" && risk !== "normal" && risk !== "high")) return stop("could not read", "options unreadable");
  if (!budget || budget.agent !== agent) return stop("not on record", "no budget on record for this agent");
  if (!num(budget.weekStart) || !num(budget.version) || !Array.isArray(budget.granted) || !Array.isArray(budget.raisers)) return stop("could not read", "budget unreadable");
  if (opts.now < budget.weekStart || opts.now >= budget.weekStart + WEEK_MS) return stop("not on record", "no budget on record for this week");
  if (!nonNeg(budget.limitCents)) return stop("could not read", "budget limit unreadable");
  if (budget.spentCents === undefined) return stop("not on record", "spend not on record");
  if (!nonNeg(budget.spentCents)) return stop("could not read", "spend unreadable");
  if (!Array.isArray(models)) return stop("could not read", "models unreadable");

  const spent = budget.spentCents;
  const limit = budget.limitCents;
  const percentUsed = limit === 0 ? null : Math.floor((spent * 100) / limit);
  const left = Math.max(0, limit - spent);
  const view = { percentUsed, leftCents: left };
  const who = base.raisers.length ? `ask ${base.raisers.join(", ")} to raise it` : "nobody is named to raise it";

  // A repeat of a request already given (a restart, a double send) gets the same answer and is not charged twice.
  const again = budget.granted.find(g => g.requestId === opts.requestId);
  if (again) return { ...base, ...view, status: "ok", answer: "ok", model: again.model, estimateCents: again.cents, why: "already granted, not charged again" };

  if (spent >= limit) return stop("ok", `budget used up (${limit === 0 ? "limit is 0" : "100%"}); ${who}`, view);
  if (!nonNeg(opts.estimateCents)) return stop("not on record", "cost estimate not on record", view);
  const est = opts.estimateCents;
  if (spent + est > limit) return stop("ok", `not enough left for this request (${left} left, ${est} needed); ${who}`, { ...view, estimateCents: est });

  const high80 = spent * 100 >= limit * 80 && risk !== "high";
  const down = high80 ? lower(kind) : null;
  let steppedDown = false;
  let pick = cheapest(models, kind, agent, opts);
  let why = `cheapest allowed for ${kind}`;
  if (down) {
    const alt = cheapest(models, down, agent, opts);
    if ("model" in alt && "model" in pick && alt.price.perMillion >= pick.price.perMillion) why += `; ${percentUsed}% used, and a step down would not be cheaper`;
    else if ("model" in alt) { pick = alt; steppedDown = true; why = `${percentUsed}% of budget used, one step down to ${down}`; }
    else why += `; ${percentUsed}% used but no allowed step down`;
  } else if (high80) why += `; ${percentUsed}% used but no allowed step down`;
  if (!("model" in pick)) {
    return stop("not on record", pick.none === "allowed" ? `no model is allowed for ${kind}, this agent and ${opts.data} data` : "no allowed model has a usable price; an unknown price is never cheap", { ...view, estimateCents: est });
  }
  if (risk === "high") why += "; high risk, never moved down";
  return { ...base, ...view, status: "ok", answer: "ok", model: pick.model.id, why, steppedDown, priceDate: pick.price.date, estimateCents: est };
}

/** Charge a decision to the budget. Refuses a stale decision (someone else was granted first) and never charges a request twice. */
export function applyDecision(budget: Budget, d: Decision): { ok: boolean; budget: Budget; why: string } {
  if (d.status !== "ok" || d.model === null || d.estimateCents === null) return { ok: false, budget, why: "decision is not a grant" };
  if (budget.granted.some(g => g.requestId === d.requestId)) return { ok: true, budget, why: "already charged" };
  if (d.budgetVersion !== budget.version) return { ok: false, budget, why: "budget changed since the decision; ask again" };
  if (budget.spentCents === undefined) return { ok: false, budget, why: "spend not on record" };
  if (budget.spentCents + d.estimateCents > budget.limitCents) return { ok: false, budget, why: "not enough left" };
  return {
    ok: true, why: "charged",
    budget: { ...budget, spentCents: budget.spentCents + d.estimateCents, version: budget.version + 1, granted: [...budget.granted, { requestId: d.requestId, model: d.model, cents: d.estimateCents }] },
  };
}

/** The chosen model refused. This is never a silent move to another model: it stops and a person decides. */
export function refuse(d: Decision, reason: string): Decision {
  return { ...d, status: "refused", why: `${d.model ?? "model"} refused (${reason}); not moved to another model, a person decides`, model: d.model };
}

// ---------- explain ----------

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, 120);

/** One line: kind, model, why, and what is left. */
export function explain(d: Decision): string {
  const left = d.leftCents === null ? "left: not known" : `left: ${d.leftCents}c${d.percentUsed === null ? "" : ` (${d.percentUsed}% used)`}`;
  const model = d.model === null ? "no model" : clean(d.model);
  const state = d.status === "ok" ? "" : d.status === "refused" ? "REFUSED " : `STOPPED (${d.answer}) `;
  return `${state}${d.kind} → ${model}: ${clean(d.why)}; ${left}`;
}
