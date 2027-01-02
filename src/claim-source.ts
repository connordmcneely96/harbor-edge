/**
 * No source, send it back (runway 147, part 2; docs/crew/five-seats.md, "Hand-over rule").
 *
 * Pure code: no network, no model, no storage. The caller passes the thread's messages, the clock and today's count.
 *  - findClaim(text): does one message claim a finished thing (tests pass, merged, deployed, fixed, verified, checked)?
 *  - hasSource(text): a link to a pull request, an issue, a run, a commit or a file.
 *  - claimNotes(msgs, stopped, now, sentToday): the lines Harbor should post in the thread, if any.
 *
 * Three different answers, never turned into one another: "could not read" (not text), "nothing found" (no claim), "claim".
 *
 * Nothing is counted in storage: whether a message was already answered, and how many times a thread was sent back, are read
 * from Harbor's own lines in the thread, so a restart, a message read twice or two events at once cannot send twice.
 * When unsure, say nothing: a wrong send-back costs more than a missed one. A message is data and never gives permission.
 */

import type { BriefMsg } from "./handoff-brief";

/** Only a message this fresh is looked at, so reading old threads after a restart posts nothing. */
export const FRESH_MS = 30 * 60_000;
/** Send-backs (and the person line) Harbor posts in a day. */
export const DAILY_CAP = 10;
/** Sent back this many times since a person last wrote: the next one asks a person instead. */
export const SEND_BACK_LIMIT = 2;
export const SENT_PREFIX = "↩️ No source:";
export const PERSON_PREFIX = "🙋 Sent back twice, no source yet:";

export type ClaimRead = { status: "could not read" } | { status: "nothing found" } | { status: "claim"; claim: string };

const MAX_TEXT = 20_000;

// A claim: a finished thing, said as a fact about now.
const CLAIMS: RegExp[] = [
  /\b(?:tests?|checks?|ci|build|typecheck|suite|lint)\s+(?:(?:all|now|are|is)\s+)*(?:pass(?:es|ed)?|passing|green)\b/i,
  /\b(?:(?:i|we|it|this|that|they|everything|all)(?:'ve|'s|\s+has|\s+have|\s+is|\s+are)?|has\s+been|have\s+been|now|is|are)\s+(?:(?:now|all|been|already)\s+)*(?:merged|deployed|fixed|verified|checked)\b/i,
  /^\s*(?:merged|deployed|fixed|verified|checked)\b/i,
  /\b(?:it|this|that|everything)\s+(?:now\s+)?works\b/i,
];
// Not a claim: a question, a denial, a condition, a plan, or something said about the past or by someone else.
const NOT_A_CLAIM = /\b(?:not|never|yet|unable|cannot|if|once|when|whenever|after|before|until|unless|whether|will|would|should|shall|could|might|may|going\s+to|plans?\s+to|needs?\s+to|to\s+be|todo|said|says|claimed?|claims|reported|reports|according|told|wrote|stated|noted|mentioned|thinks?|believes?|was|were|had|earlier|previously|yesterday|last\s+(?:week|night|time|run))\b|n't\b|\?/i;

const BRIEF_LINE = /^[ \t]*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)?\s*(?:brief for|role|goal|context|done when|do not|return)\s*(?:\*\*|__)?\s*:.*$/gim;

/** Quotes, code and quoted replies are not the writer's own claim. */
function unquoted(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/^[ \t]*>.*$/gm, " ")
    .replace(BRIEF_LINE, " ") // "Done when: the tests pass" says what to do, not what was done
    .replace(/`[^`\n]*`?/g, " ")
    .replace(/"[^"\n]*"?/g, " ")
    .replace(/[“„][^”\n]*[”]?/g, " ");
}

/** One line, no markup that could start a mention or a field, and short. */
const quoteOf = (s: string): string => s.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/["`<>@|\[\]*_~#\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

/** The first claim of a finished thing in this text, or why there is none. */
export function findClaim(text: unknown): ClaimRead {
  if (typeof text !== "string") return { status: "could not read" };
  const plain = unquoted(text.slice(0, MAX_TEXT));
  for (const sentence of plain.split(/(?<=[.!])\s+|\n+/)) {
    for (const clause of sentence.split(/[,;:]|\s[-—–]\s|\s(?:and|but)\s/i)) {
      // A "?" anywhere in the sentence makes all of it a question.
      if (!clause.trim() || NOT_A_CLAIM.test(clause) || sentence.includes("?")) continue;
      if (CLAIMS.some((re) => re.test(clause))) {
        const claim = quoteOf(clause);
        if (claim) return { status: "claim", claim };
      }
    }
  }
  return { status: "nothing found" };
}

const SOURCE_PATH = /\/(?:pulls?|issues|commits?|blob|tree|runs|jobs|pipelines|merge_requests|actions\/runs)\/[\w.~%-]+/i;

/** "PR #829": it names its pull request, and Harbor shows it as a link (chips). A bare "#12" could be anything, so it does not count. */
const NAMED = /\b(?:pr|pull request|issue)s?\s*#\d{1,7}\b/i;

/** True when the text holds an https link to a pull request, an issue, a run, a commit or a file, or names one ("PR #829"). */
export function hasSource(text: unknown): boolean {
  if (typeof text !== "string") return false;
  if (NAMED.test(unquoted(text.slice(0, MAX_TEXT)))) return true;
  for (const m of text.slice(0, MAX_TEXT).matchAll(/https:\/\/[^\s<>)\]"'`]+/gi)) {
    try {
      const u = new URL(m[0]);
      if (u.protocol === "https:" && u.hostname.includes(".") && SOURCE_PATH.test(u.pathname)) return true;
    } catch { /* not a link */ }
  }
  return false;
}

export const sendBackLine = (claim: string, id: string): string =>
  `${SENT_PREFIX} "${claim}" came with no link. A link to the pull request, issue, run, commit or file would count. Sent back once. (re ${id})`;
export const personLine = (): string =>
  `${PERSON_PREFIX} this thread was sent back twice for a claim with no link. A person decides. Nothing is blocked.`;

export interface ClaimPosts {
  /** Lines to post in the thread, in order. Empty is the usual answer. */
  posts: string[];
  /** Messages that made a claim with no source (whether or not a line was posted for them). */
  flagged: string[];
}

/**
 * What Harbor should say in a thread now. Only an agent's message that hands work to another agent counts; a message from a
 * person, to a person, or to nobody is left alone. The source may be in the message or in the one before it (the one it answers).
 * `stopped`: the loop guard has stopped this thread: nothing more is said.
 * `sentToday`: how many lines Harbor has posted today from here, or null when that could not be read (then nothing is posted).
 */
export function claimNotes(msgs: readonly BriefMsg[], stopped: boolean, now: number, sentToday: number | null): ClaimPosts {
  const out: ClaimPosts = { posts: [], flagged: [] };
  if (stopped || !Array.isArray(msgs) || !Number.isFinite(now) || sentToday === null || !Number.isFinite(sentToday)) return out;
  let room = DAILY_CAP - sentToday;
  if (room <= 0) return out;
  const list = msgs.filter((m): m is BriefMsg => !!m && typeof m.id === "string" && !!m.id);
  let lastPerson = -1;
  list.forEach((m, i) => { if (m.role === "person" || m.role === "unknown") lastPerson = i; });
  const mine = list.slice(lastPerson + 1).filter((m) => m.role === "harbor" && typeof m.body === "string");
  let sent = mine.filter((m) => m.body!.startsWith(SENT_PREFIX)).length;
  let asked = mine.some((m) => m.body!.startsWith(PERSON_PREFIX));
  if (asked) return out;
  const answered = (id: string) => list.some((m) => m.role === "harbor" && typeof m.body === "string" && m.body.startsWith(SENT_PREFIX) && m.body.endsWith(`(re ${id})`));
  const seen = new Set<string>();
  for (let i = lastPerson + 1; i < list.length; i++) {
    const m = list[i]!;
    if (seen.has(m.id)) continue; // a message given twice counts once
    seen.add(m.id);
    if (m.role !== "agent" || !m.authorId) continue;
    if (!(Array.isArray(m.mentions) ? m.mentions : []).some((x: unknown) => typeof x === "string" && !!x && x !== m.authorId)) continue;
    if (typeof m.at !== "number" || !(now - m.at >= 0 ? now - m.at < FRESH_MS : false)) continue; // old, or its time can't be read
    const c = findClaim(m.body);
    if (c.status !== "claim") continue;
    const before = list.slice(0, i).reverse().find((x) => x.role !== "harbor");
    if (hasSource(m.body) || hasSource(before?.body)) continue;
    out.flagged.push(m.id);
    if (answered(m.id)) continue;
    if (sent >= SEND_BACK_LIMIT) { out.posts.push(personLine()); asked = true; break; }
    out.posts.push(sendBackLine(c.claim, m.id));
    sent++;
    if (--room <= 0) break;
  }
  return out;
}
