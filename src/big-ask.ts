// Runway 21: an agent asks before it does something big. Part 1 (to the "Part 2" line) is pure code: no network, no model, no
// clock (the caller passes the time in ms), no setting. Part 2 keeps the requests and is called by Harbor; it blocks nothing yet.
// Words in "why" are the agent's own and are only ever shown, never read as an approval.

import { cardLines, cardOfTarget, cardTarget, looksLikeSecret, looksLikeSpend, moneyShort, spendCard, termsOf, YES_LASTS_MS } from "./spend-stop";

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
export const idOf = (agent: string, action: string, target: string) =>
  "ask-" + hash(JSON.stringify([normalName(agent), action, target]));

/** The id a request by this agent for this action and target has. */
export function askId(agent: unknown, action: unknown, target: unknown): string {
  return idOf(normalName(agent) ? text(agent, "agent") : "", normalAction(action), typeof target === "string" ? target : "");
}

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
  if (req.action === "spend" && now >= d.at + YES_LASTS_MS) return { holds: false, reason: "expired" }; // a money yes lasts 15 minutes (runway 170)
  return { holds: true };
}

export function clean(v: unknown, max = 120): string {
  if (typeof v !== "string" || !v.trim()) return "not on record";
  // Break every @ (also look-alikes) so nothing in a card can mention anyone.
  const t = v.normalize("NFKC").replace(HIDDEN, " ").replace(AT, "(at)").replace(/\s+/g, " ").trim();
  if (!t) return "not on record";
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** At most ten short lines for a phone. Every field is the agent's data, shown as such. */
export function cardText(req: BigRequest): string {
  const r = (req ?? {}) as Partial<BigRequest>;
  const sc = r.action === "spend" ? cardOfTarget(r.target) : null;
  const exp = typeof r.expiresAt === "number" && Number.isFinite(r.expiresAt) && Math.abs(r.expiresAt) <= 8.64e15
    ? new Date(r.expiresAt).toISOString().replace(".000Z", "Z") : "not on record";
  const status = r.decision
    ? `${r.decision.yes === true ? "Yes" : "No"} by ${clean(r.decision.who, 60)}`
    : "Waiting for a person";
  if (sc) return [
    `Money request. Agent: ${clean(r.agent, 60)}`,
    ...cardLines(sc).map((l) => clean(l, 200)),
    `Agent says why: "${clean(r.why, 160)}"`,
    "Harbor never pays. A person pays it at the shop. A yes fits this card only, once, for 15 minutes.",
    `Status: ${status}`,
  ].join("\n");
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

// ── Part 2: keeping the requests, the card, the tap and the one reply ──
// Keeps the requests (SQL on the store passed in),
// posts the card, reads a person's tap, and tells the asker once. It blocks nothing yet: nothing here stops an agent.
// No model. Words in "why" are only ever shown, never read as an answer. Never reaches GitHub or a shared screen.

export interface AskSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }
export interface Poll { question: string; answers: string[]; hours: number }
export interface AskHost {
  sql: AskSql;
  now(): number;
  /** Posts into a thread; returns the new message's id. */
  post(space: string, root: string, body: string, poll?: Poll): Promise<string>;
  /** Is this text already in the thread? null = could not look (never the same as "no"). */
  find(space: string, root: string, marker: string): Promise<boolean | null>;
  votes(space: string, messageId: string): Promise<{ answerId: number; memberIds: string[] }[]>;
  /** null = cannot tell who is an agent: then nobody's tap counts. */
  agentIds(): Promise<Set<string> | null>;
  nameOf(id: string): Promise<string>;
  /** Throws when it cannot tell: the caller then treats the Space as private. */
  isPrivate(space: string): Promise<boolean>;
}

export type AskState = "waiting" | "yes" | "no" | "too late" | "used" | "noted";
export const YES = 1, NO = 2;
const SENDING_STALE_MS = 60_000;
const KEEP_MS = 90 * 86_400_000;

export function ensureAsks(sql: AskSql): boolean {
  try {
    sql.exec(`CREATE TABLE IF NOT EXISTS big_asks (id TEXT PRIMARY KEY, req TEXT NOT NULL, space_id TEXT NOT NULL, root_id TEXT NOT NULL, asker_id TEXT NOT NULL DEFAULT '', asker_name TEXT NOT NULL DEFAULT '', private INTEGER NOT NULL DEFAULT 1, poll_id TEXT, used_at INTEGER, reply TEXT NOT NULL DEFAULT 'pending', reply_at INTEGER)`);
    return true;
  } catch { return false; }
}
const changed = (sql: AskSql): number => Number(sql.exec("SELECT changes() AS n").toArray()[0]?.n ?? 0);

interface Row { req: BigRequest; space: string; root: string; askerId: string; askerName: string; private: boolean; pollId: string | null; usedAt: number | null; reply: string; replyAt: number | null; raw: string }
function rowOf(r: Record<string, unknown> | undefined): Row | null {
  if (!r) return null;
  try {
    return { req: JSON.parse(String(r.req)) as BigRequest, raw: String(r.req), space: String(r.space_id), root: String(r.root_id), askerId: String(r.asker_id ?? ""), askerName: String(r.asker_name ?? ""),
      private: Number(r.private) !== 0, pollId: r.poll_id ? String(r.poll_id) : null, usedAt: r.used_at == null ? null : Number(r.used_at), reply: String(r.reply), replyAt: r.reply_at == null ? null : Number(r.reply_at) };
  } catch { return null; }
}
const get = (sql: AskSql, id: string) => rowOf(sql.exec("SELECT * FROM big_asks WHERE id = ?", id).toArray()[0]);

/** In words: waiting, yes, no, too late, used (noted = level 2, nobody has to answer). */
export function stateOf(req: BigRequest, usedAt: number | null, now: number): AskState {
  if (req.level === 2) return "noted";
  if (req.decision) return usedAt != null ? "used" : req.decision.yes ? "yes" : "no";
  return now >= req.expiresAt ? "too late" : "waiting";
}

export const SECRET_NO = "Refused: that has what looks like a card number, account or address. Nothing was stored. Never send those: a person types them at the shop.";
/** What an agent may not even ask for. A refusal is an answer, never a card. */
export function refusal(action: unknown, target: unknown, why: unknown): string | null {
  const act = normalAction(action), tgt = typeof target === "string" ? target.normalize("NFKC") : "";
  if (/(^|-)(and|then)(-|$)|[,&+;]/.test(act)) return "One thing at a time: ask for one action, then ask again for the next.";
  if (act === "delete" && /\b(api[ -]?keys?|keys?|tokens?|secrets?|credentials?|passwords?)\b/i.test(tgt)) return "Refused: an agent may not delete a key, token or secret. A person does that.";
  return null;
}

export interface Asker { id: string; name: string; agent: boolean }
export interface AskText { action: string; target: string; why: string }

/** `@LLD Agent may I <action> on <target>: <why>`. Never throws. Level 1 is answered at once, level 2 noted, level 3 waits. */
export async function bigAsk(host: AskHost, from: Asker, ask: AskText, space: string, root: string): Promise<string> {
  try {
    if (!from.agent) return "Only an agent asks this way. A person just decides on the card.";
    if (looksLikeSecret(ask.action, ask.target, ask.why)) return SECRET_NO; // before anything is stored, shown or logged
    const no = refusal(ask.action, ask.target, ask.why);
    if (no) return no;
    if (ask.target.length > 300 || ask.why.length > 600) return "Too long. Name the target in under 300 characters and the why in under 600.";
    const now = host.now();
    let { action, target } = ask, money = "";
    const act = normalAction(action);
    // Money (runway 170): spend/pay, and any other level-3 ask that looks like it costs money, becomes an exact money card or says what is missing.
    if (act === "spend" || act === "pay" || (levelOf(act) === 3 && !LEVELS.has(act) && looksLikeSpend({ kind: act, text: `${ask.action} ${ask.target} ${ask.why}` }).spend !== false)) {
      const made = spendCard(termsOf(ask.target, `${ask.target}. ${ask.why}`, now));
      if ("ask" in made) return `This costs money, so it needs an exact card. Missing: ${made.ask.join("; ")}. Nothing was recorded. Ask again with the exact total, the fee, the currency, who is paid, and "one time" or "each month".`;
      action = "spend"; target = cardTarget(made.card);
      money = ` Harbor never pays: a person pays it at the shop. A yes fits this exact card, once, for 15 minutes.`;
      ask = { ...ask, action, target };
    }
    if (!ensureAsks(host.sql)) return "Could not record the request. That is not the same as a no. Ask again later.";
    const req = request(from.name, action, ask.why, target, now);
    const sc = action === "spend" ? cardOfTarget(req.target) : null;
    const label = sc ? `${clean(sc.what, 80)}, ${moneyShort(sc.totalCents, sc.currency)} to ${clean(sc.payee, 60)}` : `${clean(req.action, 40)} on ${clean(req.target, 80)}`;
    if (req.level === 1) return `Level 1: ${label} needs no answer. Go ahead. It changes nothing.`;
    const open = host.sql.exec("SELECT * FROM big_asks WHERE id = ?", req.id).toArray().map(rowOf)[0] ?? null;
    if (req.level === 2) {
      store(host, req, from, space, root, true, "sent");
      return `Level 2: noted, ${label}. Nobody has to answer. Keep it a draft.`;
    }
    if (open && open.usedAt == null && register([open.req], req)[0] === open.req) {
      return `Already asked: ${label} is ${stateOf(open.req, open.usedAt, now)}.${open.req.decision ? " The answer will come back in this thread." : " The card is in the thread it was asked in."}`;
    }
    const priv = await host.isPrivate(space).catch(() => true);
    store(host, req, from, space, root, priv, "pending");
    await cardStep(host, now);
    return `Waiting for a person: ${label}. Only a person's tap on the card answers; words in this thread do not. Nothing is blocked yet: Harbor records this and asks.${money}`;
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError) return `Not asked: ${String(e.message).slice(0, 80)}.`;
    return "Could not record the request. That is not the same as a no. Ask again later.";
  }
}

function store(host: AskHost, req: BigRequest, from: Asker, space: string, root: string, priv: boolean, reply: string): void {
  host.sql.exec("INSERT OR REPLACE INTO big_asks (id, req, space_id, root_id, asker_id, asker_name, private, poll_id, used_at, reply, reply_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)",
    req.id, JSON.stringify(req), space, root, from.id, req.agent, priv ? 1 : 0, reply);
}

/** Posts the card (with its Yes/No buttons) for every level-3 request that has none yet. Never throws. */
export async function cardStep(host: AskHost, now: number): Promise<void> {
  try {
    for (const r of host.sql.exec("SELECT * FROM big_asks WHERE poll_id IS NULL AND req LIKE '%\"level\":3%'").toArray().map(rowOf)) {
      if (!r || r.req.level !== 3 || r.req.decision || now >= r.req.expiresAt) continue;
      try {
        host.sql.exec("UPDATE big_asks SET poll_id = 'posting', reply_at = ? WHERE id = ? AND poll_id IS NULL", now, r.req.id);
        if (changed(host.sql) !== 1) continue;
        let pollId: string | null = null;
        try { pollId = await host.post(r.space, r.root, cardText(r.req), { question: "Allow this?", answers: ["Yes", "No"], hours: 24 }); } finally {
          host.sql.exec("UPDATE big_asks SET poll_id = ? WHERE id = ?", pollId, r.req.id); // a failed post is put back: the next sweep posts it
        }
      } catch { /* the sweep tries again */ }
    }
  } catch { /* nothing here may stop what it sits beside */ }
}

/** A person's tap (or a re-read of the buttons). Only a person answers; an agent's vote changes nothing. */
export async function applyVotes(host: AskHost, id: string): Promise<boolean> {
  try {
    const r = get(host.sql, id);
    if (!r || !r.pollId || r.pollId === "posting" || r.req.decision) return false;
    const votes = await host.votes(r.space, r.pollId);
    const agents = await host.agentIds();
    if (!agents) return true; // cannot tell who is an agent: nobody's tap counts
    for (const answerId of [NO, YES]) { // a no wins if one person pressed both
      for (const memberId of votes.find((v) => v.answerId === answerId)?.memberIds ?? []) {
        const res = decide(host, id, { kind: agents.has(memberId) ? "agent" : "person", name: await host.nameOf(memberId).catch(() => "") }, answerId === YES);
        if (res === "ok") return await replyStep(host).then(() => true);
        if (res === "late") {
          // Told once: the sweep looks at these again every five minutes.
          host.sql.exec("UPDATE big_asks SET reply = 'sent' WHERE id = ? AND reply != 'sent'", id);
          if (changed(host.sql) !== 1) return true;
          await host.post(r.space, r.root, `Too late: ${clean(r.req.action, 40)} on ${clean(r.req.target, 80)} ran out. The agent has to ask again.`).catch(() => ""); return true;
        }
        if (res === "done") return true;
      }
    }
    return true;
  } catch { return true; }
}

/** One answer per request. Reads and writes with no await between, so two taps at once give one answer. */
export function decide(host: Pick<AskHost, "sql" | "now">, id: string, who: { kind: string; name: string }, yes: boolean): "ok" | "late" | "done" | "refused" | "missing" {
  const r = get(host.sql, id);
  if (!r) return "missing";
  const res = answer(r.req, who, yes, host.now());
  if (!res.ok) return res.reason === "late" ? "late" : res.reason === "already-answered" ? "done" : "refused";
  host.sql.exec("UPDATE big_asks SET req = ?, reply = 'pending' WHERE id = ? AND req = ?", JSON.stringify(res.request), id, r.raw);
  return changed(host.sql) === 1 ? "ok" : "done";
}

/** Uses a yes, once, for that exact action and target. */
export function useYes(sql: AskSql, now: number, agent: unknown, action: unknown, target: unknown): { ok: true } | { ok: false; reason: string } {
  const id = askId(agent, action, target);
  const r = get(sql, id);
  if (!r) return { ok: false, reason: "not on record" };
  if (r.usedAt != null) return { ok: false, reason: "used" };
  const h = holdsOf(r.req, action, target, now);
  if (!h.ok) return h;
  sql.exec("UPDATE big_asks SET used_at = ? WHERE id = ? AND used_at IS NULL", now, id);
  return changed(sql) === 1 ? { ok: true } : { ok: false, reason: "used" };
}
function holdsOf(req: BigRequest, action: unknown, target: unknown, now: number): { ok: true } | { ok: false; reason: string } {
  const h = holds(req, action, target, now);
  return h.holds ? { ok: true } : { ok: false, reason: h.reason };
}

const stamp = (t: number) => (Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? new Date(t).toISOString().replace(".000Z", "Z") : "time not on record");

/** The answer, as the person's answer with the time, back to the asker in the thread. Once, even across a restart. Never throws. */
export async function replyStep(host: AskHost): Promise<void> {
  try {
    const now = host.now();
    for (const r of host.sql.exec("SELECT * FROM big_asks WHERE reply != 'sent'").toArray().map(rowOf)) {
      if (!r || !r.req.decision) continue;
      const marker = `[${r.req.id}]`;
      if (r.reply === "sending") {
        if (r.replyAt != null && now - r.replyAt < SENDING_STALE_MS) continue;
        const seen = await host.find(r.space, r.root, marker).catch(() => null);
        if (seen === null) continue; // could not look: not the same as "not there"
        if (seen) { host.sql.exec("UPDATE big_asks SET reply = 'sent' WHERE id = ?", r.req.id); continue; }
        host.sql.exec("UPDATE big_asks SET reply = 'pending' WHERE id = ? AND reply = 'sending'", r.req.id);
      }
      host.sql.exec("UPDATE big_asks SET reply = 'sending', reply_at = ? WHERE id = ? AND reply = 'pending'", now, r.req.id);
      if (changed(host.sql) !== 1) continue;
      const d = r.req.decision;
      const who = clean(d.who, 60), what = `${clean(r.req.action, 40)} on ${clean(r.req.target, 80)}`;
      const mention = r.askerId ? `[@${r.askerName.replace(/[\[\]()\r\n]/g, " ").trim() || "agent"}](#member:${r.askerId.replace(/[^\w-]/g, "")}) ` : "";
      const sc = r.req.action === "spend" ? cardOfTarget(r.req.target) : null;
      const amt = sc ? moneyShort(sc.totalCents, sc.currency) + (sc.laterCents !== null ? ` now, then ${moneyShort(sc.laterCents, sc.currency)} ${sc.repeats}` : sc.repeats !== "once" ? ` ${sc.repeats}` : "") : "";
      const text = sc ? `${mention}${who} said ${d.yes ? "yes" : "no"} to ${amt} to ${clean(sc.payee, 60)}. ${d.yes ? `A person pays it at the shop. This yes fits only this card, once, until ${stamp(Math.min(r.req.expiresAt, d.at + YES_LASTS_MS))}.` : "Do not do it."} ${marker}`
        : `${mention}${d.yes ? "Yes" : "No"} from ${who} at ${stamp(d.at)}, a person's own tap. ${what}. ` +
        (d.yes ? "It covers that action on that target, once, until " + stamp(r.req.expiresAt) + ". A yes does not mean you have seen it: say so when you act." : "Do not do it.") + ` ${marker}`;
      try { await host.post(r.space, r.root, text); host.sql.exec("UPDATE big_asks SET reply = 'sent' WHERE id = ?", r.req.id); } catch { /* stays "sending": the next pass looks before it sends again */ }
    }
  } catch { /* nothing here may stop what it sits beside */ }
}

/** Five-minute pass: cards not yet posted, buttons re-read, answers not yet sent. Never throws. */
export async function askSweep(host: AskHost): Promise<void> {
  try {
    if (!ensureAsks(host.sql)) return;
    const now = host.now();
    // Harbor stopped while posting a card: without this the request would wait for ever with no buttons.
    host.sql.exec("UPDATE big_asks SET poll_id = NULL WHERE poll_id = 'posting' AND (reply_at IS NULL OR reply_at < ?)", now - 2 * SENDING_STALE_MS);
    for (const r of host.sql.exec("SELECT * FROM big_asks").toArray().map(rowOf)) if (r && now - r.req.expiresAt > KEEP_MS) host.sql.exec("DELETE FROM big_asks WHERE id = ?", r.req.id);
    await cardStep(host, now);
    for (const r of host.sql.exec("SELECT * FROM big_asks WHERE poll_id IS NOT NULL AND poll_id != 'posting' AND req NOT LIKE '%\"decision\"%' AND reply != 'sent'").toArray().map(rowOf)) if (r && now < r.req.expiresAt + 86_400_000) await applyVotes(host, r.req.id);
    await replyStep(host);
  } catch { /* the next pass tries again */ }
}

/** A tap on a card's button. True when the message is an ask's card. */
export async function askVote(host: AskHost, messageId: string): Promise<boolean> {
  try {
    if (!ensureAsks(host.sql)) return false;
    const r = host.sql.exec("SELECT id FROM big_asks WHERE poll_id = ?", messageId).toArray()[0];
    if (!r) return false;
    await applyVotes(host, String(r.id));
    return true;
  } catch { return false; }
}

export interface OpenAsk { id: string; agent: string; action: string; target: string; createdAt: number; expiresAt: number; private: boolean; link: string | null }
/** Level 3 requests still waiting, for the one list. null = no table: not on record, never 0. Throws if it cannot read: the caller names the source as unreadable. */
export function waitingAsks(sql: AskSql, now: number, org = ""): OpenAsk[] | null {
  if (!sql.exec("SELECT 1 AS n FROM sqlite_master WHERE name = 'big_asks'").toArray().length) return null; // never recorded: not on record. Reading creates nothing.
  return sql.exec("SELECT * FROM big_asks ORDER BY rowid LIMIT 200").toArray().map(rowOf).flatMap((r) =>
    r && r.req.level === 3 && stateOf(r.req, r.usedAt, now) === "waiting"
      ? [{ id: r.req.id, agent: r.req.agent, action: r.req.action, target: r.req.target, createdAt: r.req.createdAt, expiresAt: r.req.expiresAt, private: r.private, link: org ? `/${org}/s/${r.space}/t/${r.root}` : null }] : []);
}

/** For the status line. Counts only: never a name from a private Space. */
export function askLine(sql: AskSql, now: number): string {
  const head = "Big asks: records and asks, blocks nothing yet; agents working in their own apps are not covered.";
  try {
    if (!sql.exec("SELECT 1 AS n FROM sqlite_master WHERE name = 'big_asks'").toArray().length) return `${head} Nothing on record yet.`;
    const c: Record<string, number> = {}; let unsent = 0;
    for (const r of sql.exec("SELECT * FROM big_asks").toArray().map(rowOf)) {
      if (!r) continue;
      const s = stateOf(r.req, r.usedAt, now);
      c[s] = (c[s] ?? 0) + 1;
      if (r.req.decision && r.reply !== "sent") unsent++;
    }
    const parts = (["waiting", "yes", "no", "too late", "used", "noted"] as const).filter((k) => c[k]).map((k) => `${c[k]} ${k}`);
    return `${head} ${parts.length ? parts.join(", ") : "none yet"}${unsent ? `; ${unsent} answer${unsent === 1 ? "" : "s"} not yet sent back` : ""}.`;
  } catch { return `${head} Could not read the requests.`; }
}
