/**
 * Circuit breaker for tools, models and engines (runway 261).
 *
 * When one name keeps failing, stop sending it work, then try it again after a wait.
 * Pure functions over a small record per name: the time is passed in, and nothing here
 * reads a clock, the network or storage. The caller keeps the records and passes them back.
 *
 * - Closed: work goes through. `failuresToOpen` failures in a row open it. One success resets the count.
 * - Open: work is refused until the wait has passed. Then one trial goes through, and only one:
 *   a second ask while the trial runs is refused.
 * - A good trial closes it. A failed trial opens it again for a longer wait (doubled), up to a ceiling.
 * - A trial that never reports back stops holding the slot once `trialTimeoutMs` has passed,
 *   so it cannot block forever. The next ask after that gets a new trial.
 * - One failing name never affects another: each name has its own record.
 * - A recorded result says whether the change is worth telling a person: true once when it opens
 *   and once when it closes, not on every failure.
 */

export interface BreakerConfig {
  /** Failures in a row, while closed, that open the breaker. */
  failuresToOpen: number;
  /** How long it stays open the first time, in ms. */
  waitMs: number;
  /** The longest wait after repeated failed trials, in ms. */
  maxWaitMs: number;
  /** How long one trial may run before it counts as lost and a new trial may go, in ms. */
  trialTimeoutMs: number;
}

export const DEFAULT_BREAKER_CONFIG: BreakerConfig = {
  failuresToOpen: 3,
  waitMs: 60_000,
  maxWaitMs: 15 * 60_000,
  trialTimeoutMs: 60_000,
};

export interface BreakerRecord {
  /** Failures in a row since the last success, while closed. */
  failures: number;
  /** When it opened, in the caller's time units; null while closed. */
  openedAt: number | null;
  /** The current wait before a trial may go, in ms. */
  waitMs: number;
  /** Failed trials since it last closed. Each one doubles the next wait. */
  failedTrials: number;
  /** When the one trial in flight started; null when no trial is out. */
  trialStartedAt: number | null;
}

export type BreakerState = "closed" | "open" | "half-open";

export interface Breakers {
  config: BreakerConfig;
  records: Record<string, BreakerRecord>;
}

export interface AskResult {
  breakers: Breakers;
  allowed: boolean;
  /** True when this ask is the one trial let through after the wait. */
  trial: boolean;
  state: BreakerState;
}

export interface ReportResult {
  breakers: Breakers;
  /** True once when it opens and once when it closes. */
  notify: boolean;
  state: BreakerState;
}

const fresh = (config: BreakerConfig): BreakerRecord => ({
  failures: 0, openedAt: null, waitMs: config.waitMs, failedTrials: 0, trialStartedAt: null,
});

const positive = (n: unknown, fallback: number) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : fallback);

/** Fill in and sanity-check a config: bad or missing numbers fall back to the defaults. */
export function breakerConfig(partial: Partial<BreakerConfig> = {}): BreakerConfig {
  const d = DEFAULT_BREAKER_CONFIG;
  const waitMs = positive(partial.waitMs, d.waitMs);
  return {
    failuresToOpen: Math.max(1, Math.floor(positive(partial.failuresToOpen, d.failuresToOpen))),
    waitMs,
    maxWaitMs: Math.max(waitMs, positive(partial.maxWaitMs, Math.max(d.maxWaitMs, waitMs))),
    trialTimeoutMs: positive(partial.trialTimeoutMs, d.trialTimeoutMs),
  };
}

export function createBreakers(config: Partial<BreakerConfig> = {}): Breakers {
  return { config: breakerConfig(config), records: {} };
}

/** Own records only: a tool may be called "constructor", which every object already has. */
const recordOf = (b: Breakers, name: string): BreakerRecord =>
  Object.prototype.hasOwnProperty.call(b.records, name) ? b.records[name] : fresh(b.config);

const withRecord = (b: Breakers, name: string, r: BreakerRecord): Breakers => ({
  config: b.config,
  records: { ...b.records, [name]: r },
});

/** A trial is out and has not yet run past its timeout. */
const trialRunning = (r: BreakerRecord, now: number, config: BreakerConfig) =>
  r.trialStartedAt !== null && now - r.trialStartedAt < config.trialTimeoutMs;

/** Where one name stands at `now`. A lost trial leaves it open, waiting for the next ask. */
export function breakerState(b: Breakers, name: string, now: number): BreakerState {
  const r = recordOf(b, name);
  if (r.openedAt === null) return "closed";
  return trialRunning(r, now, b.config) ? "half-open" : "open";
}

/** Ask whether `name` may take work at `now`. Letting a trial through marks it as running. */
export function askBreaker(b: Breakers, name: string, now: number): AskResult {
  const r = recordOf(b, name);
  if (r.openedAt === null) return { breakers: b, allowed: true, trial: false, state: "closed" };
  if (trialRunning(r, now, b.config)) return { breakers: b, allowed: false, trial: false, state: "half-open" };
  if (now - r.openedAt < r.waitMs) return { breakers: b, allowed: false, trial: false, state: "open" };
  const next = withRecord(b, name, { ...r, trialStartedAt: now });
  return { breakers: next, allowed: true, trial: true, state: "half-open" };
}

/** Record that work for `name` succeeded at `now`. */
export function recordSuccess(b: Breakers, name: string): ReportResult {
  const r = recordOf(b, name);
  if (r.openedAt === null) {
    // Closed: one success resets the count of failures in a row.
    const next = r.failures === 0 ? b : withRecord(b, name, { ...r, failures: 0 });
    return { breakers: next, notify: false, state: "closed" };
  }
  if (r.trialStartedAt === null) {
    // Open with no trial out: a late answer from work sent before it opened. It changes nothing.
    return { breakers: b, notify: false, state: "open" };
  }
  // A good trial closes it, even one that reports after its timeout.
  return { breakers: withRecord(b, name, fresh(b.config)), notify: true, state: "closed" };
}

/** Record that work for `name` failed at `now`. */
export function recordFailure(b: Breakers, name: string, now: number): ReportResult {
  const r = recordOf(b, name);
  const { config } = b;
  if (r.openedAt === null) {
    const failures = r.failures + 1;
    if (failures < config.failuresToOpen) {
      return { breakers: withRecord(b, name, { ...r, failures }), notify: false, state: "closed" };
    }
    const opened: BreakerRecord = { failures, openedAt: now, waitMs: config.waitMs, failedTrials: 0, trialStartedAt: null };
    return { breakers: withRecord(b, name, opened), notify: true, state: "open" };
  }
  if (r.trialStartedAt === null) {
    // Open with no trial out: a late failure from work sent before it opened. Not a new opening.
    return { breakers: b, notify: false, state: "open" };
  }
  // A failed trial opens it again for a longer wait, with a ceiling. Already open, so nothing new to tell.
  const waitMs = Math.min(r.waitMs * 2, config.maxWaitMs);
  const reopened: BreakerRecord = { ...r, openedAt: now, waitMs, failedTrials: r.failedTrials + 1, trialStartedAt: null };
  return { breakers: withRecord(b, name, reopened), notify: false, state: "open" };
}
