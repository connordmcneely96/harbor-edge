// Catch-up for one person (runway 286, part 1). Pure code: no model, no network; the caller passes the clock in.
//
// Input fields, one name each:
//   person: { id, name?, lastMessageAt? } — lastMessageAt null or missing means "not on record" (shows the last 24 hours).
//   events: { at, what, routine? } — routine events are counted, not listed.
//   waiting: { changes?, evidence?, risk?, choice?, undo?, at?, private?, owner?, decision?, closed?, date?,
//              used?, limit?, deadlineAt?, remainingMs?, reports? }.
// A list that isn't a list was not read. It says so, and is never shown as "nothing".
// Each missing part prints "unknown"; a missing owner prints "no owner".
// Over-limit, deadline and report checks use escalation() in src/needs-person.ts (equal is not over).

import { scrub } from "./attempts";
import { escalation, type EscalateInput } from "./needs-person";
import { applyLater, type ReviewQueue } from "./review-queue";

export interface CatchUpPerson { id: string; name?: string; lastMessageAt?: number | null }
export interface CatchUpEvent { at: number; what: string; routine?: boolean }
export interface CatchUpWaiting extends Pick<EscalateInput, "used" | "limit" | "deadlineAt" | "remainingMs" | "reports"> {
  changes?: string | null;
  evidence?: string | null;
  risk?: string | null;
  choice?: string | null;
  undo?: string | null;
  at?: number | null;
  private?: boolean;
  owner?: string | null;
  decision?: boolean;
  closed?: boolean;
  date?: number | null;
}

const DAY = 24 * 3_600_000;
const SHOW = 7;
const EVENT_WORDS = 90;

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const textOf = (v: unknown, max = 160): string => (typeof v === "string" ? scrub(v, max) : "");
const part = (v: unknown, max = 160): string => textOf(v, max) || "unknown";
const dayOf = (at: unknown): string => {
  if (typeof at !== "number" || !Number.isFinite(at)) return "unknown";
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toISOString().slice(0, 10);
};
const ownerOf = (w: CatchUpWaiting): string => (typeof w.owner === "string" && w.owner.trim() ? scrub(w.owner, 60) : "no owner");
/** The caller gives one thing in the singular: "small merge", "reply". */
const plural = (label: string, n: number): string =>
  n === 1 || /s$/i.test(label) ? label : /[^aeiou]y$/i.test(label) ? `${label.slice(0, -1)}ies` : /(?:ch|sh|x)$/i.test(label) ? `${label}es` : `${label}s`;

function tierOf(w: CatchUpWaiting, now: number): number {
  const input: EscalateInput = { now };
  if (w.used != null) input.used = w.used;
  if (w.limit != null) input.limit = w.limit;
  if (w.deadlineAt != null) input.deadlineAt = w.deadlineAt;
  if (w.remainingMs != null) input.remainingMs = w.remainingMs;
  if (Array.isArray(w.reports)) input.reports = w.reports;
  const reasons = escalation(input);
  if (reasons.some((r) => r.startsWith("over its limit"))) return 0;
  if (reasons.some((r) => r.startsWith("its deadline"))) return 1;
  if (reasons.some((r) => !r.startsWith("the clock"))) return 2;
  return 3;
}

function eventSummary(events: CatchUpEvent[], last: number | null, now: number): string {
  const cutoff = last === null ? now - DAY : last;
  const changed = events
    .filter((e) => e && typeof e === "object" && Number.isFinite(e.at) && textOf(e.what))
    .filter((e) => (last === null ? e.at >= cutoff && e.at <= now : e.at > cutoff && e.at <= now))
    .sort((a, b) => a.at - b.at);

  const head = last === null ? "I don't know when you were last here." : "";
  if (!changed.length) {
    return last === null
      ? `${head} Nothing changed in the last 24 hours.`
      : "Nothing changed since your last message.";
  }

  const listed: string[] = [];
  const routine = new Map<string, number>();
  for (const e of changed) {
    const what = textOf(e.what, 100);
    if (e.routine) routine.set(what, (routine.get(what) ?? 0) + 1);
    else listed.push(what);
  }
  const parts = [...listed];
  for (const [what, n] of routine) parts.push(`${n} ${plural(what, n)}`);

  const prefix = last === null ? `${head} Last 24 hours: ` : "Since your last message: ";
  let count = words(prefix);
  const kept: string[] = [];
  let left = 0;
  for (const p of parts) {
    const w = words(p);
    if (count + w + (kept.length ? 1 : 0) <= EVENT_WORDS) {
      kept.push(p);
      count += w + (kept.length > 1 ? 1 : 0);
    } else left++;
  }
  if (left) kept.push(`and ${left} more`);
  if (!kept.length) return `${last === null ? head + " " : ""}There was more change than fits here.`;
  return `${prefix}${kept.join("; ")}.`;
}

/** One person's catch-up: what changed since their last message, then what waits for them (seven at most). */
export function catchUp(person: CatchUpPerson, events: CatchUpEvent[] | null, waiting: CatchUpWaiting[] | null, now: number): string {
  const me = person && typeof person === "object" ? person : ({} as CatchUpPerson);
  const last = typeof me.lastMessageAt === "number" && Number.isFinite(me.lastMessageAt) ? me.lastMessageAt : null;
  const head = Array.isArray(events) ? eventSummary(events, last, now) : "I could not read what changed.";
  if (!Array.isArray(waiting)) return `${head} I could not read what waits for you.`;

  const list = waiting
    .filter((w): w is CatchUpWaiting => !!w && typeof w === "object")
    .filter((w) => !w.closed)
    .filter((w) => !w.private || (typeof me.id === "string" && !!me.id && w.owner === me.id))
    .map((w, i) => ({ w, i, tier: tierOf(w, now) }))
    .sort((a, b) => a.tier - b.tier
      || ((typeof a.w.at === "number" && Number.isFinite(a.w.at) ? a.w.at : Infinity)
        - (typeof b.w.at === "number" && Number.isFinite(b.w.at) ? b.w.at : Infinity))
      || a.i - b.i)
    .map((x) => x.w);

  if (!list.length) return `${head} Nothing waits for you.`;

  const shown = list.slice(0, SHOW);
  const lines = [head, "", `Waiting for you (${shown.length} of ${list.length}):`];
  shown.forEach((w, n) => {
    lines.push(`${n + 1}. ${part(w.changes, 200)}`);
    lines.push(`   Evidence: ${part(w.evidence, 200)}`);
    lines.push(`   Risk: ${part(w.risk, 200)}`);
    lines.push(`   Choice: ${part(w.choice, 200)}`);
    lines.push(`   Undo: ${part(w.undo, 200)}`);
    if (w.decision) {
      lines.push(`   Owner: ${ownerOf(w)}`);
      lines.push(`   Date: ${dayOf(w.date)}`);
    }
  });
  if (list.length > shown.length) lines.push(`… and ${list.length - shown.length} more.`);
  return lines.join("\n");
}

const UNSAFE = /```|`|https?:\/\/|\]\(/;

/** The same message with shorter sentences, by fixed rules only; returns it unchanged when a split is not provably safe. */
export function plainer(text: string): string {
  if (typeof text !== "string" || !text || UNSAFE.test(text)) return text;
  let out = "";
  let depth = 0;
  let quote = "";
  let changed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < text.length) out += text[++i];
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || (c === "'" && !/[A-Za-z0-9]/.test(text[i - 1] ?? ""))) {
      quote = c;
      out += c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if ((c === ")" || c === "]" || c === "}") && depth > 0) depth--;
    if (c === ":" && depth === 0) return text; // what follows a colon is often one list; splitting it could change what it covers
    if (c === ";" && depth === 0) {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      // A name such as iPhone or pnpm@9 keeps its own letters.
      if (j > i + 1 && /^(?:[A-Za-z][a-z']*)(?=[\s,.!?;]|$)/.test(text.slice(j))) {
        out += "." + text.slice(i + 1, j) + text[j]!.toUpperCase();
        i = j;
        changed = true;
        continue;
      }
    }
    out += c;
  }
  if (quote || depth !== 0) return text;
  return changed ? out : text;
}

/**
 * Part 2: the answer for one person, from the list Harbor already keeps (src/review-queue.ts). No second list.
 * "app" = this person's own screen: their own private items count. "team" = a reply in #team: nothing private is named or
 * counted; when something private waits it says "Open Harbor to see all of it", without a number.
 * A list that could not be read (or part of it) says so; it is never "nothing waits".
 */
export function catchUpText(person: CatchUpPerson, events: CatchUpEvent[] | null, list: ReviewQueue | null, now: number, surface: "app" | "team", later?: unknown): string {
  const ok = !!list && Array.isArray(list.items) && !(list.status === "could not read" && list.items.length === 0);
  const unreadable = list && Array.isArray(list.unreadableSources) ? list.unreadableSources : [];
  const notOnRecord = list && Array.isArray(list.notOnRecord) ? list.notOnRecord : [];
  // Nothing readable and a source failed: that is "could not read", not "nothing waits".
  const unreadWhole = !ok || (list!.items.length === 0 && unreadable.length > 0);
  let waiting: CatchUpWaiting[] | null = null;
  let privateWaits = false;
  if (!unreadWhole) {
    const mine = surface === "app" && later ? applyLater(list!, later, now) : list!;
    privateWaits = list!.skippedPrivateCount > 0 || mine.items.some((i) => i.private);
    waiting = mine.items.filter((i) => surface === "app" || !i.private).map((i): CatchUpWaiting => ({
      changes: i.what, evidence: i.proof, risk: i.risk, choice: i.yesDoes, undo: i.howToUndo, at: i.createdAt,
      ...(i.deadlineAt != null ? { deadlineAt: i.deadlineAt } : {}),
      ...(i.private ? { private: true, owner: person.id } : {}),
    }));
  }
  let text = catchUp(person, events, waiting, now);
  const notes: string[] = [];
  const names = (l: string[]) => l.map((n) => textOf(n, 60)).filter(Boolean).join(", ");
  if (unreadable.length && !unreadWhole) notes.push(`Could not read: ${names(unreadable)}. What waits for you may be more than this.`);
  else if (unreadable.length && unreadWhole) notes.push(`Could not read: ${names(unreadable)}.`);
  if (notOnRecord.length) notes.push(`Not on record: ${names(notOnRecord)}.`);
  if (surface === "team" && privateWaits) notes.push("Open Harbor to see all of it.");
  if (notes.length) text += "\n" + notes.join("\n");
  return text;
}

/** What "Say it simpler" answers: the simpler text, or one line saying nothing could be made simpler (never the same text twice). */
export function simpler(text: string): { text: string; same: boolean } {
  // Our own answer is a list with a name before each part, so it is taken line by line: proof and undo go, and the last line says so.
  const lines = text.split("\n"), list = lines.some((l) => /^ {3}Choice: /.test(l));
  const short = lines.filter((l) => !list || !/^ {3}(?:Evidence|Undo): /.test(l)).map((l) => {
    const m = /^( {3}(?:Risk|Choice): )(.*)$/.exec(l);
    return m ? m[1] + plainer(m[2]!) : plainer(l);
  });
  if (list) short.push("", "Left out: the proof, and how to undo each one. Tap Catch me up again to see them.");
  const out = short.join("\n");
  return out === text ? { text: "I could not make this any simpler.", same: true } : { text: out, same: false };
}
