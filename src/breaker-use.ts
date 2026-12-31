/**
 * Circuit breaker in use: models and tool servers (runway 261, second slice).
 *
 * src/breaker.ts decides; this file puts it to work. One record for every name lives in
 * IntakeBrain's storage (src/intake.ts). The LLD Agent (src/agent.ts) asks and reports
 * through IntakeBrain, the way it already does for spendCheck.
 *
 * Names: `model:<model id>`, `mcp:<server name>`, `sprints`.
 * Order for every guarded call: ask, save, call, report. The ask is saved before the call,
 * so a second request sees that the one trial is out. Every call that went out reports
 * exactly once, also when it throws.
 *
 * What counts as a failure is one pure function, `countsAsFailure`: no answer, a timeout,
 * a 5xx, or a 429 from the provider. Harbor's own spending limit (BudgetError), a missing
 * sign-in (401 or 403), a refused data rule, a bad question, and a tool that answers with
 * its own error do not count. Those report "neutral": nothing against the name, and a trial
 * that met one is handed back, never left hanging.
 *
 * A stored record that cannot be read starts fresh. A failure in the breaker itself never
 * stops the call.
 */
import {
  askBreaker, breakerState, createBreakers, recordFailure, recordSuccess,
  type BreakerConfig, type BreakerRecord, type Breakers,
} from "./breaker";
import { BudgetError } from "./models";

export const BREAKER_KEY = "breaker";
export const SPRINTS = "sprints";
export const modelName = (model: string) => `model:${model}`;
export const mcpName = (server: string) => `mcp:${server}`;

/** What one call said about the name it went to. */
export type Verdict = "ok" | "failure" | "neutral";

/** Thrown instead of calling a name whose breaker is open. Its message is plain words for the person. */
export class BreakerOpenError extends Error {
  readonly breakerName: string;
  readonly retryAt: number;
  constructor(name: string, message: string, retryAt: number) {
    super(message);
    this.name = "BreakerOpenError";
    this.breakerName = name;
    this.retryAt = retryAt;
  }
}

export const isBreakerOpen = (err: unknown): err is BreakerOpenError =>
  err instanceof BreakerOpenError || (err instanceof Error && err.name === "BreakerOpenError");

// ── what counts as a failure ─────────────────────────────────────────────────

const textOf = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * An HTTP status carried by the error, or in the place Harbor's own messages put one: "grokbot tools/list 502",
 * "Sprints get_item 503", "Gemini 503: …", "… (401)". A number anywhere else ("only 500 items") is not a status.
 */
function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  if (typeof s === "number") return s;
  const msg = messageOf(err);
  const m = msg.match(/^\S+ (?:\S+ )?([1-5]\d\d)$/) ?? msg.match(/^Gemini ([1-5]\d\d):/) ?? msg.match(/\(([1-5]\d\d)\)/) ?? msg.match(/\b(?:error|status|HTTP) ([1-5]\d\d)\b/i);
  return m ? Number(m[1]) : null;
}

/** "grokbot tools/call: <the server's words>": the server is up and answered with its own error. */
const answeredWithError = (msg: string): boolean => /^\S+ (?:initialize|tools\/\w+|[a-z]+(?:_[a-z]+)+): (?!no reply$)/.test(msg);
/** Workers AI's own words for being down: out of capacity (3040), a timeout (3007), and a dropped connection. */
const MODEL_DOWN = /\b(?:3040|3007)\b|capacity temporarily exceeded|out of capacity|overloaded|internal (?:server )?error|service unavailable|bad gateway/i;

/** Harbor's own refusals and a server's own error answers: never counted against the name. */
function isNeutralError(err: unknown): boolean {
  if (err instanceof BudgetError || (err instanceof Error && err.name === "BudgetError")) return true;
  if (err instanceof Error && err.name === "SprintsAuthError") return true;
  const msg = textOf(err);
  if (answeredWithError(messageOf(err))) return true;
  if (/^Harbor stopped /.test(messageOf(err))) return true; // Harbor's own rule (133), whatever the tool is called: the server is fine
  if (/data rule|may not go to|refused: .*private/i.test(msg)) return true;
  if (/needs sign-in|isn't connected|not connected/i.test(msg)) return true;
  const status = statusOf(err);
  if (status === 401 || status === 403) return true;
  // A 4xx other than 429 is about the request (a bad question), not the provider being down.
  if (status !== null && status >= 400 && status < 500 && status !== 429) return true;
  return false;
}

/**
 * The one rule for what counts as a failure: no answer, a timeout, a 5xx, or a 429 from the provider.
 * Pass the thrown error, or the value the call returned (an empty answer is "no answer";
 * a tool result with `isError: true` is the tool's own error and does not count).
 */
export function countsAsFailure(outcome: { error?: unknown; value?: unknown }): boolean {
  return verdictOf(outcome) === "failure";
}

export function verdictOf(outcome: { error?: unknown; value?: unknown }): Verdict {
  if ("error" in outcome && outcome.error !== undefined) {
    const err = outcome.error;
    if (isNeutralError(err)) return "neutral";
    const status = statusOf(err);
    if (status !== null && status >= 500) return "failure";
    if (status === 429) return "failure";
    const msg = textOf(err);
    if (MODEL_DOWN.test(msg)) return "failure";
    if (/timeout|timed out|TimeoutError|AbortError|aborted/i.test(msg)) return "failure";
    if (/no reply|no answer|fetch failed|network|ECONN|ENOTFOUND|EAI_AGAIN|socket|connection (?:closed|reset|refused)/i.test(msg)) return "failure";
    if (err === null || err === undefined) return "failure";
    // Anything else that threw without a sign of the provider being down is not counted.
    return "neutral";
  }
  const v = outcome.value;
  if (v === null || v === undefined) return "failure";
  if (typeof v === "string" && v.trim() === "") return "failure";
  if (typeof v === "object") {
    const o = v as { text?: unknown; isError?: unknown; response?: unknown };
    if ("isError" in o) return o.isError === true ? "neutral" : "ok"; // a tool answered, even if it found nothing
    if ("text" in o && (o.text === null || o.text === undefined || (typeof o.text === "string" && o.text.trim() === ""))) return "failure";
  }
  return "ok";
}

// ── the stored record ────────────────────────────────────────────────────────

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isTime = (x: unknown): x is number | null => x === null || isNum(x);

function validRecord(r: unknown): r is BreakerRecord {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return isNum(x.failures) && isTime(x.openedAt) && isNum(x.waitMs) && isNum(x.failedTrials) && isTime(x.trialStartedAt);
}

/** Read the stored record. Missing starts fresh; unreadable starts fresh too. */
export function loadBreakers(stored: unknown, config: Partial<BreakerConfig> = {}): Breakers {
  let raw = stored;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return createBreakers(config); }
  }
  if (raw === undefined || raw === null) return createBreakers(config);
  if (typeof raw !== "object") return createBreakers(config);
  const records = (raw as { records?: unknown }).records;
  if (!records || typeof records !== "object" || Array.isArray(records)) return createBreakers(config);
  const fresh = createBreakers(config);
  const out: Record<string, BreakerRecord> = {};
  for (const [name, r] of Object.entries(records as Record<string, unknown>)) {
    if (!validRecord(r)) return createBreakers(config);
    Object.defineProperty(out, name, { value: { ...r }, enumerable: true, writable: true, configurable: true });
  }
  return { config: fresh.config, records: out };
}

export const saveBreakers = (b: Breakers): string => JSON.stringify(b);

// ── words ────────────────────────────────────────────────────────────────────

const clock = (t: number) => `${new Date(t).toISOString().slice(11, 16)} UTC`;

/** "the model X", "the tool server Y", "Nexus Sprints". */
export function describeName(name: string): string {
  if (name.startsWith("model:")) return `the model ${name.slice(6)}`;
  if (name.startsWith("mcp:")) return `the tool server ${name.slice(4)}`;
  if (name === SPRINTS) return "Nexus Sprints";
  return name;
}

/** When an open name will next be tried: after its wait, or after a running trial's timeout. */
export function retryAt(b: Breakers, name: string, now: number): number {
  const r = Object.prototype.hasOwnProperty.call(b.records, name) ? b.records[name] : undefined;
  if (!r || r.openedAt === null) return now;
  if (r.trialStartedAt !== null && now - r.trialStartedAt < b.config.trialTimeoutMs) return r.trialStartedAt + b.config.trialTimeoutMs;
  return Math.max(now, r.openedAt + r.waitMs);
}

export function openMessage(b: Breakers, name: string, now: number): string {
  return `${describeName(name)} is off for now: it kept failing, so Harbor stopped calling it. It will be tried again at ${clock(retryAt(b, name, now))}.`.replace(/^./, (c) => c.toUpperCase());
}

/** The status line: "Breaker: all closed", or what is off and since when. */
export function breakerStatusLine(b: Breakers, now: number): string {
  const off = Object.keys(b.records)
    .filter((n) => breakerState(b, n, now) !== "closed")
    .sort()
    .map((n) => `${describeName(n)} since ${new Date(b.records[n]!.openedAt ?? now).toISOString().slice(0, 16).replace("T", " ")} UTC`);
  return off.length ? `Breaker: off: ${off.join("; ")}.` : "Breaker: all closed";
}

export function alertFor(name: string, state: "open" | "closed", b: Breakers, now: number): { title: string; body: string } {
  const what = describeName(name);
  if (state === "open") {
    return {
      title: `Breaker open: ${what} is off`,
      body: `${what} failed ${b.config.failuresToOpen} times in a row, so Harbor stopped calling it. It will be tried again at ${clock(retryAt(b, name, now))}.`.replace(/^./, (c) => c.toUpperCase()),
    };
  }
  return { title: `Breaker closed: ${what} is back`, body: `${what} answered a trial, so Harbor is calling it again.`.replace(/^./, (c) => c.toUpperCase()) };
}

// ── ask and report, pure over the record ─────────────────────────────────────

export interface AskOutcome {
  breakers: Breakers;
  allowed: boolean;
  trial: boolean;
  message: string;
}

export function ask(b: Breakers, name: string, now: number): AskOutcome {
  const a = askBreaker(b, name, now);
  return { breakers: a.breakers, allowed: a.allowed, trial: a.trial, message: a.allowed ? "" : openMessage(a.breakers, name, now) };
}

export interface ReportOutcome {
  breakers: Breakers;
  /** "open" or "closed" when a person should be told, once; null otherwise. */
  alert: "open" | "closed" | null;
}

const own = (b: Breakers, name: string): BreakerRecord | undefined =>
  Object.prototype.hasOwnProperty.call(b.records, name) ? b.records[name] : undefined;

export function report(b: Breakers, name: string, verdict: Verdict, trial: boolean, now: number): ReportOutcome {
  if (verdict === "neutral") {
    // Nothing against the name. A trial that met a neutral outcome is handed back, so it is not left hanging.
    const r = own(b, name);
    if (trial && r && r.openedAt !== null && r.trialStartedAt !== null) {
      const records = { ...b.records };
      Object.defineProperty(records, name, { value: { ...r, trialStartedAt: null }, enumerable: true, writable: true, configurable: true });
      return { breakers: { config: b.config, records }, alert: null };
    }
    return { breakers: b, alert: null };
  }
  // A late answer from a call sent before it opened. It says nothing about the trial that is out now.
  if (!trial && own(b, name) && own(b, name)!.openedAt !== null) return { breakers: b, alert: null };
  const r = verdict === "ok" ? recordSuccess(b, name) : recordFailure(b, name, now);
  const alert = r.notify ? (r.state === "closed" ? "closed" : "open") : null;
  return { breakers: r.breakers, alert };
}

// ── the guarded call ─────────────────────────────────────────────────────────

/** Where the one record lives and how a person is told. IntakeBrain implements this. */
export interface BreakerHost {
  breakerAsk(name: string): Promise<{ allowed: boolean; trial: boolean; message: string; retryAt: number }>;
  breakerReport(name: string, verdict: Verdict, trial: boolean): Promise<void>;
}

/**
 * ask, save (inside breakerAsk), call, report. Throws BreakerOpenError without calling when open.
 * A failure in the breaker itself never stops the call.
 */
export async function guarded<T>(host: BreakerHost | null | undefined, name: string, call: () => Promise<T>, judge: (value: T) => Verdict = (v) => verdictOf({ value: v })): Promise<T> {
  let a: { allowed: boolean; trial: boolean; message: string; retryAt: number } | null = null;
  if (host) {
    try { a = await host.breakerAsk(name); } catch { a = null; }
  }
  if (a && !a.allowed) throw new BreakerOpenError(name, a.message, a.retryAt);
  const tell = async (verdict: Verdict) => {
    if (!a || !host) return;
    try { await host.breakerReport(name, verdict, a.trial); } catch { /* the breaker never breaks the call */ }
  };
  let value: T;
  try {
    value = await call();
  } catch (err) {
    await tell(verdictOf({ error: err }));
    throw err;
  }
  let verdict: Verdict = "ok";
  try { verdict = judge(value); } catch { verdict = "ok"; }
  await tell(verdict);
  return value;
}
