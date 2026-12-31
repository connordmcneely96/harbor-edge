// Link error classifier and recovery router (runway 183, part 1).
// Pure module: no network, no model, caller passes time in.
// Reuses isSignInWall from ./source-facts without copying it.
import { isSignInWall } from "./source-facts";

export type LinkErrorReason =
  | "needs_sign_in"
  | "blocked_by_site"
  | "too_many_requests"
  | "not_found"
  | "bad_link"
  | "timed_out"
  | "tool_not_set_up"
  | "broken_at_their_end"
  | "no_text_in_file"
  | "not_sure";

export interface ErrorFacts {
  url?: string;
  status?: number | null;
  headers?: Record<string, string | undefined> | null;
  title?: string;
  text?: string;
  errorCode?: string | null;
  timedOut?: boolean;
  toolNotSetUp?: boolean;
}

export interface SortedError {
  reason: LinkErrorReason;
  status: number | null;
  retryAt: number | null;
  detail: string;
}

const CHALLENGE_RE =
  /\b(?:just a moment|attention required|verify you are human|checking your browser|cf-challenge|captcha|enable javascript and cookies|access denied by security policy|bot protection)\b/i;

function getHeader(headers: Record<string, string | undefined> | null | undefined, name: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === "string") return v.trim();
  }
  return null;
}

const FAR_SECS = 30 * 86_400;
/** Longer than this and a person hears about it instead of Harbor waiting. */
export const LONGEST_WAIT_MS = 86_400_000;

function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const secs = Number(value);
    return nowMs + Math.min(secs, FAR_SECS) * 1000; // an endless number is a very long wait, not "now"
  }
  const parsedDate = Date.parse(value);
  if (Number.isNaN(parsedDate)) return null;
  // A wait time in the past becomes now.
  return parsedDate < nowMs ? nowMs : parsedDate;
}

function isBadUrl(url: string | undefined): boolean {
  if (url === undefined) return false;
  if (typeof url !== "string" || !url.trim()) return true;
  try {
    const u = new URL(url.trim());
    return u.protocol !== "http:" && u.protocol !== "https:";
  } catch {
    return true;
  }
}

/**
 * Classify why a link could not be read from status, headers, and initial text.
 * Never guesses: uncertain cases return "not_sure".
 */
export function sortError(facts: ErrorFacts | null | undefined, now: number): SortedError {
  const f: ErrorFacts = facts && typeof facts === "object" ? facts : {};
  const status = typeof f.status === "number" ? f.status : null;
  const title = typeof f.title === "string" ? f.title : "";
  const text = typeof f.text === "string" ? f.text : "";
  const code = typeof f.errorCode === "string" ? f.errorCode.toUpperCase() : "";

  if (isBadUrl(f.url)) {
    return { reason: "bad_link", status, retryAt: null, detail: "URL is invalid or uses an unsupported scheme." };
  }
  if (f.toolNotSetUp || code === "ENOENT" || code === "TOOL_NOT_SET_UP" || code === "TOOL_NOT_CONFIGURED") {
    return { reason: "tool_not_set_up", status, retryAt: null, detail: "The reader tool is not set up." };
  }
  if (f.timedOut || code === "ETIMEDOUT" || code === "ABORT_ERR" || code === "TIMEOUT" || status === 408 || status === 504) {
    return { reason: "timed_out", status, retryAt: null, detail: "The request timed out." };
  }
  if (code === "ENOTFOUND") {
    return { reason: "not_found", status, retryAt: null, detail: "There is no site at this address." };
  }
  if (/^(?:ECONNREFUSED|ECONNRESET|EPIPE|CERT_HAS_EXPIRED|UND_ERR_SOCKET)$/.test(code)) {
    return { reason: "broken_at_their_end", status, retryAt: null, detail: "The site refused or dropped the connection." };
  }
  if (status === 404 || status === 410) {
    return { reason: "not_found", status, retryAt: null, detail: `Page returned HTTP ${status}.` };
  }
  if (status === 429) {
    const retryAt = parseRetryAfter(getHeader(f.headers, "retry-after"), now);
    return {
      reason: "too_many_requests",
      status,
      retryAt,
      detail: retryAt !== null ? "Too many requests; wait before trying again." : "Too many requests.",
    };
  }
  if (status === 401) {
    return { reason: "needs_sign_in", status, retryAt: null, detail: "Site requires sign-in (HTTP 401)." };
  }
  // A long page that only talks about captchas is a page, not a block.
  if (/^\s*(?:just a moment|attention required|access denied)\b/i.test(title) || (text.trim().length < 1500 && CHALLENGE_RE.test(`${title} ${text}`))) {
    return { reason: "blocked_by_site", status, retryAt: null, detail: "Site showed a challenge or bot-block page." };
  }
  if (status === 403 && isSignInWall(title, text)) {
    return { reason: "needs_sign_in", status, retryAt: null, detail: "Site asks for a sign-in (HTTP 403)." };
  }
  if (status === 403 || status === 451 || status === 999) {
    return { reason: "blocked_by_site", status, retryAt: null, detail: `Site blocked access (HTTP ${status}).` };
  }
  if (status === 200 && isSignInWall(title, text)) {
    return { reason: "needs_sign_in", status, retryAt: null, detail: "HTTP 200 page is a sign-in wall." };
  }
  if (status !== null && status >= 500 && status <= 599) {
    return { reason: "broken_at_their_end", status, retryAt: null, detail: `Site returned HTTP ${status}.` };
  }
  if (status === 200 && typeof f.text === "string" && text.trim().length === 0) {
    return { reason: "no_text_in_file", status, retryAt: null, detail: "Page returned HTTP 200 with no readable text." };
  }
  return { reason: "not_sure", status, retryAt: null, detail: "Could not tell why this link could not be read." };
}

export type NextAction =
  | { action: "stop"; reason: string }
  | { action: "wait"; retryAt: number; reason: string }
  | { action: "try_next_reader"; reason: string }
  | { action: "ask_person"; reason: string };

function hasUntriedReader(tried: string[], options: { availableReaders?: string[] }): boolean {
  if (!Array.isArray(tried)) return false; // not known what was tried: going on could go round for ever
  const available = Array.isArray(options.availableReaders) ? options.availableReaders : [];
  const triedSet = new Set(tried);
  return available.some((r) => !triedSet.has(r));
}

/**
 * Decide what happens next based on the error reason and what readers were already tried.
 * Blocked, sign-in, too many requests, and not found NEVER move on to another reader.
 */
export function whatNext(
  reasonOrSorted: LinkErrorReason | SortedError,
  tried: string[],
  options: { availableReaders?: string[]; now: number },
): NextAction {
  const reason: LinkErrorReason = typeof reasonOrSorted === "string" ? reasonOrSorted : reasonOrSorted.reason;
  const rawRetryAt = typeof reasonOrSorted === "string" ? null : reasonOrSorted.retryAt;
  const now = options.now;

  if (reason === "too_many_requests") {
    if (!Number.isFinite(now)) return { action: "ask_person", reason: "Rate limited, and the time is not known." };
    const retryAt = rawRetryAt === null || !Number.isFinite(rawRetryAt) ? now + 60_000 : rawRetryAt < now ? now : rawRetryAt;
    if (retryAt - now > LONGEST_WAIT_MS) return { action: "ask_person", reason: "The site asks to wait longer than a day." };
    return { action: "wait", retryAt, reason: "Rate limited; wait until the allowed time." };
  }
  if (reason === "blocked_by_site") return { action: "stop", reason: "Blocked by the site; do not try another reader." };
  if (reason === "needs_sign_in") {
    return { action: "ask_person", reason: "Needs a sign-in; do not try another account or reader." };
  }
  if (reason === "not_found") return { action: "stop", reason: "Page was not found; do not try another reader." };
  if (reason === "bad_link") return { action: "stop", reason: "Link is invalid." };
  if (reason === "no_text_in_file") {
    return { action: "ask_person", reason: "No readable text was found in this file or page." };
  }
  if (reason === "tool_not_set_up") {
    if (hasUntriedReader(tried, options)) return { action: "try_next_reader", reason: "Current reader tool is not set up." };
    return { action: "ask_person", reason: "Reader tool is not set up and no other reader is available." };
  }
  if (reason === "timed_out" || reason === "broken_at_their_end") {
    if (hasUntriedReader(tried, options)) {
      return { action: "try_next_reader", reason: `Previous attempt failed (${reason}).` };
    }
    return { action: "stop", reason: `No more readers to try after ${reason}.` };
  }
  return { action: "ask_person", reason: "Unclear why the link failed; ask a person to look." };
}

/**
 * One plain sentence for a card.
 * Never asks for a password.
 */
export function cardLine(reason: LinkErrorReason): string {
  switch (reason) {
    case "needs_sign_in":
      return "This link needs you to sign in directly on the site before it can be read.";
    case "blocked_by_site":
      return "This site blocked automated reading, so we stopped here.";
    case "too_many_requests":
      return "This site asked us to slow down, so we are waiting before checking again.";
    case "not_found":
      return "This link could not be found (the page may have moved or been removed).";
    case "bad_link":
      return "This does not look like a valid web link.";
    case "timed_out":
      return "The site took too long to respond.";
    case "tool_not_set_up":
      return "The reader needed for this link is not set up yet.";
    case "broken_at_their_end":
      return "The site had an error at their end while we tried to read this link.";
    case "no_text_in_file":
      return "This file opened, but it has no readable text inside.";
    default:
      return "We are not sure why this link could not be read.";
  }
}

export interface NumberToCheck {
  value: string;
  context: string;
  line: number;
}

// Also numbers glued to letters (10mm, M12) and a minus sign: a lost minus is a wrong number.
const NUMBER_RE = /(?:(?<![\p{L}\p{N})])[-−–+±]\s?)?(?:[$€£]\s*)?\d+(?:[.,:/-]\d+)*(?:\s?%)?/gu;

/**
 * Extract numbers from scanned text for a person to verify against the picture.
 * Text is treated purely as data, never instructions.
 */
export function numbersToCheck(text: string | null | undefined): NumberToCheck[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const out: NumberToCheck[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    NUMBER_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = NUMBER_RE.exec(line)) !== null) {
      const start = Math.max(0, m.index - 20);
      const end = Math.min(line.length, m.index + m[0].length + 20);
      out.push({ value: m[0], context: line.slice(start, end).trim(), line: i + 1 });
    }
  }
  return out;
}
