// Show the tape (runway 94, #314): a number in an agent's result needs its source.
//
// readTape(text) finds the numbers that make a claim (counts, percentages, durations, money, sizes) and, for each, whether
// the same sentence, list item or table row holds a source: a link, a file path, a command, a commit, an issue or pull
// request number, or the words "not checked", "guess" or "estimate". Dates, clock times, versions, IDs, hashes, issue and
// pull request numbers, line numbers, list numbering, and anything inside code marks or a quote are not claims.
// tapeLine(text) gives one short line, or nothing. Pure code, no model, no network.

export interface TapeClaim { text: string; value: string; sourced: boolean; unit: string }

export const TAPE_MAX = 3;
export const TAPE_PREFIX = "No source given for:";

const LINK = /\bhttps?:\/\/[^\s)>\]]+|\bwww\.[^\s)>\]]+/i;
const PATH = /(?:^|[\s(\[])(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+|(?:^|[\s(\[])[\w-]+\.(?:ts|tsx|js|mjs|json|md|sh|yml|yaml|toml|txt|css|html|py|sql)\b/;
const COMMAND = /(^|[\s`(])(?:npm|npx|node|git|gh|curl|wrangler|bash|sh|python3?|tsc|pnpm|yarn)\s+\S/;
const COMMIT = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/;
const ISSUE = /(?:#|\b(?:issue|pr|pull request|pull)\s*#?)\d+\b|\b[\w.-]+#\d+\b/i;
const WORDS = /\b(?:not checked|unchecked|guess(?:ed)?|estimate[sd]?|estimation)\b/i;

/** Does this piece of text (one sentence, list item or table row) hold a source? Code marks count as a source when they hold a command, path, link, commit or issue. */
export function hasSource(piece: string): boolean {
  const s = String(piece ?? "");
  return LINK.test(s) || PATH.test(s) || COMMAND.test(s) || COMMIT.test(s) || ISSUE.test(s) || WORDS.test(s);
}

/** Split into units: table rows, list items, and sentences. A list item's continuation lines stay with it. */
function units(text: string): string[] {
  const out: string[] = [];
  let item: string[] | null = null;
  const flush = () => { if (item) { out.push(item.join(" ")); item = null; } };
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) { flush(); continue; }
    if (/^\|.*\|?$/.test(l)) { flush(); if (!/^\|[\s:|-]+\|?$/.test(l)) out.push(l); continue; }
    if (/^(?:[-*+•]|\d{1,3}[.)])\s+/.test(l)) { flush(); item = [l]; continue; }
    if (item && /^\s+/.test(raw)) { item.push(l); continue; }
    flush();
    for (const s of l.split(/(?<=[.!?])\s+(?=[^\s])/)) if (s.trim()) out.push(s.trim());
  }
  flush();
  return out;
}

const blank = (m: string) => " ".repeat(m.length);

/** Blank out what is never a claim, keeping positions: quotes, dates, clock times, versions, IDs, hashes, issue/PR and line numbers, list numbering. Code marks are blanked unless they hold a bare claim; they are handled by the caller. */
function maskNonClaims(u: string): string {
  let s = u;
  s = s.replace(/"[^"\n]*"|“[^”\n]*”|(?<![\w])'[^'\n]*'(?![\w])/g, blank);
  s = s.replace(/^(\s*(?:[-*+•]\s+)?)\d{1,3}[.)](?=\s)/, (m) => blank(m));
  s = s.replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, blank);
  s = s.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, blank);
  s = s.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?(?:\s*(?:UTC|CT|CST|CDT|GMT))?\b/gi, blank);
  s = s.replace(/\b\d{1,2}\s*(?:[ap]\.?m\.?)\b/gi, blank);
  s = s.replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?/gi, blank);
  s = s.replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:\s+\d{4})?/gi, blank);
  s = s.replace(/\bv\d+(?:\.\d+)*(?:-[\w.]+)?\b/gi, blank);
  s = s.replace(/\b\d+\.\d+\.\d+(?:-[\w.]+)?\b/g, blank);
  s = s.replace(/(?:#|\b(?:issue|pr|pull request|pull)\s*#?)\d+\b|\b[\w.-]+#\d+\b/gi, blank);
  s = s.replace(/\bH-[0-9A-Z]{6}\b/gi, blank);
  s = s.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, blank);
  s = s.replace(/\b(?:lines?|L)\s*\d+(?:\s*[-–]\s*\d+)?/gi, blank);
  s = s.replace(/\b[\w-]+\.(?:ts|js|mjs|md|json|sh|yml)\s*:\s*\d+/gi, blank);
  s = s.replace(/https?:\/\/\S+|www\.\S+/gi, blank);
  s = s.replace(/\b[A-Za-z_][\w-]*\d[\w-]*/g, blank); // IDs like sha256, utf8, runway94, x2
  s = s.replace(/\b\d+[A-Za-z_][\w-]*\b(?<!\d(?:ms|s|m|h|kb|mb|gb|tb|k|x))/gi, (m) => (/^\d+(?:ms|s|m|h|kb|mb|gb|tb|k|x)$/i.test(m) ? m : blank(m)));
  return s;
}

const NUM = /(?:[$€£]\s?)?\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?(?:%|percent|ms|s|sec|secs|seconds?|min|mins|minutes?|h|hrs?|hours?|days?|kb|mb|gb|tb|bytes?|[kKmM]\b|x\b)(?![A-Za-z]))?/gi;

/**
 * What makes a number worth asking about: a unit (money, %, time, size) or a counted thing ("34 users"). A bare number, a word that
 * only names something ("runway 94", "step 2", "Node 22"), and the size of a patch (lines, files, tests) are not: the patch and its
 * checks show those. 30 Dec: without this rule every one of 14 real agent replies got the line, for numbers like "+122".
 */
const NAMED = /\b(?:runways?|sprints?|items?|steps?|parts?|sections?|chapters?|phases?|rounds?|batch(?:es)?|tests?|hunks?|node|postgres|python|version|gpt|level|tier|rule|page|day|week|h[0-3]?|http|port|exit(?: code)?|code|status)\s*$/i;
const UNIT = /[$€£%]|\b(?:percent|ms|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|kb|mb|gb|tb|bytes?)\b|\d\s?(?:s|h|k|m|x)$/i;
const PATCHY = /^(?:lines?|files?|insertions?|deletions?|additions?|tests?|suites?|hunks?|chars?|characters?|parts?|steps?|subtests?|assertions?|conflicts?|errors?|warnings?|failures?|failed|failing|pass(?:ed|es|ing)?|skipped|cancelled|todo|packages?|cases?|proofs?|columns?|commits?|branches|tokens?)$/i;
const NOT_A_THING = /^(?:and|or|of|to|in|on|at|by|for|from|with|the|an?|is|are|was|were|be|as|if|so|but|not|no|it|we|you|per|than|then|that|this|done|works?|new|more|allowed|total|times?|each|only|now|still|after|before|when|until)$/i;
function matters(value: string, before: string, word: string, row: boolean): boolean {
  if (/[+−–\-/]\s?$/.test(before) || NAMED.test(before)) return false;
  if (UNIT.test(value)) return true;
  if (PATCHY.test(word)) return false;
  return row ? true : /^\p{Ll}[\p{L}-]{2,}$/u.test(word) && !NOT_A_THING.test(word);
}

/** Code marks: blank them, but remember if they hold a source (checked on the raw unit). */
function maskCode(u: string): string {
  return u.replace(/```[\s\S]*?```|`[^`\n]*`/g, blank);
}

/** The numbers that make a claim, each with whether its sentence, list item or table row holds a source. */
export function readTape(text: unknown): TapeClaim[] {
  const out: TapeClaim[] = [];
  if (typeof text !== "string" || !text.trim()) return out;
  // Fenced blocks are code: never claims.
  const body = text.replace(/```[\s\S]*?(?:```|$)/g, (m) => m.replace(/[^\n]/g, " "));
  for (const u of units(body)) {
    const sourced = hasSource(u);
    const masked = maskNonClaims(maskCode(u));
    for (const m of masked.matchAll(NUM)) {
      const value = m[0]!.trim();
      if (!/\d/.test(value)) continue;
      const start = m.index ?? 0, end = start + m[0]!.length;
      const before = u.slice(Math.max(0, start - 12), start), after = u.slice(end, end + 24);
      if (/[\w./#-]$/.test(before) && !/\s$/.test(before)) continue; // part of a word or path
      const word = (after.match(/^\s*([\p{L}%][\p{L}%/-]*)/u)?.[1] ?? "").replace(/[.,;:!?]+$/, "");
      if (!matters(value, before, word, /^\|/.test(u))) continue;
      const shown = `${value}${word && !/%$/.test(value) ? ` ${word}` : ""}`.replace(/\s+/g, " ");
      out.push({ text: shown, value, sourced, unit: u });
    }
  }
  return out;
}

/** Plain words: nothing becomes a link, a mention or formatting. */
export function plainWords(s: string): string {
  return String(s ?? "")
    .replace(/https?:\/\//gi, "")
    .replace(/[@\[\]<>`*_~|\\#]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/** One short line naming at most three numbers without a source, or "" when every claim has one. */
export function tapeLine(text: unknown): string {
  const missing: string[] = [];
  for (const c of readTape(text)) {
    if (c.sourced) continue;
    const w = plainWords(c.text);
    if (w && !missing.includes(w)) missing.push(w);
    if (missing.length >= TAPE_MAX) break;
  }
  return missing.length ? `${TAPE_PREFIX} ${missing.join(", ")}.` : "";
}
