// Runway 156, part 1: questions for a person, asked together.
// Pure code. No network, no model, no clock: the caller passes the time in.
// Nothing in Harbor calls this yet.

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
  if (input.deadline !== undefined && !Number.isFinite(input.deadline)) return bad("the deadline is not a time");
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
