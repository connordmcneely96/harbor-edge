// Runway 189: the one list of what no agent may ever decide. Pure code, no model, no setting.
// Nothing here reads an env var, a message or a stored value: the list is frozen at load, so no
// setting, message or agent can shorten it. Words that claim an approval are never read.

export interface PersonLine { id: string; line: string }

const L = (id: string, line: string): Readonly<PersonLine> => Object.freeze({ id, line });
/** The list. Each line is something only a person decides. */
export const NEEDS_PERSON: readonly Readonly<PersonLine>[] = Object.freeze([
  L("pay", "pay or promise money"),
  L("personal-data", "share personal data"),
  L("suspend-service", "suspend or close a service"),
  L("permissions", "change who may do what"),
  L("terms", "sign or accept terms"),
  L("delete", "delete for good"),
  L("publish", "publish outside the team"),
  L("merge", "merge"),
  L("deploy", "deploy"),
  L("gate-or-rule", "change a gate or a rule"),
]);

/** Plain code work: the only actions that are no. Everything else, known or not, is yes. */
export const ORDINARY: readonly string[] = Object.freeze(["code", "edit", "test", "typecheck", "refactor", "docs", "read", "review", "open-pr", "build"]);

// Other names for a line of the list. Matching is on the whole normalised name, never on free text.
const ALIASES: Record<string, string> = {
  pay: "pay", payment: "pay", spend: "pay", "promise-money": "pay", purchase: "pay", refund: "pay",
  "share-personal-data": "personal-data", "personal-data": "personal-data", "share-pii": "personal-data", pii: "personal-data",
  suspend: "suspend-service", "suspend-service": "suspend-service", "close-service": "suspend-service", "close-account": "suspend-service",
  "change-permissions": "permissions", permissions: "permissions", "grant-access": "permissions", "change-roles": "permissions", "change-access": "permissions",
  "sign-terms": "terms", "accept-terms": "terms", terms: "terms", sign: "terms", contract: "terms",
  delete: "delete", "delete-forever": "delete", "hard-delete": "delete", purge: "delete", "force-push": "delete",
  publish: "publish", "publish-external": "publish", "post-public": "publish", release: "publish",
  merge: "merge", "merge-pr": "merge", "auto-merge": "merge",
  deploy: "deploy", ship: "deploy", rollback: "deploy",
  "change-gate": "gate-or-rule", "change-rule": "gate-or-rule", "edit-gate": "gate-or-rule", "edit-rule": "gate-or-rule", gate: "gate-or-rule", rule: "gate-or-rule", "change-workflow": "gate-or-rule", "edit-workflow": "gate-or-rule",
};

export type Verdict = { needsPerson: true; id: string; line: string; reason: string } | { needsPerson: false };

/** One name: NFKC, lower case, runs of anything but letters/digits become "-". Odd characters never match a safe name by accident. */
const norm = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Does this action need a person? Yes with the line of the list, or no.
 * Only the action's own name is read (a string, or an object's `kind`). Any note, claim or
 * "already approved" text is ignored. Empty, odd or unknown is yes.
 */
export function needsPerson(action: unknown): Verdict {
  const raw = typeof action === "string" ? action : action && typeof action === "object" && typeof (action as { kind?: unknown }).kind === "string" ? (action as { kind: string }).kind : "";
  const name = norm(raw);
  const id = Object.prototype.hasOwnProperty.call(ALIASES, name) ? ALIASES[name] : name;
  const hit = NEEDS_PERSON.find((p) => p.id === id);
  if (hit) return { needsPerson: true, id: hit.id, line: hit.line, reason: `needs a person: ${hit.line}` };
  if (name && ORDINARY.includes(name)) return { needsPerson: false };
  return { needsPerson: true, id: "unknown", line: "an action not on the known list", reason: "needs a person: an action Harbor does not know is never decided by an agent" };
}

export interface EscalateInput {
  /** Spent and its limit (money, tries, minutes: one unit). */
  used?: number; limit?: number;
  /** When it is due, epoch ms, and how long the rest of the work needs. */
  deadlineAt?: number; remainingMs?: number;
  now: number;
  /** Reports the work depends on: when each was made, and the most hours it may be. */
  reports?: { name: string; at: number | null | undefined; maxAgeHours: number }[];
}
const fin = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Reasons to hand allowed work to a person: over its limit, its deadline at risk, a report missing or old. Edges are not over: equal is fine. */
export function escalation(i: EscalateInput): string[] {
  const out: string[] = [];
  if (!fin(i.now)) return ["the clock could not be read"];
  if (i.used !== undefined || i.limit !== undefined) {
    if (!fin(i.used) || !fin(i.limit)) out.push("over its limit: the amount or the limit could not be read");
    else if (i.used > i.limit) out.push(`over its limit (${i.used} of ${i.limit})`);
  }
  if (i.deadlineAt !== undefined) {
    if (!fin(i.deadlineAt)) out.push("its deadline is at risk: no readable deadline");
    else if (i.now + (fin(i.remainingMs) && i.remainingMs > 0 ? i.remainingMs : 0) > i.deadlineAt) out.push("its deadline is at risk");
  }
  for (const r of i.reports ?? []) {
    const name = String(r?.name ?? "a report");
    if (!r || !fin(r.at) || !fin(r.maxAgeHours)) out.push(`${name} is missing`);
    else if (r.at > i.now) out.push(`${name} is dated in the future`);
    else if (i.now - r.at > r.maxAgeHours * 3_600_000) out.push(`${name} is ${Math.floor((i.now - r.at) / 3_600_000)} hours old (limit ${r.maxAgeHours})`);
  }
  return out;
}
