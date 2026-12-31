// Runway 156, part 1: questions for a person, asked together.
// Pure code. No network, no model, no clock: the caller passes the time in.
// Part 2 (below) stores, sends and reads; src/intake.ts calls it.

import { scrub, type AttemptSql } from "./attempts";

export const MAX_PER_MESSAGE = 6;
export const NO_MERGES = "no merges yet";
export const NOT_UNDERSTOOD = "not understood";
export const NO_ANSWER = "no answer";
export const COULD_NOT_READ = "could not read";

export interface Ask {
  /** Stable: the normalized question, so a restart or a repeat finds the same ask. */
  id: string;
  by: string[];
  question: string;
  answers: string[];
  /** Index into `answers`. */
  suggested: number;
  why: string;
  /** What is stuck until this is answered. */
  stuck: string[];
  stopsWork: boolean;
  deadline?: number;
  /** Set by markSent. */
  sentAt?: number;
}

export interface AskInput {
  by: string;
  question: string;
  answers: string[];
  suggested: number;
  why: string;
  stuck?: string[];
  stopsWork?: boolean;
  deadline?: number;
}

export type AddResult =
  | { ok: true; added: boolean; list: Ask[]; ask: Ask }
  | { ok: false; error: string; list: Ask[] };

const clean = (s: unknown): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");

/** Same question = same words, ignoring case, spacing and punctuation. */
export function askKey(question: unknown): string {
  return clean(question).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function uniqNames(names: string[]): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const n of names) { const k = n.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(n); } }
  return out;
}
function uniqText(items: string[]): string[] {
  return [...new Set(items)];
}

/** Add an ask. The same question again (from another agent too) is one ask with every name. Never mutates `list`. */
export function addAsk(list: readonly Ask[], input: AskInput): AddResult {
  const keep = [...list];
  const bad = (error: string): AddResult => ({ ok: false, error, list: keep });
  if (!input || typeof input !== "object") return bad("no ask given");
  const by = clean(input.by), question = clean(input.question), key = askKey(question);
  if (!by) return bad("who is asking is missing");
  if (!key) return bad("the question is missing");
  if (!Array.isArray(input.answers)) return bad("answers are missing");
  const answers = input.answers.map(clean);
  if (answers.length < 2 || answers.length > 4) return bad("an ask needs two to four answers");
  if (answers.some((a) => !a)) return bad("an answer is empty");
  if (new Set(answers.map((a) => a.toLowerCase())).size !== answers.length) return bad("two answers are the same");
  if (!Number.isInteger(input.suggested) || input.suggested < 0 || input.suggested >= answers.length) return bad("the suggested answer is not one of the answers");
  const why = clean(input.why);
  if (!why) return bad("why it suggests that answer is missing");
  // Part 2 fix: a finite number past the Date range (8.64e15) passed here and then made batchText throw.
  if (input.deadline !== undefined && !(Number.isFinite(input.deadline) && Math.abs(input.deadline) <= 8.64e15)) return bad("the deadline is not a time");
  if (input.stuck !== undefined && !Array.isArray(input.stuck)) return bad("what is stuck must be a list");
  if (input.stopsWork !== undefined && typeof input.stopsWork !== "boolean") return bad("stopsWork must be true or false");
  const stuck = uniqText((input.stuck ?? []).map(clean).filter(Boolean));
  const stopsWork = input.stopsWork === true;

  const at = keep.findIndex((a) => a.id === key);
  if (at < 0) {
    const ask: Ask = { id: key, by: [by], question, answers, suggested: input.suggested, why, stuck, stopsWork, ...(input.deadline !== undefined ? { deadline: input.deadline } : {}) };
    return { ok: true, added: true, list: [...keep, ask], ask };
  }
  const old = keep[at];
  const deadline = input.deadline === undefined ? old.deadline : old.deadline === undefined ? input.deadline : Math.min(old.deadline, input.deadline);
  // The first asker's wording and answers stay; names, stuck work, stops-work and the earliest deadline are joined.
  const ask: Ask = { ...old, by: uniqNames([...old.by, by]), stuck: uniqText([...old.stuck, ...stuck]), stopsWork: old.stopsWork || stopsWork, ...(deadline !== undefined ? { deadline } : {}) };
  keep[at] = ask;
  return { ok: true, added: false, list: keep, ask };
}

/** Record that these asks went out at `now`. Never mutates `list`. */
export function markSent(list: readonly Ask[], ids: readonly string[], now: number): Ask[] {
  if (!Number.isFinite(now)) return [...list];
  const set = new Set(ids);
  return list.map((a) => (set.has(a.id) && a.sentAt === undefined ? { ...a, sentAt: now } : a));
}

export interface Rules {
  /** IANA zone for the send times and quiet hours, e.g. "America/Chicago". */
  tz: string;
  /** The set times, minutes after local midnight (0..1439). */
  sendTimes: number[];
  /** Quiet hours, minutes after local midnight. `from` is quiet, `to` is not. May cross midnight. */
  quiet?: { from: number; to: number } | null;
  /** An ask whose deadline is this close (or past) goes alone at once. */
  nearMs: number;
  /** What counts as urgent: never held by quiet hours. */
  urgent?: (ask: Ask) => boolean;
  /** When a set-time message last went out, if ever. */
  lastBatchAt?: number;
}

export type BatchResult =
  | {
      ok: true;
      /** Each inner list is one message: either one ask alone, or the set-time batch. */
      messages: Ask[][];
      /** Held back by quiet hours. */
      held: Ask[];
      /** Not due yet, or past the sixth. Counted by `.length`. */
      waiting: Ask[];
      quiet: boolean;
    }
  | { ok: false; error: string };

const isMinute = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 1440;

function localParts(ms: number, tz: string): { day: number; minute: number } {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { day: Math.floor(Date.UTC(p.year, p.month - 1, p.day) / 86_400_000), minute: (p.hour % 24) * 60 + p.minute };
}

function checkRules(rules: Rules, now: number): string | null {
  if (!Number.isFinite(now)) return "the time is not a time";
  if (!rules || typeof rules !== "object") return "no rules given";
  if (typeof rules.tz !== "string" || !rules.tz) return "the time zone is missing";
  try { localParts(now, rules.tz); } catch { return "the time zone is not known"; }
  if (!Array.isArray(rules.sendTimes) || !rules.sendTimes.length || !rules.sendTimes.every(isMinute)) return "set send times must be minutes from 0 to 1439";
  const q = rules.quiet;
  if (q != null && (!isMinute(q.from) || !isMinute(q.to) || q.from === q.to)) return "quiet hours must be two different minutes from 0 to 1439";
  if (!Number.isFinite(rules.nearMs) || rules.nearMs < 0) return "the near-deadline window must be zero or more";
  if (rules.lastBatchAt !== undefined && !Number.isFinite(rules.lastBatchAt)) return "the last send time is not a time";
  if (rules.urgent !== undefined && typeof rules.urgent !== "function") return "urgent must be a function";
  return null;
}

const inQuiet = (minute: number, q: { from: number; to: number }) => (q.from < q.to ? minute >= q.from && minute < q.to : minute >= q.from || minute < q.to);

function mostStuck(a: Ask, b: Ask, order: Map<Ask, number>): number {
  return b.stuck.length - a.stuck.length || (a.deadline ?? Infinity) - (b.deadline ?? Infinity) || order.get(a)! - order.get(b)!;
}

/** What to send now. Asks already sent are skipped. Never mutates `list`. */
export function batch(list: readonly Ask[], now: number, rules: Rules): BatchResult {
  const err = checkRules(rules, now);
  if (err) return { ok: false, error: err };
  const open = list.filter((a) => a.sentAt === undefined);
  const order = new Map(open.map((a, i) => [a, i] as const));
  const here = localParts(now, rules.tz);
  const quiet = !!rules.quiet && inQuiet(here.minute, rules.quiet);

  const urgent = (a: Ask) => !!rules.urgent?.(a);
  const alone = (a: Ask) => urgent(a) || a.stopsWork || (a.deadline !== undefined && a.deadline - now <= rules.nearMs);
  const messages: Ask[][] = [], held: Ask[] = [], waiting: Ask[] = [], rest: Ask[] = [];

  for (const a of open) {
    if (urgent(a)) messages.push([a]);
    else if (quiet) held.push(a);
    else if (alone(a)) messages.push([a]);
    else rest.push(a);
  }
  messages.sort((x, y) => mostStuck(x[0], y[0], order));

  if (!quiet && rest.length) {
    // Latest set time at or before now, as a local day*1440+minute key; due if nothing went out since.
    const times = [...rules.sendTimes].sort((a, b) => a - b);
    const today = times.filter((t) => t <= here.minute);
    const latest = today.length ? here.day * 1440 + today[today.length - 1] : (here.day - 1) * 1440 + times[times.length - 1];
    let due = true;
    if (rules.lastBatchAt !== undefined) {
      const l = localParts(rules.lastBatchAt, rules.tz);
      due = l.day * 1440 + l.minute < latest;
    }
    if (due) {
      rest.sort((a, b) => mostStuck(a, b, order));
      messages.push(rest.slice(0, MAX_PER_MESSAGE));
      waiting.push(...rest.slice(MAX_PER_MESSAGE));
    } else waiting.push(...rest);
  } else waiting.push(...rest);

  return { ok: true, messages, held, waiting, quiet };
}

const LETTERS = "abcd";

/** Numbered questions with lettered answers, so "1b 2a" answers two. */
export function batchText(asks: readonly Ask[]): string {
  return asks
    .map((a, i) => {
      const lines = [`${i + 1}. ${clean(a.question)}`];
      if (a.stuck.length) lines.push(`   Stuck until answered: ${a.stuck.map(clean).join("; ")}`);
      if (a.deadline !== undefined) lines.push(`   Deadline: ${new Date(a.deadline).toISOString()}`);
      a.answers.forEach((x, j) => lines.push(`   ${LETTERS[j]}) ${clean(x)}${j === a.suggested ? ` (suggested: ${clean(a.why)})` : ""}`));
      return lines.join("\n");
    })
    .join("\n\n");
}

export type Reading =
  | { id: string; state: "answered"; choice: number; letter: string }
  | { id: string; state: typeof NOT_UNDERSTOOD | typeof NO_ANSWER };

/**
 * Read "1b, 2a" back. Only `<number><letter>` is an answer; anything else is "not understood", never a guess.
 * An ask nobody mentioned is "no answer", unless the reply had words we could not tie to a question, then it is "not understood".
 */
export function readAnswers(text: unknown, asks: readonly Ask[]): { readings: Reading[]; unread: string[] } {
  const tokens = typeof text === "string" ? text.normalize("NFKC").toLowerCase().split(/[\s,;&]+|\band\b/).filter(Boolean) : [];
  const picks = new Map<number, Set<string>>(), badNums = new Set<number>(), unread: string[] = [];
  let stray = typeof text !== "string";
  for (const t of tokens) {
    const m = /^(\d{1,3})[.):-]?([a-z])$/.exec(t);
    if (!m) {
      unread.push(t);
      const n = /^(\d{1,3})/.exec(t);
      if (n) badNums.add(Number(n[1])); else stray = true;
      continue;
    }
    const n = Number(m[1]);
    if (!picks.has(n)) picks.set(n, new Set());
    picks.get(n)!.add(m[2]);
  }
  const readings: Reading[] = asks.map((a, i): Reading => {
    const n = i + 1, got = picks.get(n);
    if (badNums.has(n)) return { id: a.id, state: NOT_UNDERSTOOD };
    if (!got) return { id: a.id, state: stray ? NOT_UNDERSTOOD : NO_ANSWER };
    if (got.size !== 1) return { id: a.id, state: NOT_UNDERSTOOD };
    const letter = [...got][0], choice = LETTERS.indexOf(letter);
    if (choice < 0 || choice >= a.answers.length) return { id: a.id, state: NOT_UNDERSTOOD };
    return { id: a.id, state: "answered", choice, letter };
  });
  for (const n of picks.keys()) if (n < 1 || n > asks.length) unread.push(`${n}`);
  return { readings, unread };
}

/** Times a person was asked (questions sent), per merged pull request. No merges is a word, not a number. */
export function asksPerMerge(asks: unknown, merges: unknown): number | typeof NO_MERGES | typeof COULD_NOT_READ {
  if (!Array.isArray(asks)) return COULD_NOT_READ;
  if (typeof merges !== "number" || !Number.isInteger(merges) || merges < 0) return COULD_NOT_READ;
  if (merges === 0) return NO_MERGES;
  const sent = asks.filter((a) => a && typeof a === "object" && typeof (a as Ask).sentAt === "number").length;
  return sent / merges;
}

// ── Part 2: store the asks, send them together, read the answers back ─────────────────────────────────────────────────────
// Storage is the Durable Object's SQLite (the caller passes it in, so tests run it on node:sqlite); the three effects
// (post a message, one phone ping, who is a person) are ports. Nothing here throws to its caller.

export const TEAM = "team";
export const TZ = "America/Chicago";
/** 8:00, 12:00 and 17:00 in Texas. */
export const BATCH_TIMES = [8 * 60, 12 * 60, 17 * 60];
/** An ask due within two hours rings at once. */
export const NEAR_MS = 2 * 3_600_000;
/** A set-time message goes out only within this long after the set time (the tick runs every five minutes). */
export const GRACE_MS = 30 * 60_000;
/** A send that claimed its slot but never recorded a message id is given up after this long, so a question is never lost. */
export const STUCK_CLAIM_MS = 15 * 60_000;
export const RATE_DAYS = 28;
export const NOT_ON_RECORD = "not on record";
export const TEAM_RULES: Rules = { tz: TZ, sendTimes: BATCH_TIMES, nearMs: NEAR_MS };

export function ensureAsks(sql: AttemptSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS asks (id TEXT NOT NULL, scope TEXT NOT NULL, json TEXT NOT NULL, sent_at INTEGER, state TEXT NOT NULL DEFAULT 'open', answer TEXT, PRIMARY KEY (id, scope))");
  sql.exec("CREATE TABLE IF NOT EXISTS ask_origins (id TEXT NOT NULL, scope TEXT NOT NULL, space TEXT NOT NULL, root TEXT NOT NULL, PRIMARY KEY (id, scope, space, root))");
  sql.exec("CREATE TABLE IF NOT EXISTS ask_batches (space TEXT NOT NULL, msg TEXT NOT NULL, scope TEXT NOT NULL, ids TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (space, msg))");
  sql.exec("CREATE TABLE IF NOT EXISTS ask_claims (key TEXT PRIMARY KEY, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0)");
  sql.exec("CREATE TABLE IF NOT EXISTS ask_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
}

export interface AskPorts {
  /** Post in `space` (in thread `root` when given). Resolves to the new message's id; rejects when it was not posted. */
  post(space: string, root: string | null, body: string): Promise<string>;
  /** One phone ping. `alone` = one question that cannot wait. A private ping must carry no question words. */
  ping(p: { title: string; body: string; alone: boolean; private: boolean }): Promise<unknown>;
  teamSpace(): Promise<string>;
  /** true = a person, false = an agent or Harbor itself, null = could not tell (counts as no). */
  isPerson(memberId: string): Promise<boolean | null>;
}
export interface Source { space?: string; root?: string; private: boolean }

const scopeOf = (src: Source): string | null => (src.private ? src.space || null : TEAM);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function loadOpen(sql: AttemptSql, scope: string): Ask[] {
  return sql.exec("SELECT id, json, sent_at FROM asks WHERE scope = ? AND state = 'open' ORDER BY rowid", scope).toArray().map((r) => {
    const a = JSON.parse(String(r.json)) as Ask, s = num(r.sent_at);
    delete a.sentAt;
    return s === null ? a : { ...a, sentAt: s };
  });
}
function save(sql: AttemptSql, scope: string, a: Ask): void {
  const { sentAt: _s, ...rest } = a;
  sql.exec("INSERT INTO asks (id, scope, json) VALUES (?,?,?) ON CONFLICT(id, scope) DO UPDATE SET json = excluded.json", a.id, scope, JSON.stringify(rest));
}

export type Filed = { ok: true; added: boolean; ask: Ask; scope: string } | { ok: false; error: string };

/**
 * Keep one ask. A private Space's ask is kept under that Space and nowhere else; everything else is the team's. Words are
 * made safe first (no @, no secrets, no markup). The same question again, from anyone, is one ask. Synchronous, so two
 * events at once cannot both write. Never throws.
 */
export function fileAsk(sql: AttemptSql, src: Source, input: AskInput, now: number): Filed {
  try {
    if (!Number.isFinite(now)) return { ok: false, error: "the time is not a time" };
    if (!src || typeof src !== "object") return { ok: false, error: "no source given" };
    const scope = scopeOf(src);
    if (!scope) return { ok: false, error: "a private ask needs its Space" };
    if (!input || typeof input !== "object") return { ok: false, error: "no ask given" };
    ensureAsks(sql);
    const safe: AskInput = {
      ...input,
      by: scrub(input.by, 60),
      question: scrub(input.question, 300),
      answers: Array.isArray(input.answers) ? input.answers.map((x) => scrub(x, 80)) : (input.answers as never),
      why: scrub(input.why, 120),
      ...(Array.isArray(input.stuck) ? { stuck: input.stuck.map((x) => scrub(x, 80)) } : {}),
    };
    // A question that was answered before and comes again is a new ask.
    const key = askKey(safe.question);
    if (key && sql.exec("SELECT 1 AS n FROM asks WHERE id = ? AND scope = ? AND state <> 'open'", key, scope).toArray().length) {
      sql.exec("DELETE FROM asks WHERE id = ? AND scope = ?", key, scope);
      sql.exec("DELETE FROM ask_origins WHERE id = ? AND scope = ?", key, scope);
    }
    const r = addAsk(loadOpen(sql, scope), safe);
    if (!r.ok) return { ok: false, error: r.error };
    save(sql, scope, r.ask);
    if (src.space && src.root) sql.exec("INSERT OR IGNORE INTO ask_origins (id, scope, space, root) VALUES (?,?,?,?)", r.ask.id, scope, src.space, src.root);
    sql.exec("INSERT OR IGNORE INTO ask_meta (k, v) VALUES ('since', ?)", now);
    return { ok: true, added: r.added, ask: r.ask, scope };
  } catch (e) {
    return { ok: false, error: `could not keep the ask: ${String(e).slice(0, 120)}` };
  }
}

/** Minutes since the latest set time today in `tz`, or null when none has come yet today. */
export function sinceSetTime(now: number, rules: Pick<Rules, "tz" | "sendTimes">): number | null {
  const here = localParts(now, rules.tz), past = rules.sendTimes.filter((t) => t <= here.minute);
  return past.length ? here.minute - Math.max(...past) : null;
}
/** One key per local day and set time, so a restart in the same slot finds the send already made. */
export function slotKey(now: number, rules: Pick<Rules, "tz" | "sendTimes">): string {
  const here = localParts(now, rules.tz), times = [...rules.sendTimes].sort((a, b) => a - b), past = times.filter((t) => t <= here.minute);
  return past.length ? `${here.day}:${past[past.length - 1]}` : `${here.day - 1}:${times[times.length - 1]}`;
}

const near = (a: Ask, now: number, rules: Rules) => a.stopsWork || (a.deadline !== undefined && a.deadline - now <= rules.nearMs);

/** Take the one-time claim for a key. A claim never finished within STUCK_CLAIM_MS is taken over. Synchronous. */
function claim(sql: AttemptSql, key: string, now: number): boolean {
  const old = sql.exec("SELECT at, done FROM ask_claims WHERE key = ?", key).toArray()[0];
  if (old) {
    if (Number(old.done) || now - Number(old.at) < STUCK_CLAIM_MS) return false;
    sql.exec("UPDATE ask_claims SET at = ? WHERE key = ?", now, key);
    return true;
  }
  sql.exec("INSERT INTO ask_claims (key, at, done) VALUES (?,?,0)", key, now);
  return true;
}
const unclaim = (sql: AttemptSql, key: string) => { try { sql.exec("DELETE FROM ask_claims WHERE key = ? AND done = 0", key); } catch { /* nothing to give back */ } };

export interface Sent { messages: number; asks: number }

/**
 * Send what is due. One ask that stops all work, or is due within two hours, goes alone at once. The rest go together in one
 * message, only within half an hour after 8:00, 12:00 or 17:00 Texas time, at most six, once per slot even after a restart.
 * A private Space's asks go only into that Space. `aloneOnly` (used right after an ask is filed) never sends the set-time message.
 * One ping per message. A post that fails leaves its asks unsent for the next tick; a ping that fails never undoes a post.
 */
export async function sendDue(sql: AttemptSql, ports: AskPorts, now: number, opts: { aloneOnly?: boolean; rules?: Rules } = {}): Promise<Sent | { error: string }> {
  const out: Sent = { messages: 0, asks: 0 };
  try {
    ensureAsks(sql);
    const rules = opts.rules ?? TEAM_RULES;
    const scopes = sql.exec("SELECT DISTINCT scope FROM asks WHERE state = 'open' AND sent_at IS NULL").toArray().map((r) => String(r.scope));
    for (const scope of scopes) {
      try {
        const last = num(sql.exec("SELECT v FROM ask_meta WHERE k = ?", `last:${scope}`).toArray()[0]?.v);
        const r = batch(loadOpen(sql, scope), now, { ...rules, ...(last !== null ? { lastBatchAt: last } : {}) });
        if (!r.ok) return { error: r.error };
        const inWindow = (sinceSetTime(now, rules) ?? Infinity) * 60_000 <= GRACE_MS;
        const priv = scope !== TEAM;
        let space: string | null = null;
        for (const msg of r.messages) {
          const alone = near(msg[0]!, now, rules);
          if (!alone && (opts.aloneOnly || !inWindow)) continue;
          const key = alone ? `alone:${scope}:${msg[0]!.id}` : `batch:${scope}:${slotKey(now, rules)}`;
          if (!claim(sql, key, now)) continue;
          let id: string;
          try {
            space ??= priv ? scope : await ports.teamSpace();
            const head = alone ? "⏸ One question that cannot wait:" : `Questions for you (${msg.length}${r.waiting.length ? `, ${r.waiting.length} more wait for the next time` : ""}). Reply in this thread like "1b 2a".`;
            id = await ports.post(space, null, `${head}\n\n${batchText(msg)}`);
            if (typeof id !== "string" || !id) throw new Error("no message id");
          } catch { unclaim(sql, key); continue; }
          const keep = space!;
          for (const a of msg) sql.exec("UPDATE asks SET sent_at = ? WHERE id = ? AND scope = ? AND sent_at IS NULL", now, a.id, scope);
          sql.exec("INSERT OR REPLACE INTO ask_batches (space, msg, scope, ids, at) VALUES (?,?,?,?,?)", keep, id, scope, JSON.stringify(msg.map((a) => a.id)), now);
          sql.exec("UPDATE ask_claims SET done = 1 WHERE key = ?", key);
          if (!alone) sql.exec("INSERT INTO ask_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", `last:${scope}`, now);
          out.messages++; out.asks += msg.length;
          try {
            await ports.ping(alone
              ? { title: "⏸ A question cannot wait", body: priv ? "Open the thread in your Space to answer." : scrub(msg[0]!.question, 200), alone: true, private: priv }
              : { title: `${msg.length} question${msg.length === 1 ? "" : "s"} for you`, body: priv ? "Open your Space to answer." : `Reply "1b 2a" in the #team thread. First: ${scrub(msg[0]!.question, 120)}`, alone: false, private: priv });
          } catch { /* the message is out; a failed ping must not undo it */ }
        }
      } catch { /* one scope's trouble never stops the others */ }
    }
    return out;
  } catch (e) {
    return { error: `could not send: ${String(e).slice(0, 120)}` };
  }
}

/** A question, kept and (when it cannot wait) sent now. Resolves true when it is an ask now. Never throws. */
export async function fileAndSend(sql: AttemptSql, ports: AskPorts, src: Source, input: AskInput, now: number): Promise<boolean> {
  const f = fileAsk(sql, src, input, now);
  if (!f.ok) return false;
  await sendDue(sql, ports, now, { aloneOnly: true });
  return true;
}

// ── turn a blocked question into an ask, only when it really has the answers ─────────────────────────────────────────────

export interface Offer { question: string; answers: string[]; suggested: number; why: string; stopsWork: boolean; deadline?: number }

const STOPS = /\b(stops? all work|all work (?:is |has )?(?:stopped|blocked)|nothing (?:can|will) (?:go on|proceed|continue|move))\b/i;
const DEADLINE = /\bdeadline:?\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)/i;

/**
 * Read lettered answers and a suggestion out of a question: "Which key? a) old b) new (suggested: b because it is shorter)".
 * Needs two to four answers lettered a, b, c, d in order AND a suggestion with its reason. Anything else is free words:
 * null, and the caller keeps the question's own ping. Never makes an answer up.
 */
export function offerOf(text: unknown): Offer | null {
  const s = clean(text);
  if (!s) return null;
  // "(suggested: b because …)" may be followed by other words; without brackets the reason runs to the end.
  const sug = /\(\s*suggested\s*:?\s*([a-d])\b[\s,:;.–—-]*([^)]*)\)/i.exec(s) ?? /\bsuggested\s*:?\s*([a-d])\b[\s,:;.–—-]*(.*)$/i.exec(s);
  if (!sug || !clean(sug[2])) return null;
  const body = s.slice(0, sug.index), marks = [...body.matchAll(/(?:^|\s)([a-d])\)\s+/gi)];
  if (marks.length < 2 || marks.length > 4 || marks.some((m, i) => m[1]!.toLowerCase() !== LETTERS[i])) return null;
  const question = clean(body.slice(0, marks[0]!.index));
  const answers = marks.map((m, i) => clean(body.slice(m.index! + m[0].length, i + 1 < marks.length ? marks[i + 1]!.index : undefined)));
  const suggested = LETTERS.indexOf(sug[1]!.toLowerCase());
  if (!question || suggested >= answers.length || answers.some((a) => !a)) return null;
  const d = DEADLINE.exec(s), deadline = d ? Date.parse(d[1]!) : NaN;
  return { question, answers, suggested, why: clean(sug[2]), stopsWork: STOPS.test(s), ...(Number.isFinite(deadline) ? { deadline } : {}) };
}

/** A blocked build or hand-over line. True = kept as an ask; false = free words, the caller keeps its own ping as now. */
export async function askBlocked(sql: AttemptSql, ports: AskPorts, src: Source, b: { by: string; task: string; question: string }, now: number): Promise<boolean> {
  const o = offerOf(b.question);
  if (!o) return false;
  return fileAndSend(sql, ports, src, { by: b.by || "An agent", question: o.question, answers: o.answers, suggested: o.suggested, why: o.why, stuck: b.task ? [b.task] : [], stopsWork: o.stopsWork, ...(o.deadline !== undefined ? { deadline: o.deadline } : {}) }, now);
}

// ── hear a reply ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Reply { messageId: string; authorId: string; body: string; spaceId: string; threadRootId: string }
export type Heard = "not ours" | "not a person" | "answered" | "left the batch" | "nothing to read" | "said not understood" | "failed";

/**
 * A person's reply. In a set-time message's thread: "1b 2a" is read with readAnswers and each answer goes to the thread its
 * question came from; what was not understood is said once. In a question's own thread: that question leaves the batch.
 * An agent's reply, or one from someone who cannot be told apart from an agent, answers nothing. Never throws.
 */
export async function hearAskReply(sql: AttemptSql, m: Reply, ports: AskPorts, now: number): Promise<Heard> {
  try {
    if (!m || typeof m.body !== "string" || !m.spaceId || !m.threadRootId || !m.messageId || !m.authorId) return "not ours";
    ensureAsks(sql);
    const bt = sql.exec("SELECT scope, ids FROM ask_batches WHERE space = ? AND msg = ?", m.spaceId, m.threadRootId).toArray()[0];
    const own = bt ? [] : sql.exec("SELECT o.id AS id, o.scope AS scope FROM ask_origins o JOIN asks a ON a.id = o.id AND a.scope = o.scope WHERE o.space = ? AND o.root = ? AND a.state = 'open'", m.spaceId, m.threadRootId).toArray();
    if (!bt && !own.length) return "not ours";
    if ((await ports.isPerson(m.authorId)) !== true) return "not a person";

    if (!bt) {
      for (const o of own) sql.exec("UPDATE asks SET state = 'thread' WHERE id = ? AND scope = ? AND state = 'open'", o.id, o.scope);
      return "left the batch";
    }
    const scope = String(bt.scope), ids = JSON.parse(String(bt.ids)) as string[];
    const rows = ids.map((id) => sql.exec("SELECT json, state FROM asks WHERE id = ? AND scope = ?", id, scope).toArray()[0]);
    if (rows.some((r) => !r)) return "failed";
    const asks = rows.map((r) => JSON.parse(String(r!.json)) as Ask), read = readAnswers(m.body, asks);
    let answered = 0;
    const failed: string[] = [], lost: string[] = [];
    for (const [i, r] of read.readings.entries()) {
      if (r.state !== "answered" || String(rows[i]!.state) !== "open") continue;
      const a = asks[i]!;
      sql.exec("UPDATE asks SET state = 'answered', answer = ? WHERE id = ? AND scope = ? AND state = 'open'", `${r.letter}) ${a.answers[r.choice]}`, a.id, scope);
      const origins = sql.exec("SELECT space, root FROM ask_origins WHERE id = ? AND scope = ?", a.id, scope).toArray();
      let told = 0;
      for (const o of origins) {
        try { await ports.post(String(o.space), String(o.root), `✅ Answer to "${scrub(a.question, 160)}": ${r.letter}) ${scrub(a.answers[r.choice], 120)}`); told++; } catch { /* counted below */ }
      }
      if (origins.length && !told) { sql.exec("UPDATE asks SET state = 'open', answer = NULL WHERE id = ? AND scope = ?", a.id, scope); failed.push(String(i + 1)); } else answered++;
      if (!origins.length) lost.push(String(i + 1));
    }
    const bad = read.readings.flatMap((r, i) => (r.state === NOT_UNDERSTOOD && String(rows[i]!.state) === "open" ? [String(i + 1)] : []));
    const parts: string[] = [];
    if (bad.length) parts.push(`I did not understand the answer to ${bad.join(", ")}`);
    if (read.unread.length) parts.push(`I could not read: ${read.unread.slice(0, 5).map((x) => scrub(x, 20)).join(" ")}`);
    if (failed.length) parts.push(`I could not pass on ${failed.join(", ")}; reply again`);
    if (lost.length) parts.push(`${lost.join(", ")} had no thread to go back to, so the answer stays here`);
    if (parts.length && claim(sql, `unread:${m.spaceId}:${m.messageId}`, now)) {
      try { await ports.post(m.spaceId, m.threadRootId, `${parts.join(". ")}. Reply like "1b 2a".`); sql.exec("UPDATE ask_claims SET done = 1 WHERE key = ?", `unread:${m.spaceId}:${m.messageId}`); } catch { unclaim(sql, `unread:${m.spaceId}:${m.messageId}`); }
      return answered ? "answered" : "said not understood";
    }
    return answered ? "answered" : "nothing to read";
  } catch {
    return "failed";
  }
}

// ── the Bridge row ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Questions asked per merged pull request, last RATE_DAYS. Four different answers: a number; "no merges yet"; "not on record"
 * (nothing was ever kept, so 0 would be a guess); "could not read" (GitHub or the table). `merges` null = GitHub could not be read.
 */
export function askRate(sql: AttemptSql, merges: unknown, now: number): number | typeof NO_MERGES | typeof NOT_ON_RECORD | typeof COULD_NOT_READ {
  try {
    if (typeof merges !== "number" || !Number.isFinite(now)) return COULD_NOT_READ;
    ensureAsks(sql);
    if (sql.exec("SELECT 1 AS n FROM ask_meta WHERE k = 'since'").toArray().length === 0) return NOT_ON_RECORD;
    const sent = sql.exec("SELECT sent_at FROM asks WHERE sent_at IS NOT NULL AND sent_at > ? AND sent_at <= ?", now - RATE_DAYS * 86_400_000, now).toArray().map((r) => ({ sentAt: Number(r.sent_at) }));
    const v = asksPerMerge(sent, merges);
    return typeof v === "number" ? Math.round(v * 100) / 100 : v;
  } catch { return COULD_NOT_READ; }
}
