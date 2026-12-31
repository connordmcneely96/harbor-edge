// Spot posts where people describe work they still do by hand (runway 210, part 1, #354).
// Pure code: no network, no model, no storage, no clock. Raises no score and files no card.

export const MANUAL_KINDS = ["copying", "re-typing", "checking", "chasing", "workaround"] as const;
export type ManualKind = (typeof MANUAL_KINDS)[number];

export const NO_SOURCE = "no source";
export const UNNAMED_TOOL = "unnamed";

export interface ManualWorkOptions {
  /** Link to the original post. Required for a hit to count. */
  link?: string | null;
  /** Author identifier for deduplicating counts in group(). */
  author?: string | null;
  /** Optional explicit tool name if already known by the caller. */
  tool?: string | null;
}

export interface ManualWorkHit {
  phrase: string;
  sentence: string;
  kind: ManualKind;
  tool: string;
  author: string | null;
  /** Valid http(s) link to the original post, or "no source". */
  source: string;
  /** True only when the hit has a valid source link. */
  counts: boolean;
}

export interface ManualWorkGroup {
  kind: ManualKind;
  tool: string;
  /** Number of distinct authors. Posts with no author on record count as one together: they prove nothing more. */
  authors: number;
  /** Total counted hit objects in this group. */
  hits: number;
  sources: string[];
}

const MAX_SENTENCE_LEN = 320;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g;

const AD_RE = /\b(?:try our (?:tool|app|product|platform|software)|stop copying by hand|sign up (?:free|today|now)|free trial|book a demo|schedule a demo|sponsored (?:post|by)|use (?:promo )?code [A-Z0-9]{3,}|\d+% (?:off|discount)|get started free|we built (?:a|this) (?:tool|app)|check out our|automate your|eliminate manual|no more manual|say goodbye to)\b|(?:^|\s)#(?:ad|sponsored)\b/i;
const JOKE_RE = /(?:^|\s)(?:\/s\b|\(jk\)|#joke\b|#satire\b|#parody\b)|(?:\b(?:just kidding|only joking|jk\b|obviously joking|haha just a joke)\b)/i;
const NEGATIVE_RE = /\b(?:no longer|used to|stopped|don't have to|do not have to|didn't have to|did not have to|never have to|no more|not anymore|aren't manually|don't manually|do not manually|instead of manually|used to manually|automated away)\b/i;

interface PatternRule {
  kind: ManualKind;
  re: RegExp;
}

// Linear-time patterns without nested quantifiers so 60,000+ chars finish quickly.
const RULES: readonly PatternRule[] = [
  { kind: "copying", re: /\b(?:i|we)(?:'m|'re|\s+am|\s+are)?\s+(?:still\s+)?copying\s+(?:\w+\s+){0,4}(?:into|to|over|from)\b/i },
  { kind: "copying", re: /\b(?:i|we)\s+(?:still\s+)?(?:export\s+it\s+and|copy\s+(?:this|it|things|data|rows|entries)?\s*(?:into|to|over|from)|paste\s+(?:it|this|into)|copy[\s-]?paste)\b/i },
  { kind: "copying", re: /\b(?:manually\s+export(?:ing)?|export(?:ing)?\s+to\s+csv|move\s+data\s+by\s+hand)\b/i },
  { kind: "re-typing", re: /\b(?:re[\s-]?typ(?:e|ing)|type\s+(?:it|this|them|everything)\s+(?:in|into|again|by hand)|re[\s-]?enter(?:ing)?\s+(?:it|this|data|them)?|manually\s+(?:enter|input|key\s+in))\b/i },
  { kind: "checking", re: /\b(?:every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|week|day)\s+(?:i|we)|manually\s+check(?:ing)?|double[\s-]?check(?:ing)?\s+by\s+hand|eyeball(?:ing)?\s+the|check\s+(?:each|every)\s+one\s+(?:by hand|manually))\b/i },
  { kind: "chasing", re: /\b(?:chas(?:e|ing)\s+(?:people|them|folks|everyone|approvals?|updates?|invoices?|status)|follow(?:ing)?\s+up\s+(?:manually|every\s+week|by\s+email|one\s+by\s+one)|ping(?:ing)?\s+everyone\s+manually|remind(?:ing)?\s+people\s+by\s+hand)\b/i },
  { kind: "workaround", re: /\b(?:our\s+workaround|my\s+workaround|a\s+workaround|we\s+still\s+do\s+this\s+in\s+(?:a\s+)?(?:spreadsheet|excel|sheets|google sheets)|duct[\s-]?tape(?:d)?\s+solution|manual\s+workaround|hacky\s+spreadsheet|by\s+hand\s+in\s+(?:excel|sheets|a spreadsheet))\b/i },
];

const TOOL_NAMES: readonly [string, RegExp][] = [
  ["Google Sheets", /\bgoogle\s+sheets\b/i],
  ["Spreadsheet", /\bspreadsheets?\b/i],
  ["Excel", /\bexcel\b/i],
  ["CSV", /\bcsvs?\b/i],
  ["Airtable", /\bairtable\b/i],
  ["Notion", /\bnotion\b/i],
  ["Slack", /\bslack\b/i],
  ["Jira", /\bjira\b/i],
  ["Trello", /\btrello\b/i],
  ["Asana", /\basana\b/i],
  ["Linear", /\blinear\b/i],
  ["Email", /\b(?:emails?|gmail|outlook)\b/i],
  ["PDF", /\bpdfs?\b/i],
  ["CRM", /\bcrm\b/i],
  ["Salesforce", /\bsalesforce\b/i],
  ["HubSpot", /\bhubspot\b/i],
  ["QuickBooks", /\bquickbooks\b/i],
  ["Zapier", /\bzapier\b/i],
];

function validSourceLink(raw: unknown): string {
  if (typeof raw !== "string") return NO_SOURCE;
  const trimmed = raw.replace(CONTROL_RE, "").trim();
  if (!trimmed || trimmed.length > 1000 || /\s/.test(trimmed)) return NO_SOURCE;
  if (!/^https?:\/\//i.test(trimmed)) return NO_SOURCE;
  try {
    const u = new URL(trimmed);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname) return NO_SOURCE;
    return trimmed;
  } catch {
    return NO_SOURCE;
  }
}

function cleanAuthor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.normalize("NFKC").replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.slice(0, 120);
}

function detectTool(sentence: string, explicitTool?: string | null): string {
  if (typeof explicitTool === "string") {
    const cleaned = explicitTool.normalize("NFKC").replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
    if (cleaned) return cleaned.slice(0, 60);
  }
  for (const [name, re] of TOOL_NAMES) {
    if (re.test(sentence)) return name;
  }
  return UNNAMED_TOOL;
}

/**
 * Remove fenced code blocks, inline code, blockquotes, and clearly quoted lines
 * so code examples and other people's quotes do not produce false hits.
 */
function stripIgnoredContent(text: string): string {
  const withoutFences = text.replace(/```[\s\S]*?```/g, "\n");
  const lines = withoutFences.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // Skip markdown blockquotes and indented code lines.
    if (trimmed.startsWith(">")) continue;
    if (/^(?: {4}|\t)/.test(line) && trimmed.length > 0) continue;
    // Skip quoted attribution lines like `On Mon, ... wrote:`
    if (/^On\s+.+\s+wrote:\s*$/i.test(trimmed)) continue;
    // Remove inline code spans and long quoted spans from someone else.
    const cleaned = line
      .replace(/`[^`]*`/g, " ")
      .replace(/(?:said|wrote|asked|posted|replied)\s*:\s*["“][^"”]*["”]/gi, " ")
      .replace(/["“][^"”]{8,}["”]\s*(?:[-—–]+\s*\S.*)?$/g, " ");
    kept.push(cleaned);
  }
  return kept.join("\n");
}

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n" || ch === "." || ch === "!" || ch === "?") {
      const piece = text.slice(start, i + 1).replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
      if (piece) out.push(piece);
      start = i + 1;
    }
  }
  const tail = text.slice(start).replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
  if (tail) out.push(tail);
  return out;
}

/** The part of the sentence the phrase sits in: "I used to use Zapier, now I copy this" is still hand work. */
function clauseAround(sentence: string, at: number, length: number): string {
  let from = 0;
  let to = sentence.length;
  for (const m of sentence.matchAll(/[,;]|\b(?:but|now|so)\b/gi)) {
    if (m.index < at) from = m.index;
    else if (m.index >= at + length) { to = m.index; break; }
  }
  return sentence.slice(from, to);
}

function clipSentence(sentence: string): string {
  if (sentence.length <= MAX_SENTENCE_LEN) return sentence;
  return sentence.slice(0, MAX_SENTENCE_LEN - 1).trimEnd() + "…";
}

/**
 * Find phrases describing manual work done by hand.
 * Ignores ads, marked jokes, negatives, code, and quoted text.
 * A hit without a valid http(s) link is marked source: "no source" and counts: false.
 */
export function manualWork(text: unknown, options?: ManualWorkOptions | string | null): ManualWorkHit[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const opts: ManualWorkOptions =
    typeof options === "string" ? { link: options } : options && typeof options === "object" ? options : {};
  const source = validSourceLink(opts.link);
  const counts = source !== NO_SOURCE;
  const author = cleanAuthor(opts.author);

  // If the entire post is clearly an ad, skip it outright.
  const wholeSample = text.replace(CONTROL_RE, " ");
  if (AD_RE.test(wholeSample)) {
    // Allow normal posts unless ad phrasing is present in the stripped text too.
    const strippedWhole = stripIgnoredContent(wholeSample);
    if (AD_RE.test(strippedWhole)) return [];
  }

  const stripped = stripIgnoredContent(text.replace(/[\u2018\u2019]/g, "'"));
  const sentences = splitSentences(stripped);
  const hits: ManualWorkHit[] = [];
  const seen = new Set<string>();
  for (const sentence of sentences) {
    if (JOKE_RE.test(sentence)) continue;
    if (AD_RE.test(sentence)) continue;
    for (const rule of RULES) {
      const m = rule.re.exec(sentence);
      if (!m) continue;
      if (NEGATIVE_RE.test(clauseAround(sentence, m.index, m[0].length))) continue;
      const phrase = m[0].trim();
      const dedupeKey = `${rule.kind}\0${sentence.toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      hits.push({
        phrase,
        sentence: clipSentence(sentence),
        kind: rule.kind,
        tool: detectTool(sentence, opts.tool),
        author,
        source,
        counts,
      });
      break;
    }
  }
  return hits;
}

/**
 * Group counted hits by kind and named tool, counting distinct authors.
 * Hits without a source link ("no source") are excluded.
 * Ten posts by one author count as 1 author.
 */
export function group(hits: unknown): ManualWorkGroup[] {
  if (!Array.isArray(hits) || hits.length === 0) return [];
  const buckets = new Map<
    string,
    {
      kind: ManualKind;
      tool: string;
      authorSet: Set<string>;
      anonCount: number;
      hitCount: number;
      sources: Set<string>;
    }
  >();
  for (const raw of hits) {
    if (!raw || typeof raw !== "object") continue;
    const h = raw as Partial<ManualWorkHit>;
    if (!h.kind || !(MANUAL_KINDS as readonly string[]).includes(h.kind)) continue;
    const source = validSourceLink(h.source);
    if (source === NO_SOURCE || h.counts === false) continue;
    const tool = typeof h.tool === "string" && h.tool.trim() ? h.tool.trim() : UNNAMED_TOOL;
    const key = `${h.kind}\0${tool.toLowerCase()}`;
    let b = buckets.get(key);
    if (!b) {
      b = { kind: h.kind, tool, authorSet: new Set(), anonCount: 0, hitCount: 0, sources: new Set() };
      buckets.set(key, b);
    }
    b.hitCount++;
    b.sources.add(source);
    const author = cleanAuthor(h.author);
    if (author) {
      b.authorSet.add(author.replace(/^@/, "").toLowerCase());
    } else {
      b.anonCount++;
    }
  }
  const out: ManualWorkGroup[] = [];
  for (const b of buckets.values()) {
    out.push({
      kind: b.kind,
      tool: b.tool,
      authors: b.authorSet.size + (b.anonCount ? 1 : 0),
      hits: b.hitCount,
      sources: [...b.sources].sort(),
    });
  }
  out.sort((a, b) => b.authors - a.authors || a.kind.localeCompare(b.kind) || a.tool.localeCompare(b.tool));
  return out;
}

// ── Part 2: one line on a card, one line on the Sunday numbers (runway 210, part 2) ──────────────────────

export const QUOTE_WORDS = 14;
export const WEEK_MIN = 3;

export interface ScanInput {
  /** The text intake already read. Nothing is fetched here. */
  text: unknown;
  /** The public link of the post, page or video. */
  url: unknown;
  author?: unknown;
  /** True for a private Space save, a direct message or a secret link: never searched. */
  private?: boolean;
}

/**
 * null = not searched or could not read (private, no link, no text). [] = read and nothing found. Never the same answer.
 */
export function scan(i: ScanInput): ManualWorkHit[] | null {
  try {
    if (!i || i.private !== false) return null; // only an explicit "public" is searched
    if (typeof i.text !== "string" || !i.text.trim()) return null; // a page that failed to load is not "nothing found"
    if (validSourceLink(i.url) === NO_SOURCE) return null;
    return manualWork(i.text, { link: i.url as string, author: typeof i.author === "string" ? i.author : null }).filter((h) => h.counts);
  } catch {
    return null;
  }
}

/** At most 14 words around the phrase, safe to post: no markup, no @ that could wake an agent. */
export function quote(hit: Pick<ManualWorkHit, "sentence" | "phrase">): string {
  const clean = String(hit.sentence ?? "").replace(CONTROL_RE, " ").replace(/[`*_~<>\[\]()|]/g, "").replace(/@/g, "@\u200b").replace(/\s+/g, " ").trim();
  const words = clean.split(" ").filter(Boolean);
  if (!words.length) return "";
  if (words.length <= QUOTE_WORDS) return words.join(" ");
  const at = clean.toLowerCase().indexOf(String(hit.phrase ?? "").replace(/@/g, "@\u200b").toLowerCase());
  const idx = at > 0 ? clean.slice(0, at).split(" ").length - 1 : 0;
  const start = Math.max(0, Math.min(idx - 3, words.length - QUOTE_WORDS));
  return (start > 0 ? "…" : "") + words.slice(start, start + QUOTE_WORDS).join(" ") + (start + QUOTE_WORDS < words.length ? "…" : "");
}

/** "🖐 By hand (copying): “…” — link". Empty when the hit has no valid link or no quote. */
export function cardLine(hit: ManualWorkHit | undefined | null): string {
  if (!hit || !hit.counts) return "";
  const link = validSourceLink(hit.source);
  const q = quote(hit);
  if (link === NO_SOURCE || !q) return "";
  let href: string;
  try { href = new URL(link).href.replace(/\(/g, "%28").replace(/\)/g, "%29"); } catch { return ""; }
  return `🖐 Done by hand (${hit.kind}): “${q}” — ${href}`;
}

/** The compact form kept for the week: no quote, nothing but what group() needs. */
export function compact(hits: ManualWorkHit[]): Pick<ManualWorkHit, "kind" | "tool" | "author" | "source" | "counts">[] {
  return hits.slice(0, 5).map((h) => ({ kind: h.kind, tool: h.tool, author: h.author, source: h.source, counts: h.counts }));
}

/**
 * The Sunday line: the kinds that came up most, each from at least three distinct authors (group() rules).
 * Fewer than three is not said: returns "". Counts distinct authors per kind across tools.
 */
export function weekLine(hits: unknown): string {
  const all = Array.isArray(hits) ? hits : [];
  const rows: { kind: ManualKind; authors: number }[] = [];
  for (const kind of MANUAL_KINDS) {
    const g = group(all.filter((h) => h && typeof h === "object" && (h as ManualWorkHit).kind === kind));
    if (!g.length) continue;
    const people = new Set<string>();
    let anon = false;
    for (const h of all) {
      const x = h as Partial<ManualWorkHit>;
      if (!x || x.kind !== kind || x.counts === false || validSourceLink(x.source) === NO_SOURCE) continue;
      const a = cleanAuthor(x.author);
      if (a) people.add(a.replace(/^@/, "").toLowerCase()); else anon = true;
    }
    rows.push({ kind, authors: people.size + (anon ? 1 : 0) });
  }
  const top = rows.filter((r) => r.authors >= WEEK_MIN).sort((a, b) => b.authors - a.authors || a.kind.localeCompare(b.kind)).slice(0, 3);
  if (!top.length) return "";
  return `- Done by hand, most often seen this week: ${top.map((r) => `${r.kind} (${r.authors} people)`).join(", ")}.`;
}
