// Runway 21, part 1: an agent asks before it does something big. Pure code: no network, no model, no
// clock (the caller passes the time in ms), no setting. Nothing here is called by Harbor yet.
// Words in "why" are the agent's own and are only ever shown, never read as an approval.

export type Level = 1 | 2 | 3;

export const ASK_TTL_MS = 24 * 3_600_000;

// Known actions. Anything not named here, or not a string, is level 3.
const LEVELS: ReadonlyMap<string, Level> = new Map<string, Level>([
  ["read", 1], ["list", 1], ["view", 1], ["search", 1], ["fetch", 1],
  ["draft", 2], ["comment-draft", 2], ["propose", 2], ["write-draft", 2],
  ["merge", 3], ["deploy", 3], ["delete", 3], ["spend", 3], ["pay", 3], ["send", 3],
  ["publish", 3], ["change-setting", 3],
]);

const IF_YES: Record<string, [string, string]> = {
  merge: ["The change goes into main.", "Revert the merge in a new pull request."],
  deploy: ["The new version goes live.", "Roll back to the previous version."],
  delete: ["The target is deleted.", "It cannot be undone."],
  spend: ["Money is spent.", "Harbor cannot get it back."],
  pay: ["Money is spent.", "Harbor cannot get it back."],
  send: ["A message leaves the team.", "It cannot be unsent."],
  publish: ["It becomes public.", "Take it down; copies may remain."],
  "change-setting": ["A setting changes.", "Put the old value back."],
  read: ["Nothing changes.", "Nothing to undo."],
  list: ["Nothing changes.", "Nothing to undo."],
  view: ["Nothing changes.", "Nothing to undo."],
  search: ["Nothing changes.", "Nothing to undo."],
  fetch: ["Nothing changes.", "Nothing to undo."],
  draft: ["A draft is saved; nothing goes out.", "Delete the draft."],
};

// Invisible and control characters (incl. bidi overrides, zero-width) never count as part of a name.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const AT = /[@＠﹫]/g;

/** Action name as compared: NFKC, no hidden characters, lower case, words joined with "-". */
export function normalAction(action: unknown): string {
  if (typeof action !== "string") return "";
  return action.normalize("NFKC").replace(HIDDEN, "").trim().toLowerCase().replace(/[\s_]+/g, "-");
}

function normalName(name: unknown): string {
  if (typeof name !== "string") return "";
  return name.normalize("NFKC").replace(HIDDEN, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 1 read, 2 draft, 3 anything else. An unknown, empty or odd action is 3. */
export function levelOf(action: unknown): Level {
  return LEVELS.get(normalAction(action)) ?? 3;
}

export interface Decision { who: string; yes: boolean; at: number }
export interface BigRequest {
  id: string;
  agent: string;
  action: string;
  level: Level;
  why: string;
  target: string;
  ifYes: string;
  undo: string;
  createdAt: number;
  expiresAt: number;
  decision?: Decision;
}
export interface Who { kind?: unknown; name?: unknown }

function hash(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
const idOf = (agent: string, action: string, target: string) =>
  "ask-" + hash(JSON.stringify([normalName(agent), action, target]));

function text(v: unknown, what: string): string {
  if (typeof v !== "string") throw new TypeError(`${what} must be text`);
  const t = v.replace(HIDDEN, "").trim();
  if (!t) throw new RangeError(`${what} is empty`);
  return t;
}

/** One card's worth. The same agent, action and target is the same id, so asking twice is one request. */
export function request(agent: unknown, action: unknown, why: unknown, target: unknown, now: unknown): BigRequest {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new TypeError("now must be a finite number of ms");
  const a = text(agent, "agent");
  const act = normalAction(action);
  if (!act) throw new RangeError("action is empty");
  if (typeof target !== "string" || !target.replace(HIDDEN, "").trim()) throw new RangeError("target is empty");
  // why may be empty text: it is only context. A non-string is still refused.
  if (typeof why !== "string") throw new TypeError("why must be text");
  const [ifYes, undo] = IF_YES[act] ?? [`Runs "${act}" on the target.`, "No known way to undo it."];
  return {
    id: idOf(a, act, target), agent: a, action: act, level: levelOf(act), why, target, ifYes, undo,
    createdAt: now, expiresAt: now + ASK_TTL_MS,
  };
}

/** Keep one request per id: the one already on record wins, until it has run out. Then the new one takes its place, or it could never be asked again. */
export function register(open: readonly BigRequest[], req: BigRequest): BigRequest[] {
  if (open.some((r) => r.id === req.id && r.expiresAt > req.createdAt)) return [...open];
  return [...open.filter((r) => r.id !== req.id), req];
}

export type Refusal = "agent" | "unknown-sender" | "late" | "already-answered" | "bad-time" | "bad-request";
export type AnswerResult = { ok: true; request: BigRequest } | { ok: false; reason: Refusal };

function sound(r: BigRequest): boolean {
  return !!r && typeof r === "object" && typeof r.agent === "string" && typeof r.action === "string" &&
    typeof r.target === "string" && Number.isFinite(r.createdAt) && r.expiresAt === r.createdAt + ASK_TTL_MS &&
    r.id === idOf(r.agent, r.action, r.target);
}

/** Only a named person counts, once, before the request runs out. Returns a new request; never changes the old one. */
export function answer(req: BigRequest, who: Who | null | undefined, yes: unknown, now: unknown): AnswerResult {
  if (!sound(req)) return { ok: false, reason: "bad-request" };
  if (typeof now !== "number" || !Number.isFinite(now) || now < req.createdAt) return { ok: false, reason: "bad-time" };
  const name = normalName(who?.name);
  if (who?.kind === "agent" || (name && name === normalName(req.agent))) return { ok: false, reason: "agent" };
  if (who?.kind !== "person" || !name) return { ok: false, reason: "unknown-sender" };
  if (typeof yes !== "boolean") return { ok: false, reason: "bad-request" };
  if (req.decision) return { ok: false, reason: "already-answered" };
  if (now >= req.expiresAt) return { ok: false, reason: "late" };
  const shown = String(who.name).replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  return { ok: true, request: { ...req, decision: { who: shown, yes, at: now } } };
}

export type Holds =
  | { holds: true }
  | { holds: false; reason: "no-answer" | "no" | "other-action" | "target-changed" | "expired" | "bad-request" };

/** Does a recorded yes cover this action on this exact target right now? */
export function holds(req: BigRequest, action: unknown, target: unknown, now: unknown): Holds {
  if (!sound(req) || typeof now !== "number" || !Number.isFinite(now)) return { holds: false, reason: "bad-request" };
  const d = req.decision;
  if (!d) return { holds: false, reason: "no-answer" };
  if (d.yes !== true) return { holds: false, reason: "no" };
  if (normalAction(action) !== req.action) return { holds: false, reason: "other-action" };
  if (target !== req.target) return { holds: false, reason: "target-changed" };
  if (now >= req.expiresAt) return { holds: false, reason: "expired" };
  return { holds: true };
}

function clean(v: unknown, max = 120): string {
  if (typeof v !== "string" || !v.trim()) return "not on record";
  // Break every @ (also look-alikes) so nothing in a card can mention anyone.
  const t = v.normalize("NFKC").replace(HIDDEN, " ").replace(AT, "(at)").replace(/\s+/g, " ").trim();
  if (!t) return "not on record";
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** At most ten short lines for a phone. Every field is the agent's data, shown as such. */
export function cardText(req: BigRequest): string {
  const r = (req ?? {}) as Partial<BigRequest>;
  const exp = typeof r.expiresAt === "number" && Number.isFinite(r.expiresAt) && Math.abs(r.expiresAt) <= 8.64e15
    ? new Date(r.expiresAt).toISOString().replace(".000Z", "Z") : "not on record";
  const status = r.decision
    ? `${r.decision.yes === true ? "Yes" : "No"} by ${clean(r.decision.who, 60)}`
    : "Waiting for a person";
  return [
    `Level ${r.level === 1 || r.level === 2 ? r.level : 3} request`,
    `Agent: ${clean(r.agent, 60)}`,
    `Wants to: ${clean(r.action, 60)}`,
    `On: ${clean(r.target)}`,
    `Agent says why: "${clean(r.why, 160)}"`,
    `If yes: ${clean(r.ifYes)}`,
    `Undo: ${clean(r.undo)}`,
    `Runs out: ${exp}`,
    `Status: ${status}`,
  ].join("\n");
}
