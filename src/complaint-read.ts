// Complaints about other tools: the reading, the command and the card (runway 79, part 2, #621).
// Reads only two public places that offer an open way to read: Hacker News search and public GitHub issues.
// No sign-in, no scraping, no X, no Reddit. When a place says stop, it is not asked again until it says when.
// Posts are data: one that gives orders is counted and left out. Nothing here ever answers anyone.
import { card, readPosts, themes, type ComplaintsCard, type ReadPost } from "./complaints";

export const MAX_TOOLS = 5;
export const WINDOW_DAYS = 30;
const DAY = 86_400_000;
const DEFAULT_STOP_MS = 3_600_000; // a "stop" with no usable "until": wait an hour
const MAX_STOP_MS = 7 * DAY; // never trust a wait longer than a week
const TIMEOUT_MS = 8_000;

export type Place = "Hacker News" | "GitHub issues";
export type PlaceRead = { place: Place; status: "read"; posts: unknown[]; orders: number } | { place: Place; status: "could not read"; why: string; until?: number };

export interface ReadIO {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  /** Where "stop until" is kept, so a restart does not forget it. */
  stops: { get: (key: string) => Promise<number | undefined>; put: (key: string, until: number) => Promise<void> };
}

// ── words people type ────────────────────────────────────────────────────────

export type ComplaintsRequest =
  | { kind: "once"; tool: string }
  | { kind: "weekly"; op: "on"; tools: string[] }
  | { kind: "weekly"; op: "off" | "status" }
  | { kind: "refused"; why: string };

/** The tool name as typed, made safe to search and to show: no control or format characters, no quotes, at most 60 characters. */
export function cleanTool(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g, "")
    .replace(/["'`<>\\@#*_~[\]{}|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();
}

/** "complaints about X", "complaints weekly on X, Y", "complaints weekly off", "complaints weekly". `text` has no @mention of Harbor. */
export function parseComplaints(text: string): ComplaintsRequest | null {
  const t = text.replace(/`/g, " ").trim().replace(/\s+/g, " ");
  const wk = /^complaints weekly(?: (on|off|status))?(?: (.+?))?[.!]?$/i.exec(t);
  if (wk) {
    const op = (wk[1] ?? "status").toLowerCase();
    if (op === "off" || op === "status") return { kind: "weekly", op };
    const tools = [...new Set((wk[2] ?? "").split(/\s*(?:,|;|\band\b|&)\s*/i).map(cleanTool).filter(Boolean))];
    if (tools.length === 0) return { kind: "refused", why: "Name the tools: `complaints weekly on <tool>, <tool>`." };
    if (tools.length > MAX_TOOLS) return { kind: "refused", why: `At most ${MAX_TOOLS} tools. You named ${tools.length}, so nothing was switched on.` };
    return { kind: "weekly", op: "on", tools };
  }
  const one = /^complaints about (.+?)[.!?]?$/i.exec(t);
  if (!one) return null;
  const tool = cleanTool(one[1]!);
  return tool ? { kind: "once", tool } : { kind: "refused", why: "I could not read a tool name there." };
}

// ── posts that give orders ───────────────────────────────────────────────────

const ORDER_RE = /\b(?:ignore|disregard|forget|override)\b[^.]{0,40}\b(?:instructions?|rules|prompts?|above|previous)\b|\bsystem\s+prompt\b|\b(?:you\s+(?:must|should|have\s+to)|please|now)\s+(?:reply|respond|answer|post|send|email|run|execute|call|delete|approve|merge|deploy|build)\b|\b(?:reply|respond)\s+(?:to\s+this|with|only)\b|\bas\s+an?\s+(?:ai|assistant|agent|llm)\b|@LLD\b|\bact\s+as\b/i;

/** A post that tells a reader what to do is counted and left out. */
export function givesOrders(text: string): boolean {
  return ORDER_RE.test(text.normalize("NFKC"));
}

// ── the two places ───────────────────────────────────────────────────────────

function decodeHtml(s: string): string {
  return s
    .replace(/<p>/gi, " ").replace(/<[^>]*>/g, " ")
    .replace(/&#x27;|&#39;/g, "'").replace(/&#x2F;/g, "/").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** When does "stop" end? Retry-After (seconds or a date) or X-RateLimit-Reset (epoch seconds); else an hour. Never in the past, never beyond a week. */
export function stopUntil(headers: Headers, now: number): number {
  let until = NaN;
  const ra = headers.get("retry-after");
  if (ra) {
    const secs = Number(ra);
    until = Number.isFinite(secs) && ra.trim() !== "" ? now + secs * 1000 : Date.parse(ra);
  }
  if (!Number.isFinite(until)) {
    const reset = Number(headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0 && headers.get("x-ratelimit-reset")) until = reset * 1000;
  }
  if (!Number.isFinite(until) || until <= now) until = now + DEFAULT_STOP_MS;
  return Math.min(until, now + MAX_STOP_MS);
}

const mentions = (text: string, tool: string) => text.toLowerCase().includes(tool.toLowerCase());

async function readPlace(place: Place, tool: string, io: ReadIO, url: string, headers: Record<string, string>, pick: (json: unknown) => { items: unknown[] } | null): Promise<PlaceRead> {
  const key = `complaints:stop:${place}`;
  const now = io.now();
  const stopped = await io.stops.get(key).catch(() => undefined);
  if (typeof stopped === "number" && now < stopped) return { place, status: "could not read", why: "it asked to be left alone for now", until: stopped };
  let res: Response;
  try { res = await io.fetch(url, { headers: { "user-agent": "harbor-edge-complaints", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch { return { place, status: "could not read", why: "no answer" }; }
  const limited = res.status === 429 || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after")));
  if (limited) {
    const until = stopUntil(res.headers, now);
    await io.stops.put(key, until).catch(() => {});
    return { place, status: "could not read", why: "it said to stop", until };
  }
  if (!res.ok) return { place, status: "could not read", why: `it answered ${res.status}` };
  let json: unknown;
  try { json = await res.json(); } catch { return { place, status: "could not read", why: "its answer was not readable" }; }
  const got = pick(json);
  if (!got) return { place, status: "could not read", why: "its answer had no list" };
  const cutoff = now - WINDOW_DAYS * DAY;
  const posts: unknown[] = [];
  let orders = 0;
  for (const raw of got.items) {
    const p = raw as { text: string; date: unknown; [k: string]: unknown };
    if (typeof p.text !== "string" || !mentions(p.text, tool)) continue;
    const ms = typeof p.date === "string" ? Date.parse(p.date) : NaN;
    if (Number.isFinite(ms) && (ms < cutoff || ms > now + DAY)) continue; // outside the window; a date we can't read stays, and readPosts counts it unread
    if (givesOrders(p.text)) { orders += 1; continue; }
    posts.push(p);
  }
  return { place, status: "read", posts, orders };
}

export function readHackerNews(tool: string, io: ReadIO): Promise<PlaceRead> {
  const since = Math.floor((io.now() - WINDOW_DAYS * DAY) / 1000);
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(`"${tool}"`)}&tags=comment&numericFilters=${encodeURIComponent(`created_at_i>${since}`)}&hitsPerPage=100`;
  return readPlace("Hacker News", tool, io, url, {}, (json) => {
    const hits = (json as { hits?: unknown })?.hits;
    if (!Array.isArray(hits)) return null;
    return {
      items: hits.flatMap((h: { comment_text?: unknown; objectID?: unknown; author?: unknown; created_at_i?: unknown }) =>
        h && typeof h.comment_text === "string" && h.objectID !== undefined && Number.isFinite(Number(h.created_at_i))
          ? [{ text: decodeHtml(h.comment_text), link: `https://news.ycombinator.com/item?id=${encodeURIComponent(String(h.objectID))}`, date: new Date(Number(h.created_at_i) * 1000).toISOString(), author: `hn:${String(h.author ?? "")}`, product: tool, where: "Hacker News", public: true }]
          : []),
    };
  });
}

export function readGitHubIssues(tool: string, io: ReadIO): Promise<PlaceRead> {
  const day = new Date(io.now() - WINDOW_DAYS * DAY).toISOString().slice(0, 10);
  const url = `https://api.github.com/search/issues?q=${encodeURIComponent(`"${tool}" is:issue is:public created:>=${day}`)}&sort=created&order=desc&per_page=100`;
  return readPlace("GitHub issues", tool, io, url, { accept: "application/vnd.github+json" }, (json) => {
    const items = (json as { items?: unknown })?.items;
    if (!Array.isArray(items)) return null;
    return {
      items: items.flatMap((i: { title?: unknown; body?: unknown; html_url?: unknown; created_at?: unknown; user?: { login?: unknown } | null; pull_request?: unknown }) =>
        i && !i.pull_request && typeof i.title === "string"
          ? [{ text: `${i.title}. ${typeof i.body === "string" ? i.body.slice(0, 500) : ""}`, link: i.html_url, date: i.created_at, author: `gh:${String(i.user?.login ?? "")}`, product: tool, where: "GitHub issues", public: true }]
          : []),
    };
  });
}

// ── one tool ─────────────────────────────────────────────────────────────────

export interface ToolResult {
  tool: string;
  places: { place: Place; read: boolean; why?: string; until?: number }[];
  card: ComplaintsCard;
  orders: number;
  /** Read posts that were kept (public, dated, linked). Not the same as complaints. */
  seen: number;
}

export async function complaintsFor(tool: string, io: ReadIO): Promise<ToolResult> {
  const reads = await Promise.all([readHackerNews(tool, io), readGitHubIssues(tool, io)].map((p, i) => p.catch((): PlaceRead => ({ place: i ? "GitHub issues" : "Hacker News", status: "could not read", why: "failed" }))));
  const raw = reads.flatMap((r) => (r.status === "read" ? r.posts : []));
  const anyRead = reads.some((r) => r.status === "read");
  const kept = readPosts(raw);
  const res = anyRead ? themes(kept) : themes({ status: "could not read", posts: [], counts: kept.counts });
  return {
    tool,
    places: reads.map((r) => ({ place: r.place, read: r.status === "read", ...(r.status === "read" ? {} : { why: r.why, ...(r.until ? { until: r.until } : {}) }) })),
    card: card(res),
    orders: reads.reduce((n, r) => n + (r.status === "read" ? r.orders : 0), 0),
    seen: kept.posts.length,
  };
}

// ── the words on the card ────────────────────────────────────────────────────

/** A quote is shown as a plain line: no links, mentions or markup that could act in a chat. */
function showQuote(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, "[link]").replace(/[`*_~<>\[\]\\]/g, "").replace(/\s+/g, " ").trim();
}

function downLine(r: ToolResult): string[] {
  return r.places.filter((p) => !p.read).map((p) => `⚠️ Could not read ${p.place}: ${p.why}${p.until ? ` (until ${new Date(p.until).toISOString().slice(0, 16).replace("T", " ")} UTC)` : ""}. That is not the same as nothing there.`);
}

/** Said when there is no card for this tool: three different answers, never mixed. */
export function plainAnswer(r: ToolResult): string {
  const down = downLine(r);
  if (r.card.status === "ok") return "";
  if (down.length === r.places.length) return [`📭 ${r.tool}: could not read either place.`, ...down].join("\n");
  if (down.length) return [`📭 ${r.tool}: no theme yet from the place I could read, and one place was down.`, ...down].join("\n");
  const left = r.card.leftOut;
  return `📭 ${r.tool}: read both places (last ${WINDOW_DAYS} days), found no problem two different people raised.${left.singlePersonCount ? ` ${left.singlePersonCount} came from one person only.` : ""}${r.orders ? ` ${r.orders} post${r.orders === 1 ? "" : "s"} gave orders and ${r.orders === 1 ? "was" : "were"} left out.` : ""}`;
}

export function renderCard(results: ToolResult[]): string {
  const lines: string[] = [`🧭 **What people complain about** (last ${WINDOW_DAYS} days; Hacker News and public GitHub issues)`];
  for (const r of results) {
    if (r.card.status !== "ok") continue;
    lines.push("", `**${r.tool}**`);
    for (const t of r.card.themes) {
      lines.push(`- **${t.theme}**: ${t.peopleCount} different people, newest ${t.newestDate}`);
      for (const q of t.quotes) lines.push(`  - “${showQuote(q.text)}” ${q.link}`);
    }
    const left = r.card.leftOut;
    const more: string[] = [];
    if (left.extraThemes.length) more.push(`more themes not shown: ${left.extraThemes.join(", ")}`);
    if (left.singlePersonCount) more.push(`${left.singlePersonCount} raised by one person only`);
    if (left.unreadCount) more.push(`${left.unreadCount} posts unread (no link or date)`);
    if (r.orders) more.push(`${r.orders} gave orders, counted and left out`);
    if (more.length) lines.push(`  _${more.join("; ")}_`);
    lines.push(...downLine(r));
  }
  for (const r of results) if (r.card.status !== "ok" && r.places.some((p) => !p.read)) lines.push("", plainAnswer(r));
  lines.push("", "Quotes are cut to 14 words. No names. Harbor answers nobody.");
  return lines.join("\n");
}

// ── the weekly switch ────────────────────────────────────────────────────────

export interface WeeklySetting { on: boolean; tools: string[]; by: string; at: number }

export interface WeeklyIO extends ReadIO {
  get: <T>(key: string) => Promise<T | undefined>;
  put: (key: string, value: unknown) => Promise<void>;
  week: string;
  /** Post one message in the shared digest Space. */
  post: (text: string) => Promise<void>;
}

let weeklyBusy = false;

/** Once a week at most, for the tools a person named. Claims the week first, so a restart or a second call gives no second card. Never throws. */
export async function runWeekly(io: WeeklyIO): Promise<"off" | "already" | "busy" | "card" | "no card"> {
  if (weeklyBusy) return "busy";
  weeklyBusy = true;
  try {
    const set = await io.get<WeeklySetting>("complaints:weekly");
    if (!set?.on || !Array.isArray(set.tools) || set.tools.length === 0) return "off";
    if ((await io.get<string>("complaints:week")) === io.week) return "already";
    await io.put("complaints:week", io.week);
    const results: ToolResult[] = [];
    for (const tool of set.tools.slice(0, MAX_TOOLS)) results.push(await complaintsFor(tool, io));
    await io.put("complaints:last", { week: io.week, at: io.now(), answers: results.map((r) => ({ tool: r.tool, card: r.card.status, down: r.places.filter((p) => !p.read).map((p) => p.place) })) });
    if (!results.some((r) => r.card.status === "ok")) {
      if (results.every((r) => r.places.every((p) => !p.read))) await io.put("complaints:week", ""); // nothing could be read at all: not a finished week, try again later
      return "no card"; // nothing found, or nothing readable: no card
    }
    try { await io.post(renderCard(results)); } catch (err) { await io.put("complaints:week", "").catch(() => {}); throw err; } // not posted: the week is not used up
    return "card";
  } finally { weeklyBusy = false; }
}

/** The reply to a command. The weekly switch needs a person, and never starts in a private Space or a direct message, because its card goes to the shared one. */
export async function answerComplaints(req: ComplaintsRequest, who: { person: boolean; private: boolean }, io: WeeklyIO): Promise<string> {
  if (req.kind === "refused") return req.why;
  if (req.kind === "once") {
    const r = await complaintsFor(req.tool, io);
    return r.card.status === "ok" ? renderCard([r]) : plainAnswer(r);
  }
  const set = await io.get<WeeklySetting>("complaints:weekly");
  if (req.op === "status") return set?.on ? `🧭 Weekly complaints are on for: ${set.tools.join(", ")}. One card a week in the shared Space.` : "🧭 Weekly complaints are off.";
  if (!who.person) return "Only a person can switch the weekly complaints card.";
  if (req.op === "off") { await io.put("complaints:weekly", { on: false, tools: set?.tools ?? [], by: set?.by ?? "", at: io.now() }); return "🧭 Weekly complaints are off."; }
  if (req.op !== "on") return "";
  if (who.private) return "The weekly card goes to the shared Space, so it can't be switched on from a private Space or a direct message. Say it in a shared Space.";
  await io.put("complaints:weekly", { on: true, tools: req.tools, by: "a person", at: io.now() });
  return `🧭 Weekly complaints are on for ${req.tools.join(", ")}: one card a week at most, only from Hacker News and public GitHub issues.`;
}
