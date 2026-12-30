// Runway 38 (633E): three checks before a build starts: money, risk, and the review queue.
// Pure code, no model. It can only say "go" or "wait"; it never approves, merges or raises a limit.

import { needsPerson } from "./needs-person";

/** Open pull requests waiting for a person: above this, a new build waits. */
export const QUEUE_LIMIT = 10;
/** Most an API-key build of each effort may spend, in dollars: the limits the build order itself states (goalBody). A subscription build has no dollar price. */
export const EFFORT_USD: Record<string, number> = { S: 1, M: 3, L: 6 };

export interface MoneyInput {
  billing: "subscription" | "api_key";
  effort: string;
  /** The weekly cap on record for API-key builds in dollars; null/undefined/NaN = no cap on record. */
  capUsd?: number | null;
  /** Dollars already counted against that cap this week. */
  usedUsd?: number;
}
export interface RiskInput {
  /** Why the card is high risk (from `riskOf`); empty = ordinary. */
  reasons: string[];
  /** A person who may has said yes a second time, after the notice, to this same spec. */
  secondYes: boolean;
}
export interface QueueInput {
  /** Open pull requests waiting for review; null when GitHub could not be read. */
  review: number | null;
}
export type WaitKind = "money" | "risk" | "queue" | "person";
export type Admission = { go: true; note?: string } | { go: false; kind: WaitKind; reason: string };

const num = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) ? n : null);

/** The builder's limit for this effort in dollars (an unknown effort is read as the largest). */
export const effortUsd = (effort: string): number => EFFORT_USD[String(effort).toUpperCase()] ?? EFFORT_USD.L!;

export function checkMoney(m: MoneyInput): Admission {
  if (m.billing !== "api_key") return { go: true, note: "subscription" }; // never $0, never a block on a number nobody has
  const cap = num(m.capUsd);
  if (cap === null || cap < 0) return { go: false, kind: "money", reason: "this build is paid by an API key and no spending cap is on record" };
  const need = effortUsd(m.effort);
  const left = Math.round((cap - (num(m.usedUsd) ?? 0)) * 100) / 100;
  if (left < need) return { go: false, kind: "money", reason: `an effort ${String(m.effort).toUpperCase() || "L"} API-key build can cost up to $${need.toFixed(2)} and $${Math.max(left, 0).toFixed(2)} is left this week` };
  return { go: true };
}

export function checkRisk(r: RiskInput): Admission {
  if (!r.reasons.length || r.secondYes) return { go: true };
  return { go: false, kind: "risk", reason: `it touches ${r.reasons.join(", ")}, so it needs a second yes: say \`@LLD Agent approve <ID>\` once more` };
}

export function checkQueue(q: QueueInput): Admission {
  const n = num(q.review);
  if (n === null) return { go: true, note: "review queue unknown" }; // can't read GitHub: the lane limit alone decides, as before
  if (n > QUEUE_LIMIT) return { go: false, kind: "queue", reason: `${n} pull requests are waiting for review (limit ${QUEUE_LIMIT})` };
  return { go: true };
}

/** Asked once per dispatch. The first reason that holds wins; one plain reason. */
export function admit(i: { money: MoneyInput; risk: RiskInput; queue: QueueInput; action?: unknown }): Admission {
  const p = needsPerson(i.action ?? "build"); // runway 189: the list of what always needs a person comes first
  if (p.needsPerson) return { go: false, kind: "person", reason: `${p.reason} (${p.line})` };
  for (const a of [checkMoney(i.money), checkRisk(i.risk), checkQueue(i.queue)]) if (!a.go) return a;
  const notes = [checkMoney(i.money), checkQueue(i.queue)].map((a) => (a.go ? a.note : undefined)).filter(Boolean);
  return { go: true, ...(notes.length ? { note: notes.join(", ") } : {}) };
}

const RISKS: [string, RegExp][] = [
  ["deploy config", /\.github\/|wrangler\.toml|deploy\.yml|harbor\.config\.env|\bdeploy(?:ment)? (?:config|workflow|settings?)\b|\bgithub actions workflows?\b/i],
  ["sign-in", /\bsign[- ]?in\b|\blog[- ]?in\b|\boauth\b|\bsso\b|\bpasswords?\b|\bauthenticat|\bsession cookies?\b/i],
  ["keys", /\b(?:api|private|signing|encryption|secret|access|auth|bearer) (?:keys?|tokens?)\b|\bsecrets?\b|\bcredentials?\b|\bencrypt|\bdecrypt/i],
  ["keys", /\b[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET)\b/], // a setting's name; lower case is an ordinary column
  ["merge or approval rules", /\bmerge (?:rules?|members|gate)\b|\bapproval rules?\b|\bMERGE_MEMBERS\b|\bbranch protection\b|\bauto-?merge\b|\bCODEOWNERS\b|\bHARBOR_ADMINS\b|\bLANE_OWNERS\b|\bwho (?:may|can) (?:approve|merge)\b/i],
  ["a database change", /\bmigrations?\b|\balter table\b|\bcreate table\b|\bdrop table\b|\bdatabase (?:schema|change)s?\b|\bschema changes?\b|\badd(?:s|ing)? (?:a )?columns?\b/i],
];

/** From the approved spec and its contract only. What it says is out of scope is not read. */
export function riskOf(spec: { title?: unknown; description?: unknown; acceptance?: unknown; evidence?: unknown; contracts?: unknown } | null | undefined): string[] {
  const s = spec ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const description = String(s.description ?? "").split(/^\s*out of scope:?/im)[0]!;
  const text = [String(s.title ?? ""), description, ...list(s.acceptance), ...list(s.evidence), String(s.contracts ?? "")].join("\n");
  // "No secrets in the log" is a promise not to touch them, so a word that is ruled out just before it doesn't count.
  const lines = text.split(/\n|(?<=[.;!?])\s+/);
  const touches = (re: RegExp) => lines.some((l) => [...l.matchAll(new RegExp(re.source, re.flags.replace("g", "") + "g"))].some((m) => !RULED_OUT.test(l.slice(Math.max(0, m.index - 50), m.index))));
  return [...new Set(RISKS.filter(([, re]) => touches(re)).map(([name]) => name))];
}
const RULED_OUT = /\b(?:no|not|never|without|nor|cannot|(?:do|does|is|are|must|should|ca|wo)n['’]t)\b[^,:]*$/i;

/** What a second yes was given to. A revised spec is a new question, so its key differs. */
export const riskText = (spec: { title?: unknown; description?: unknown; acceptance?: unknown; evidence?: unknown; contracts?: unknown }): string =>
  JSON.stringify([spec.title, spec.description, spec.acceptance, spec.evidence, spec.contracts ?? ""]);
export interface RiskNote { key: string; at: number; yes?: { by: string; at: number } }

/** The status line, only while something waits; "" otherwise. */
export function waitingLine(waits: { kind: WaitKind; detail?: string }[]): string {
  if (!waits.length) return "";
  const q = waits.filter((w) => w.kind === "queue");
  const parts = [
    ...(q.length ? [`${q.length} review queue${q[0]?.detail ? ` at ${q[0].detail}` : ""}`] : []),
    ...(waits.some((w) => w.kind === "money") ? [`${waits.filter((w) => w.kind === "money").length} money`] : []),
    ...(waits.some((w) => w.kind === "risk") ? [`${waits.filter((w) => w.kind === "risk").length} needs a second yes`] : []),
  ];
  return `Waiting to start: ${waits.length} (${parts.join(", ")})`;
}
