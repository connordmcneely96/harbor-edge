/**
 * Provider payment rules (runway 250 / 647T).
 *
 * One table recording which ways of paying each AI provider allows, and a pure check
 * function that refuses disallowed, unknown, or undecided combinations with the reason.
 * Pure data and pure functions: no network, clock, or storage.
 *
 * Working policy record from official pages read on 24 Dec 2026 (not legal advice).
 */

export const PROVIDER_RULES_VERSION = "provider-rules-v1";

export const DATE_READ = "2026-12-24";
export const NOT_FOUND_SOURCE = "not found";

const CLAUDE_SOURCE = "Claude Code legal and compliance";
const CHATGPT_SOURCE = "OpenAI Sign in with ChatGPT terms, copy of 19 Dec";
const GOOGLE_SOURCE = "Google AI developer forum staff replies";
const OFFICIAL_PAGES_SOURCE = "Official pages read 24 Dec 2026";

export const PROVIDERS = ["claude", "chatgpt", "google", "grok"] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * - `own-runtime`: the person's own plan, running on their side, joined to Harbor with an agent key.
 * - `own-key`: the person's own API key.
 * - `free-pool`: public work only.
 * - `plan-in-harbor`: Harbor holds the person's plan sign-in (asked for, never collected; refused for every provider).
 */
export const PAYMENT_WAYS = ["own-runtime", "own-key", "free-pool", "plan-in-harbor"] as const;
export type PaymentWay = (typeof PAYMENT_WAYS)[number];

export const RULE_ANSWERS = ["yes", "no", "ask"] as const;
export type RuleAnswer = (typeof RULE_ANSWERS)[number];

export const CONTENT_SCOPES = ["public", "private"] as const;
export type ContentScope = (typeof CONTENT_SCOPES)[number];

export interface ProviderRule {
  readonly provider: Provider;
  readonly way: PaymentWay;
  readonly answer: RuleAnswer;
  readonly reason: string;
  readonly source: string;
  readonly dateRead: string;
}

export interface PaymentCheckInput {
  provider: unknown;
  way: unknown;
  /** Content visibility; `free-pool` refuses `"private"`. */
  content?: unknown;
}

export type PaymentDecision =
  | { allowed: true; answer: "yes"; reason: string; row: ProviderRule }
  | { allowed: false; answer: "no" | "ask"; reason: string; row: ProviderRule | null };

const rule = (
  provider: Provider,
  way: PaymentWay,
  answer: RuleAnswer,
  reason: string,
  source: string,
  dateRead = DATE_READ,
): ProviderRule => Object.freeze({ provider, way, answer, reason, source, dateRead });

const FREE_POOL_REASON = "Public work only; ask until a person names a free model.";
const OWN_KEY_REASON = "Allowed with the person's own API key.";
const PLAN_IN_HARBOR_REASON = "Harbor never holds the person's plan sign-in.";

/** Policy table: every known provider × payment way pair. Never defaults to yes. */
export const PROVIDER_RULES: readonly ProviderRule[] = Object.freeze([
  // Claude
  rule("claude", "own-key", "yes", OWN_KEY_REASON, CLAUDE_SOURCE),
  rule("claude", "own-runtime", "yes", "Allowed when signed in by the person to an unmodified Claude Code.", CLAUDE_SOURCE),
  rule("claude", "plan-in-harbor", "no", PLAN_IN_HARBOR_REASON, CLAUDE_SOURCE),
  rule("claude", "free-pool", "ask", FREE_POOL_REASON, NOT_FOUND_SOURCE),

  // ChatGPT
  rule("chatgpt", "own-key", "yes", OWN_KEY_REASON, CHATGPT_SOURCE),
  rule("chatgpt", "own-runtime", "yes", "Allowed in a runtime only the person controls.", CHATGPT_SOURCE),
  rule("chatgpt", "plan-in-harbor", "no", PLAN_IN_HARBOR_REASON, CHATGPT_SOURCE),
  rule("chatgpt", "free-pool", "ask", FREE_POOL_REASON, NOT_FOUND_SOURCE),

  // Google
  rule("google", "own-key", "yes", OWN_KEY_REASON, GOOGLE_SOURCE),
  rule("google", "own-runtime", "ask", "Our reading covers only hosted use; a person decides.", GOOGLE_SOURCE),
  rule(
    "google",
    "plan-in-harbor",
    "no",
    "Harbor never holds the person's plan sign-in; Google staff say to use an API key when another product runs Antigravity.",
    GOOGLE_SOURCE,
  ),
  rule("google", "free-pool", "ask", FREE_POOL_REASON, NOT_FOUND_SOURCE),

  // Grok
  rule("grok", "own-key", "yes", OWN_KEY_REASON, OFFICIAL_PAGES_SOURCE),
  rule("grok", "own-runtime", "ask", "xAI's own rule was not found; a person decides.", NOT_FOUND_SOURCE),
  rule("grok", "plan-in-harbor", "no", PLAN_IN_HARBOR_REASON, OFFICIAL_PAGES_SOURCE),
  rule("grok", "free-pool", "ask", FREE_POOL_REASON, NOT_FOUND_SOURCE),
]);

function normalize(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed || null;
}

function asOneOf<T extends string>(allowed: readonly T[], value: unknown): T | null {
  const norm = normalize(value);
  return norm !== null && (allowed as readonly string[]).includes(norm) ? (norm as T) : null;
}

/** Only a short plain name is repeated: someone may paste a key into the wrong box. */
function describe(value: unknown): string {
  const norm = normalize(value);
  return norm !== null && /^[a-z][a-z0-9 _-]{0,23}$/.test(norm) ? norm : "not a name Harbor knows";
}

/** Look up one row by provider and payment way. Returns null if either is unknown. */
export function getProviderRule(provider: unknown, way: unknown): ProviderRule | null {
  const p = asOneOf(PROVIDERS, provider);
  const w = asOneOf(PAYMENT_WAYS, way);
  if (!p || !w) return null;
  return PROVIDER_RULES.find((r) => r.provider === p && r.way === w) ?? null;
}

/** The table's name for an engine in src/agent-records.ts. Null when there is no row for it. */
export function providerOfEngine(engine: string): Provider | null {
  return engine === "gemini" ? "google" : asOneOf(PROVIDERS, engine);
}

/**
 * Check whether a provider may be paid in the given way.
 * Only an explicit `"yes"` row with a found source (and not `plan-in-harbor`) is allowed.
 * Unknown providers, unknown ways, unknown content scopes, `plan-in-harbor`, and `free-pool`
 * with private content are always refused with a reason.
 */
export function checkPayment(input: PaymentCheckInput, rules: readonly ProviderRule[] = PROVIDER_RULES): PaymentDecision {
  if (!input || typeof input !== "object") {
    return { allowed: false, answer: "no", reason: "Invalid payment check input.", row: null };
  }

  const provider = asOneOf(PROVIDERS, input.provider);
  if (!provider) {
    return {
      allowed: false,
      answer: "no",
      reason: `Unknown provider: ${describe(input.provider)}.`,
      row: null,
    };
  }

  const way = asOneOf(PAYMENT_WAYS, input.way);
  if (!way) {
    return {
      allowed: false,
      answer: "no",
      reason: `Unknown payment way: ${describe(input.way)}.`,
      row: null,
    };
  }

  let content: ContentScope | undefined;
  if (input.content !== undefined) {
    const parsed = asOneOf(CONTENT_SCOPES, input.content);
    if (!parsed) {
      return {
        allowed: false,
        answer: "no",
        reason: `Unknown content scope: ${describe(input.content)}.`,
        row: null,
      };
    }
    content = parsed;
  }

  const row = rules.find((r) => r.provider === provider && r.way === way) ?? null;
  if (!row) {
    return {
      allowed: false,
      answer: "no",
      reason: `No rule found for ${provider} with ${way}.`,
      row: null,
    };
  }

  if (row.way === "plan-in-harbor") {
    return { allowed: false, answer: "no", reason: row.reason, row };
  }

  if (row.way === "free-pool" && content === "private") {
    return {
      allowed: false,
      answer: "no",
      reason: "free-pool is for public work only; private content is refused.",
      row,
    };
  }

  if (row.way === "free-pool" && content === undefined && row.answer === "yes") {
    return { allowed: false, answer: "ask", reason: "free-pool is for public work only; say whether this is public.", row };
  }

  if (row.answer === "no") {
    return { allowed: false, answer: "no", reason: row.reason, row };
  }

  if (row.source === NOT_FOUND_SOURCE) {
    return { allowed: false, answer: "ask", reason: row.reason, row };
  }

  if (row.answer === "yes") {
    return { allowed: true, answer: "yes", reason: row.reason, row };
  }

  return { allowed: false, answer: "ask", reason: row.reason, row };
}

// ── Runway 250, part 2: the rules are enforced where a way of paying is set and where a run starts ──

/** A rule older than this says "read a while ago" beside the answer. It never changes the answer. */
export const STALE_DAYS = 90;
const DAY_MS = 86_400_000;

/** A short plain name, or a fixed phrase: what an unknown input is called in a line a person reads. Never a long or odd string. */
export const plainName = (value: unknown): string => describe(value);

/** True (stale), false (fresh) or null (the date or the clock could not be read: never turned into fresh or stale). */
export function ruleAge(dateRead: string, now: number): boolean | null {
  const read = /^\d{4}-\d{2}-\d{2}$/.test(dateRead) ? Date.parse(dateRead) : NaN;
  if (!Number.isFinite(read) || typeof now !== "number" || !Number.isFinite(now)) return null;
  return now - read > STALE_DAYS * DAY_MS;
}

export type PayVerdict = "go" | "stop" | "ask";
export interface PayGate {
  /** `go`: start it. `stop`: refused. `ask`: a person on MERGE_MEMBERS decides; not started meanwhile. */
  verdict: PayVerdict;
  /** A rule would have stopped it or asked, but it runs today, so it keeps running and a person decides. */
  grandfathered: boolean;
  /** Could not tell which provider or way (or none recorded): always `ask`. */
  unknown: boolean;
  stale: boolean | null;
  /** One line: what was asked, why, the page it comes from and the date it was read. */
  line: string;
  decision: PaymentDecision | null;
}

export interface PayGateInput {
  /** The agent's engine in src/agent-records.ts. */
  engine: unknown;
  /** How it pays now. `null`/missing = not on record. */
  way: unknown;
  content?: unknown;
  now: number;
  /** True only for an agent in RUNNING_TODAY whose way is the one it runs on today. */
  running?: boolean;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
const ageNote = (stale: boolean | null): string => (stale === null ? " (age not checked)" : stale ? " (read a while ago)" : "");

/**
 * Ask the rules before a way of paying is set or a run starts. Pure. Only "yes" is `go`, except for an agent that runs today:
 * that one keeps running (`grandfathered`) and the line says what a person must decide. Unknown maker or way is `ask`.
 */
export function gatePayment(input: PayGateInput, rules: readonly ProviderRule[] = PROVIDER_RULES): PayGate {
  const engine = typeof input?.engine === "string" ? input.engine : "";
  const provider = providerOfEngine(engine.trim().toLowerCase());
  const way = asOneOf(PAYMENT_WAYS, input?.way);
  const now = input?.now;
  if (!provider || !way) {
    const asked = `${provider ?? plainName(engine)} paid by ${way ?? (normalize(input?.way) === null ? "not on record" : plainName(input?.way))}`;
    return { verdict: "ask", grandfathered: false, unknown: true, stale: null, decision: null, line: `Asked: ${asked}. A person decides: the maker or the way is not one Harbor has a rule for. Source: none.` };
  }
  const decision = checkPayment({ provider, way, content: input.content }, rules);
  const row = decision.row;
  const stale = row ? ruleAge(row.dateRead, now) : null;
  const what = decision.allowed ? "Allowed" : decision.answer === "no" ? "Not allowed" : "A person decides";
  const src = row ? `${row.source}, read ${row.dateRead}${ageNote(stale)}` : "none";
  const line = `Asked: ${provider} paid by ${way}. ${what}: ${oneLine(decision.reason)}. Source: ${src}.`;
  if (decision.allowed) return { verdict: "go", grandfathered: false, unknown: false, stale, line, decision };
  // Private content in the free pool is a data rule, not a payment rule: no agent is excused from it.
  const excused = input.running === true && input.content === undefined;
  if (excused) return { verdict: "go", grandfathered: true, unknown: false, stale, line, decision };
  return { verdict: decision.answer === "no" ? "stop" : "ask", grandfathered: false, unknown: false, stale, line, decision };
}

/** Nothing moves from a plan (or any other way) to a paid key by itself: only a person may make that change. */
export function paymentChangeRefusal(from: unknown, to: unknown, by: "person" | "system" | "agent"): string | null {
  const a = asOneOf(PAYMENT_WAYS, from), b = asOneOf(PAYMENT_WAYS, to);
  if (b === "own-key" && a !== "own-key" && by !== "person") return "Only a person may move an agent onto a paid API key; it never happens by itself.";
  return null;
}

/** "pay <agent>" from an @LLD Agent message (the @ name already removed). Null when it is not that command. */
export function payIntent(text: string): { agent: string } | null {
  // Three words at most: "pay attention to the invoice" is talk, not a question about an agent.
  const m = /^pay\s+(?!attention\b)(\S+(?:\s+\S+){0,2})$/i.exec(String(text ?? "").trim().replace(/[?.!]+$/, ""));
  return m && m[1]!.length <= 80 ? { agent: m[1]! } : null;
}
