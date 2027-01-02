/**
 * One connection record per agent (runway 249, first slice).
 *
 * How each agent is reached used to be matched by name inside src/wake.ts and src/train.ts. It is one typed list now.
 * An agent that polls, or comes in through the agent door, joins by adding a record here. One reached by webhook or email is
 * found from its record too, but Harbor can only send to Grok's webhook and Gemini's inbox today: a new one also needs its
 * address and key wired in src/wake.ts, src/intake.ts and the deploy. A value nobody has confirmed is `null`: never a guess.
 * A record may name the secret it uses (an environment variable name). It never holds a value.
 */

import { gatePayment, type PayGate } from "./provider-rules";

/** How Harbor gets work to the agent. */
export type Reach = "builder" | "webhook" | "email" | "api" | "poll" | "door";
/** Who pays for the agent's work. */
export type Payer = "own-runtime" | "own-key" | "free-pool";

export interface AgentRecord {
  id: string;
  /** Names it answers to: a member whose display name contains one of them (whole word) is this agent. */
  names: string[];
  engine: string;
  reach: Reach;
  pays: Payer | null;
  harness: string | null;
  skills: string[] | null;
  mcp: string[] | null;
  /** Kinds of work it takes (docs/delegation.md). */
  work: string[] | null;
  /** The name of the secret it uses, e.g. GROK_WAKE_KEY. Never the value. */
  secret?: string;
  /** What its key may do (src/seat-rights.ts): "read", "draft", "post". None or unknown means read. */
  rights?: string[];
}

export const REACHES: Reach[] = ["builder", "webhook", "email", "api", "poll", "door"];
export const PAYERS: Payer[] = ["own-runtime", "own-key", "free-pool"];
/** Reaches that start an agent the moment it is mentioned (src/wake.ts). */
export const WAKE_REACHES: Reach[] = ["webhook", "email", "api"];

// All four run on the owner's own plan, on their side: Harbor holds no plan sign-in (docs/multi-tenant.md, rule 6).
export const AGENT_RECORDS: AgentRecord[] = [
  { id: "claude", names: ["Claude"], engine: "claude", reach: "builder", pays: "own-runtime", harness: "claude-code-action", skills: null, mcp: null, work: ["code", "check"], rights: ["read", "draft", "post"] },
  { id: "grok-chief", names: ["Grok"], engine: "grok", reach: "webhook", pays: "own-runtime", harness: null, skills: null, mcp: null, work: ["scout", "digest", "spec"], secret: "GROK_WAKE_KEY", rights: ["read", "draft", "post"] },
  { id: "gemini-agent", names: ["Gemini"], engine: "gemini", reach: "email", pays: "own-runtime", harness: null, skills: null, mcp: null, work: ["research"], secret: "GEMINI_WAKE_EMAIL", rights: ["read", "draft", "post"] },
  { id: "antigravity", names: ["Antigravity"], engine: "gemini", reach: "api", pays: "own-runtime", harness: null, skills: null, mcp: null, work: ["code"], secret: "ANTIGRAVITY_API_KEY", rights: ["read", "draft", "post"] },
];

/**
 * Runway 250, part 2: how each agent pays TODAY. An agent here keeps running if a payment rule would stop it or ask (a person
 * decides; one notice in #team). Change its way of paying and it is no longer listed: it is checked like any new agent.
 * Against the table of 24 Dec 2026: claude own-runtime = yes. grok-chief own-runtime, gemini-agent own-runtime and antigravity
 * own-runtime = "ask" (xAI's own rule not found; Google's reading covers only hosted use).
 */
export const RUNNING_TODAY: { id: string; pays: Payer }[] = [
  { id: "claude", pays: "own-runtime" },
  { id: "grok-chief", pays: "own-runtime" },
  { id: "gemini-agent", pays: "own-runtime" },
  { id: "antigravity", pays: "own-runtime" },
];
/** True when this record is exactly how the agent runs today. */
export const runsToday = (r: AgentRecord): boolean => RUNNING_TODAY.some((x) => x.id === r.id && x.pays === r.pays);
/** The record a wake engine ("grok", "gemini", "antigravity") starts. */
export const recordForEngine = (engine: string): AgentRecord | undefined => AGENT_RECORDS.find((r) => r.id === engine) ?? AGENT_RECORDS.find((r) => r.engine === engine);
/** The answer of the payment rules for one record. */
export const payGateOf = (r: AgentRecord, now: number, content?: unknown): PayGate => gatePayment({ engine: r.engine, way: r.pays, content, now, running: runsToday(r) });

/**
 * Agents in the room that Harbor never starts or wakes, so they stay out of AGENT_RECORDS (wake, train, catalog and the payment
 * rules read that list). They exist only so the seat gate (src/seat-rights.ts) knows them. Rights match what they do today:
 * the LLD Agent answers in threads from the Worker, and Hermes is a seated agent that posts. A fact nobody confirmed is `null`.
 */
export const SEAT_ONLY_RECORDS: AgentRecord[] = [
  { id: "lld-agent", names: ["LLD Agent"], engine: "workers-ai", reach: "poll", pays: null, harness: null, skills: null, mcp: null, work: null, rights: ["read", "draft", "post"] },
  { id: "hermes", names: ["Hermes"], engine: "hermes", reach: "poll", pays: null, harness: null, skills: null, mcp: null, work: null, rights: ["read", "draft", "post"] },
];
/** Every agent in the room: the four Harbor reaches plus the two seat-only ones. */
export const SEATED_RECORDS: AgentRecord[] = [...AGENT_RECORDS, ...SEAT_ONLY_RECORDS];

const SECRET_NAME = /^[A-Z][A-Z0-9_]{2,}$/;
const KEY_SHAPES = [/\b(?:sk|pk|xai|ghp|gho|github_pat|AIza|crsr|glpat|xox[bap])[-_][A-Za-z0-9_-]{8,}/, /\bBearer\s+\S{8,}/i, /\b[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9])/];

/** True when text looks like a key or token value rather than a name. */
export const looksLikeKey = (s: string): boolean => KEY_SHAPES.some((r) => r.test(s));

const strings = (r: AgentRecord): string[] => [r.id, r.engine, r.harness ?? "", ...r.names, ...(r.skills ?? []), ...(r.mcp ?? []), ...(r.work ?? []), r.secret ?? ""];

/** Plain reasons a list of records is refused; empty when it is fine. */
export function recordProblems(records: AgentRecord[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>(), claimed = new Map<string, string>();
  for (const r of records) {
    const who = `Record "${r?.id}"`;
    if (!r || typeof r.id !== "string" || !r.id.trim()) { out.push("A record has no id"); continue; }
    if (ids.has(r.id)) out.push(`Two records have the id "${r.id}"`);
    ids.add(r.id);
    if (!REACHES.includes(r.reach)) out.push(`${who} has an unknown way in "${String(r.reach)}" (use ${REACHES.join(", ")})`);
    if (r.pays !== null && !PAYERS.includes(r.pays)) out.push(`${who} has an unknown payer "${String(r.pays)}" (use ${PAYERS.join(", ")} or null)`);
    if (!r.engine || typeof r.engine !== "string") out.push(`${who} has no engine`);
    if (!Array.isArray(r.names) || !r.names.length || r.names.some((n) => typeof n !== "string" || !n.trim())) out.push(`${who} answers to no name`);
    for (const n of Array.isArray(r.names) ? r.names : []) {
      const k = String(n).trim().toLowerCase();
      const other = claimed.get(k);
      if (other !== undefined && other !== r.id) out.push(`Records "${other}" and "${r.id}" both claim the name "${n}"`);
      claimed.set(k, r.id);
    }
    if (r.pays !== null && PAYERS.includes(r.pays) && typeof r.engine === "string" && r.engine) {
      const g = payGateOf(r, Date.now());
      if (g.verdict === "stop") out.push(`${who} is set to a way of paying that is not allowed. ${g.line}`);
    }
    if (r.secret !== undefined && !SECRET_NAME.test(r.secret)) out.push(`${who} must name its secret (like GROK_WAKE_KEY), not hold a value`);
    if (strings(r).some(looksLikeKey)) out.push(`${who} holds something that looks like a key; keep only the secret's name`);
  }
  return out;
}

/** Throws one plain sentence naming every problem. */
export function assertRecords(records: AgentRecord[]): AgentRecord[] {
  const p = recordProblems(records);
  if (p.length) throw new Error(`Agent records refused: ${p.join("; ")}.`);
  return records;
}
assertRecords(AGENT_RECORDS);
assertRecords(SEATED_RECORDS);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole-word, case-insensitive: does a display name answer to one of the record's names? */
export const answersTo = (r: AgentRecord, displayName: string): boolean => r.names.some((n) => new RegExp(`\\b${escape(n.trim())}\\b`, "i").test(displayName));

/**
 * The four jobs (runway 138, part 2). A job is not an agent: nobody is added, woken or seated. Each shows who does it today and
 * its charter. `who: null` is "nobody yet", never a guess.
 */
export interface Job { id: string; title: string; charter: string; who: string | null }
export const JOBS: Job[] = [
  { id: "spec-writer", title: "Spec writer", charter: "docs/charters/spec-writer.md", who: "Harbor's own spec writer" },
  { id: "bug-reproducer", title: "Bug reproducer", charter: "docs/charters/bug-reproducer.md", who: null },
  { id: "pr-builder", title: "PR builder", charter: "docs/charters/pr-builder.md", who: "The engine on the order" },
  { id: "pr-checker", title: "PR checker", charter: "docs/charters/pr-checker.md", who: "The cross-check: an engine that did not build it, or a person" },
];
