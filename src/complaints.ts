// Complaints about other tools, grouped (runway 79, part 1, #497).
// Pure code: no network, no model, no storage, no clock read. Never writes a reply.

export const MAX_QUOTE_WORDS = 14;
export const MAX_QUOTES_PER_THEME = 2;
export const MAX_CARD_THEMES = 3;
export const MIN_PEOPLE_PER_THEME = 2;

export type ThemeName = "price" | "slow" | "lost work" | "hard to use" | "limits" | "support" | "missing part";

export interface RawPost {
  text?: unknown;
  link?: unknown;
  url?: unknown;
  date?: unknown;
  product?: unknown;
  where?: unknown;
  author?: unknown;
  person?: unknown;
  public?: unknown;
  visibility?: unknown;
}

export interface ReadPost {
  text: string;
  link: string;
  date: string;
  dateMs: number;
  product: string;
  where: string;
  authorKey: string;
}

export interface ReadPostsResult {
  status: "ok" | "nothing found" | "could not read";
  posts: ReadPost[];
  counts: { input: number; kept: number; unread: number; notPublic: number; missingLink: number; missingDate: number };
}

export interface ComplaintCheck {
  verdict: "yes" | "no" | "can't tell";
  words: string[];
  reason: string;
}

export interface ThemeQuote {
  text: string;
  link: string;
}

export interface ThemeGroup {
  theme: ThemeName;
  peopleCount: number;
  newestDate: string;
  newestDateMs: number;
  quotes: ThemeQuote[];
}

export interface ThemesResult {
  status: "ok" | "nothing found" | "could not read";
  themes: ThemeGroup[];
  singlePersonCount: number;
  unreadCount: number;
  notComplaintsCount: number;
}

export interface ComplaintsCard {
  status: "ok" | "nothing found" | "could not read";
  themes: ThemeGroup[];
  leftOut: { extraThemes: ThemeName[]; singlePersonCount: number; unreadCount: number };
}

const PRAISE_RE = /\b(?:i\s+love|love\s+how|great|awesome|amazing|fantastic|works\s+great|super\s+fast|best\s+tool|thank(?:s|\s+you))\b/i;
const JOKE_RE = /(?:\/s\b|\bjk\b|\bjust\s+kidding\b|\blol\b|\bmeme\b)/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const HANDLE_RE = /@[A-Za-z0-9_.-]+/g;

const THEME_RULES: Array<{ theme: ThemeName; re: RegExp }> = [
  { theme: "price", re: /\b(?:expensive|overpriced|pricing|price|cost|costs|billing|charge|charged|paywall|subscription|fee|fees)\b/i },
  { theme: "slow", re: /\b(?:slow|sluggish|lag|laggy|lags|latency|takes\s+forever|timeout|hangs|freezing|freeze)\b/i },
  { theme: "lost work", re: /\b(?:lost\s+work|lost\s+my|deleted|wiped|vanished|corrupted|data\s+loss|disappeared|unsaved|crash(?:ed|es)?)\b/i },
  { theme: "hard to use", re: /\b(?:hard\s+to\s+use|confusing|clunky|complicated|unintuitive|ux\s+is\s+bad|difficult|painful\s+to)\b/i },
  { theme: "limits", re: /\b(?:limit|limits|limited|quota|rate\s+limit|capped|cap|too\s+small|maxed\s+out|throttled)\b/i },
  { theme: "support", re: /\b(?:support|no\s+response|unresponsive|customer\s+service|ticket|ignored|helpdesk)\b/i },
  { theme: "missing part", re: /\b(?:missing|no\s+way\s+to|doesn't\s+support|does\s+not\s+support|lack(?:s|ing)?|no\s+export|no\s+api|can't\s+export)\b/i },
];

/** Words that only name a subject. "What does it cost?" and "Pricing starts at $5" complain about nothing. */
const TOPIC_ONLY = new Set(["pricing", "price", "cost", "costs", "billing", "charge", "charged", "subscription", "fee", "fees", "limit", "limits", "limited", "quota", "rate limit", "cap", "capped", "support", "customer service", "ticket", "helpdesk", "latency", "timeout", "deleted", "missing"]);
/** What turns a subject into a complaint. */
const NEGATIVE_RE = /\b(?:too|not|no|never|nobody|without|still|again|double|doubled|twice|hidden|only|ridiculous|insane|absurd|ignored|waiting|n't|\w+n't)\b/i;
const GENERAL_COMPLAINT_RE = /\b(?:broken|bug|bugs|buggy|hate|annoying|frustrating|terrible|awful|worst|useless|fails|failed|can't|cannot|won't|issue|problem)\b/i;

function cleanText(v: unknown, maxLen = 400): string {
  if (typeof v !== "string") return "";
  return v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function stripContacts(text: string): string {
  return text.replace(EMAIL_RE, "[removed]").replace(HANDLE_RE, "[removed]").replace(/\s+/g, " ").trim();
}

function shortenQuote(text: string): string {
  const words = stripContacts(text).split(/\s+/).filter(Boolean);
  return words.slice(0, MAX_QUOTE_WORDS).join(" ");
}

function parseDate(raw: unknown): { date: string; ms: number } | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return { date: new Date(raw).toISOString().slice(0, 10), ms: raw };
  }
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw.trim());
    if (Number.isFinite(ms)) return { date: new Date(ms).toISOString().slice(0, 10), ms };
  }
  return null;
}

function webLink(v: unknown): string {
  const s = cleanText(v, 300);
  try { const u = new URL(s); return u.protocol === "https:" || u.protocol === "http:" ? s : ""; } catch { return ""; }
}

const NO_COUNTS = { input: 0, kept: 0, unread: 0, notPublic: 0, missingLink: 0, missingDate: 0 };

/** Validate and keep only public posts that carry both a link and a valid date. */
export function readPosts(list: unknown): ReadPostsResult {
  if (!Array.isArray(list)) return { status: "could not read", posts: [], counts: { ...NO_COUNTS } };
  if (list.length === 0) return { status: "nothing found", posts: [], counts: { ...NO_COUNTS } };
  const posts: ReadPost[] = [];
  let unread = 0;
  let notPublic = 0;
  let missingLink = 0;
  let missingDate = 0;
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      unread += 1;
      continue;
    }
    const p = raw as RawPost;
    if (p.visibility !== undefined ? p.visibility !== "public" || p.public === false : p.public !== true) { // public must be said, not assumed
      notPublic += 1;
      continue;
    }
    const text = cleanText(p.text, 600);
    if (!text) {
      unread += 1;
      continue;
    }
    const link = webLink(p.link ?? p.url);
    if (!link) {
      missingLink += 1;
      unread += 1;
      continue;
    }
    const parsedDate = parseDate(p.date);
    if (!parsedDate) {
      missingDate += 1;
      unread += 1;
      continue;
    }
    const authorRaw = cleanText(p.author ?? p.person, 120).toLowerCase();
    posts.push({
      text,
      link,
      date: parsedDate.date,
      dateMs: parsedDate.ms,
      product: cleanText(p.product, 80) || "not on record",
      where: cleanText(p.where, 80) || "not on record",
      authorKey: authorRaw || "nobody named", // five posts with no name may be one person: together they count as one
    });
  }
  return {
    status: posts.length === 0 ? "nothing found" : "ok",
    posts,
    counts: { input: list.length, kept: posts.length, unread, notPublic, missingLink, missingDate },
  };
}

/** Decide whether a post is a complaint, keeping the words that decided. */
export function isComplaint(post: ReadPost | { text?: string } | null | undefined): ComplaintCheck {
  const text = cleanText(post?.text, 600);
  if (!text) return { verdict: "can't tell", words: [], reason: "empty text" };
  const joke = text.match(JOKE_RE);
  if (joke) return { verdict: "no", words: [joke[0]], reason: "looks like a joke" };
  const praise = text.match(PRAISE_RE);
  if (praise && !/\bbut\b|\bhowever\b/i.test(text)) return { verdict: "no", words: [praise[0]], reason: "praise" };
  const matchedWords: string[] = [];
  for (const rule of THEME_RULES) {
    const m = text.match(rule.re);
    if (m) matchedWords.push(m[0].toLowerCase());
  }
  const general = text.match(GENERAL_COMPLAINT_RE);
  if (general) matchedWords.push(general[0].toLowerCase());
  const topicOnly = !general && matchedWords.every((w) => TOPIC_ONLY.has(w.replace(/\s+/g, " "))) && !NEGATIVE_RE.test(text);
  if (text.endsWith("?") && topicOnly) return { verdict: "no", words: ["?"], reason: "question" };
  if (matchedWords.length > 0 && topicOnly) return { verdict: "can't tell", words: [...new Set(matchedWords)], reason: "names a subject, says nothing bad about it" };
  if (matchedWords.length > 0) return { verdict: "yes", words: [...new Set(matchedWords)], reason: "complaint keywords found" };
  return { verdict: "can't tell", words: [], reason: "no clear complaint words" };
}

/** Group complaints by theme; requires at least 2 distinct people per theme. */
export function themes(input: ReadPost[] | ReadPostsResult): ThemesResult {
  // Part 2 fix: a list of already-read posts was sent back through readPosts, which wants "public: true" they no longer carry, so every one was dropped as not public.
  const isRead = (p: unknown): p is ReadPost => !!p && typeof p === "object" && typeof (p as ReadPost).authorKey === "string" && Number.isFinite((p as ReadPost).dateMs) && typeof (p as ReadPost).text === "string" && typeof (p as ReadPost).link === "string";
  const read: ReadPostsResult | null | undefined = !Array.isArray(input) ? input
    : input.length > 0 && input.every(isRead) ? { status: "ok", posts: input as ReadPost[], counts: { ...NO_COUNTS, input: input.length, kept: input.length } }
    : readPosts(input);
  if (!read || read.status === "could not read") {
    return { status: "could not read", themes: [], singlePersonCount: 0, unreadCount: 0, notComplaintsCount: 0 };
  }
  const posts = Array.isArray(read.posts) ? read.posts : [];
  const unreadCount = read.counts?.unread ?? 0;
  if (posts.length === 0) {
    return { status: "nothing found", themes: [], singlePersonCount: 0, unreadCount, notComplaintsCount: 0 };
  }
  const buckets = new Map<ThemeName, { people: Set<string>; newestMs: number; newestDate: string; quotes: ThemeQuote[]; quoted: Set<string> }>();
  let notComplaintsCount = 0;
  for (const post of posts) {
    if (isComplaint(post).verdict !== "yes") {
      notComplaintsCount += 1;
      continue;
    }
    for (const rule of THEME_RULES) {
      if (!rule.re.test(post.text)) continue;
      let b = buckets.get(rule.theme);
      if (!b) {
        b = { people: new Set(), newestMs: post.dateMs, newestDate: post.date, quotes: [], quoted: new Set() };
        buckets.set(rule.theme, b);
      }
      b.people.add(post.authorKey);
      if (post.dateMs > b.newestMs) {
        b.newestMs = post.dateMs;
        b.newestDate = post.date;
      }
      if (b.quotes.length < MAX_QUOTES_PER_THEME && !b.quoted.has(post.authorKey) && !b.quotes.some((q) => q.link === post.link)) { // part 2 fix: two quotes from two people, not one loud person twice
        b.quoted.add(post.authorKey);
        b.quotes.push({ text: shortenQuote(post.text), link: post.link });
      }
    }
  }
  const groups: ThemeGroup[] = [];
  let singlePersonCount = 0;
  for (const [theme, b] of buckets.entries()) {
    if (b.people.size < MIN_PEOPLE_PER_THEME) {
      singlePersonCount += 1;
      continue;
    }
    groups.push({ theme, peopleCount: b.people.size, newestDate: b.newestDate, newestDateMs: b.newestMs, quotes: b.quotes });
  }
  groups.sort((a, b) => b.peopleCount - a.peopleCount || b.newestDateMs - a.newestDateMs || a.theme.localeCompare(b.theme));
  return { status: groups.length === 0 ? "nothing found" : "ok", themes: groups, singlePersonCount, unreadCount, notComplaintsCount };
}

/** Build one card with at most 3 themes, no names/contact info, and no reply text. */
export function card(result: ThemesResult): ComplaintsCard {
  if (!result || result.status === "could not read") {
    return { status: "could not read", themes: [], leftOut: { extraThemes: [], singlePersonCount: 0, unreadCount: 0 } };
  }
  if (result.status === "nothing found" || result.themes.length === 0) {
    return {
      status: "nothing found",
      themes: [],
      leftOut: { extraThemes: [], singlePersonCount: result.singlePersonCount, unreadCount: result.unreadCount },
    };
  }
  return {
    status: "ok",
    themes: result.themes.slice(0, MAX_CARD_THEMES),
    leftOut: {
      extraThemes: result.themes.slice(MAX_CARD_THEMES).map((t) => t.theme),
      singlePersonCount: result.singlePersonCount,
      unreadCount: result.unreadCount,
    },
  };
}
