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
