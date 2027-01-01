// Runway 207, part 1: "Automated by", and a weekly cap on what a helper posts.
// Pure code. No network, no model, no clock of its own: the caller passes the time in.
// It never posts anything itself. "Could not read", "not on record" and "nothing found"
// are different answers here and are never turned into one another, or into 0.

// ---------- the label ----------

export type Handler = { helper: string; person: string };

export type LabelResult =
  | { status: "labelled"; text: string; line: string }
  | { status: "already"; text: string }
  | { status: "refused"; reason: "no-person" | "no-helper" | "bad-name" | "empty-post" }
  | { status: "unreadable"; reason: string };

export type StripResult =
  | { status: "found"; text: string; helper: string; person: string }
  | { status: "none"; text: string }
  | { status: "unreadable"; reason: string };

const MAX_NAME = 80;
// Zero-width characters and the like that a platform may add or drop around spaces.
const INVISIBLE = "\\u200b-\\u200d\\u2060\\ufeff\\u00ad";
const S = `[\\s${INVISIBLE}]`;
const BREAKS = "\\n\\r\\u2028\\u2029\\u0085";
// Not a person: a placeholder that means "nobody".
const NOBODY = /^(none|nobody|no one|n\/a|na|null|undefined|unknown|tbd|-+|\?+|\.+)$/i;

function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .normalize("NFC")
    .replace(new RegExp(`[${INVISIBLE}]`, "g"), "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

/** Adds one plain last line "Automated by <helper>, checked by <person>". Refuses with no person. */
export function label(post: unknown, handler: unknown): LabelResult {
  if (typeof post !== "string") return { status: "unreadable", reason: "post is not text" };
  const h = handler && typeof handler === "object" ? (handler as Record<string, unknown>) : null;
  if (!h) return { status: "refused", reason: "no-person" };
  const person = cleanName(h.person);
  if (!person || NOBODY.test(person)) return { status: "refused", reason: "no-person" };
  const helper = cleanName(h.helper);
  if (!helper || NOBODY.test(helper)) return { status: "refused", reason: "no-helper" };
  for (const n of [helper, person]) {
    // A name that could be read as the label's own words would make strip() cut the wrong thing.
    if (n.length > MAX_NAME || /automated\s+by/i.test(n) || /[,，]\s*checked\s+by/i.test(n)) {
      return { status: "refused", reason: "bad-name" };
    }
  }
  if (!post.trim()) return { status: "refused", reason: "empty-post" };
  if (strip(post).status === "found") return { status: "already", text: post };
  const line = `Automated by ${helper}, checked by ${person}`;
  return { status: "labelled", text: `${post.trimEnd()}\n${line}`, line };
}

const START = new RegExp(`Automated${S}+by`, "giu");
// The label must be the last thing in the text. A false "none" gives a second visible label;
// a false "found" would cut a person's own words, so only the end of the text counts.
const LINE = new RegExp(
  `Automated${S}+by${S}+([^]{1,200}?)${S}*[,，]${S}*checked${S}+by${S}+([^\\s${INVISIBLE}][^${BREAKS}]{0,199}?)${S}*$`,
  "iuy",
);

/** Finds the label line again, also after changed quotes, spaces or line breaks, and removes it. */
export function strip(text: unknown): StripResult {
  if (typeof text !== "string") return { status: "unreadable", reason: "text is not text" };
  const starts = [...text.matchAll(START)].map((m) => m.index as number);
  for (let i = starts.length - 1; i >= 0; i--) {
    LINE.lastIndex = starts[i];
    const m = LINE.exec(text);
    if (m) {
      const tidy = (x: string) => x.replace(new RegExp(`[${INVISIBLE}]`, "g"), "").replace(/\s+/g, " ").trim();
      return {
        status: "found",
        text: text.slice(0, starts[i]).trimEnd(),
        helper: tidy(m[1]),
        person: tidy(m[2]),
      };
    }
  }
  return { status: "none", text };
}

// ---------- the weekly cap ----------

export type PostRecord = {
  account: string;
  kind: string;
  /** An id for the draft. The same draft sent twice is one post. */
  draft?: string;
  /** Only "posted" counts. Anything else (draft, queued, failed) is not a post. */
  status: string;
  /** When it was posted: ms since 1970, a Date, or an ISO string with Z or an offset. */
  postedAt?: number | Date | string;
};

export type Caps = {
  /** IANA name, for example "America/Chicago". Weeks start on Monday 00:00 there. */
  timeZone: string;
  account: string;
  kind: string;
  /** Posts allowed per week for this account and kind. 0 is a real cap. */
  perWeek: number;
};

export type MayPost =
  | { status: "allowed"; used: number; cap: number; left: number }
  | { status: "refused"; used: number; cap: number; opensAt: string | null; opensAtMs: number | null }
  | { status: "unreadable"; reason: string };

const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" });
    formatters.set(tz, f);
  }
  return f;
}

/** The local calendar day of an instant, as days since 1970-01-01. */
function localDay(ms: number, f: Intl.DateTimeFormat): number {
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) {
    if (part.type === "year" || part.type === "month" || part.type === "day") p[part.type] = Number(part.value);
  }
  const d = new Date(0);
  d.setUTCFullYear(p.year, p.month - 1, p.day);
  d.setUTCHours(0, 0, 0, 0);
  return Math.round(d.getTime() / DAY);
}

/** 1970-01-01 was a Thursday, so (day + 3) % 7 is 0 on a Monday. */
function mondayOf(day: number): number {
  return day - (((day + 3) % 7) + 7) % 7;
}

function toMs(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  // A string with no zone would be read in the machine's zone: not accepted.
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function key(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.normalize("NFC").trim();
  return s ? s : null;
}

/** The first instant after `from` whose local day is `targetDay` or later. */
function firstInstantOnDay(targetDay: number, from: number, f: Intl.DateTimeFormat): number {
  let lo = from; // before the day
  let hi = from + 9 * DAY; // after it
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDay(mid, f) >= targetDay) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Is one more post allowed for this account and kind in the week that holds `now`?
 * Weeks start on Monday 00:00 in caps.timeZone. At the cap the answer is no, with when it opens.
 * Two callers asking at once both see the same history: the caller must record a post before
 * the next question, as this function cannot.
 */
export function mayPost(history: unknown, now: unknown, caps: unknown): MayPost {
  const bad = (reason: string): MayPost => ({ status: "unreadable", reason });
  if (!Array.isArray(history)) return bad("history is not a list");
  const c = caps && typeof caps === "object" ? (caps as Record<string, unknown>) : null;
  if (!c) return bad("no caps given");
  const account = key(c.account);
  const kind = key(c.kind);
  if (!account) return bad("caps has no account");
  if (!kind) return bad("caps has no kind");
  const cap = c.perWeek;
  if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 0) return bad("caps has no whole-number perWeek");
  if (typeof c.timeZone !== "string" || !c.timeZone) return bad("caps has no time zone");
  let f: Intl.DateTimeFormat;
  try {
    f = formatter(c.timeZone);
  } catch {
    return bad("unknown time zone");
  }
  const nowMs = toMs(now);
  if (nowMs === null) return bad("now is not a time");

  const thisWeek = mondayOf(localDay(nowMs, f));
  // The earliest posting of each draft; a draft sent again is not a second post.
  const first = new Map<string, number>();
  for (let i = 0; i < history.length; i++) {
    const e = history[i];
    if (!e || typeof e !== "object") return bad(`history entry ${i} is not a record`);
    const r = e as Record<string, unknown>;
    const a = key(r.account);
    const k = key(r.kind);
    if (!a || !k) return bad(`history entry ${i} has no account or kind`);
    if (typeof r.status !== "string") return bad(`history entry ${i} has no status`);
    if (a !== account || k !== kind) continue;
    if (r.status !== "posted") continue; // a draft counts only when posted
    const d = key(r.draft);
    if (!d) return bad(`history entry ${i} is posted with no draft id`);
    const t = toMs(r.postedAt);
    if (t === null) return bad(`history entry ${i} is posted with no readable time`);
    const seen = first.get(d);
    if (seen === undefined || t < seen) first.set(d, t);
  }
  let used = 0;
  for (const t of first.values()) if (mondayOf(localDay(t, f)) === thisWeek) used++;

  if (used < cap) return { status: "allowed", used, cap, left: cap - used };
  if (cap === 0) return { status: "refused", used, cap, opensAt: null, opensAtMs: null };
  const opens = firstInstantOnDay(thisWeek + 7, nowMs, f);
  return { status: "refused", used, cap, opensAt: new Date(opens).toISOString(), opensAtMs: opens };
}

// ---------- keeping them (runway 207, part 2) ----------
// A spec draft is the one draft Harbor writes itself (src/draft-pairs.ts). A person's approval is noted on it.
// Nothing is said then: most specs stay inside. "copy draft <card>" gives the same text with the "Automated by" line,
// and that is what the weekly limit counts. Harbor posts nothing by itself.
// Harbor's own table, made on first use inside the guarded calls below, so a failure here can never
// stop an approval, a revise or the start of the Durable Object. Nothing in this section throws.
import { specText, looksLikeKey } from "./draft-pairs";

export const HELPER = "Spec writer";
export const KIND = "draft";
export const PER_WEEK = 5;
export const TIME_ZONE = "America/Chicago";

/** The part of a SQL handle used here (a Durable Object's `ctx.storage.sql`). */
export type Sql = { exec(query: string, ...bindings: any[]): { toArray(): Record<string, unknown>[] } };

const tables = (sql: Sql): void => {
  sql.exec("CREATE TABLE IF NOT EXISTS outgoing_drafts (draft_id TEXT PRIMARY KEY, card TEXT NOT NULL DEFAULT '', helper TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, approver TEXT, approved_at INTEGER, labelled TEXT)");
};

export type Offered = "kept" | "unchanged" | "edited" | "private" | "unreadable" | "failed";
/** The draft's words as they stand. Changed words after approval take the label off and ask again. */
export function offerDraft(sql: Sql, id: string, draft: unknown, card: string, privateSpace: boolean): Offered {
  try {
    if (privateSpace) return "private"; // a private Space is never kept here
    const text = specText(draft);
    if (text === null || looksLikeKey(text) || typeof id !== "string" || !id) return "unreadable";
    tables(sql);
    const row = sql.exec("SELECT text, state FROM outgoing_drafts WHERE draft_id = ?", id).toArray()[0];
    if (!row) {
      sql.exec("INSERT OR IGNORE INTO outgoing_drafts (draft_id, card, helper, text, state) VALUES (?, ?, ?, ?, 'waiting')", id, card, HELPER, text);
      return "kept";
    }
    if (String(row.text) === text) return "unchanged";
    sql.exec("UPDATE outgoing_drafts SET text = ?, state = 'waiting', approver = NULL, approved_at = NULL, labelled = NULL WHERE draft_id = ?", text, id);
    return "edited";
  } catch { return "failed"; }
}

/** The words are about to change (a revise): the label comes off and a person is asked again. */
export function unlabelDraft(sql: Sql, id: string): "unlabelled" | "none" | "failed" {
  try {
    tables(sql);
    const row = sql.exec("SELECT state FROM outgoing_drafts WHERE draft_id = ?", id).toArray()[0];
    if (!row) return "none";
    if (row.state === "waiting") { sql.exec("UPDATE outgoing_drafts SET approver = NULL WHERE draft_id = ?", id); return "none"; } // no label yet, but the approval was for the old words
    if (row.state !== "approved") return "none";
    sql.exec("UPDATE outgoing_drafts SET state = 'waiting', approver = NULL, approved_at = NULL, labelled = NULL WHERE draft_id = ?", id);
    return "unlabelled";
  } catch { return "failed"; }
}

export type Approved =
  | { result: "approved"; text: string; line: string; left: number }
  | { result: "already"; text: string }
  | { result: "waits"; opensAt: string | null; used: number; cap: number }
  | { result: "not-checked"; reason: string }
  | { result: "none" | "failed"; reason?: string };

/** Approving. `person: true` only for someone known to be a person: an agent, or "can't tell", never labels. */
export function approveDraft(sql: Sql, id: string, who: { name: string; person: boolean }, now: number): Approved {
  try {
    if (who.person !== true) return { result: "not-checked", reason: "only a person's tap adds the label" };
    tables(sql);
    const row = sql.exec("SELECT text, state, labelled FROM outgoing_drafts WHERE draft_id = ?", id).toArray()[0];
    if (!row) return { result: "none" };
    if (row.state === "approved") return { result: "already", text: String(row.labelled) }; // a second tap counts once
    const hist = sql.exec("SELECT draft_id, helper, approved_at FROM outgoing_drafts WHERE state = 'approved'").toArray()
      .map((r) => ({ account: String(r.helper), kind: KIND, draft: String(r.draft_id), status: "posted", postedAt: Number(r.approved_at) }));
    const may = mayPost(hist, now, { timeZone: TIME_ZONE, account: HELPER, kind: KIND, perWeek: PER_WEEK });
    if (may.status === "unreadable") return { result: "failed", reason: may.reason }; // could not read: not "room", not "full"
    if (may.status === "refused") return { result: "waits", opensAt: may.opensAt, used: may.used, cap: may.cap };
    const l = label(String(row.text), { helper: HELPER, person: who.name });
    if (l.status !== "labelled" && l.status !== "already") return { result: "not-checked", reason: l.status === "refused" ? l.reason : l.reason };
    sql.exec("UPDATE outgoing_drafts SET state = 'approved', approver = ?, approved_at = ?, labelled = ? WHERE draft_id = ? AND state = 'waiting'", who.name, now, l.text, id);
    return { result: "approved", text: l.text, line: l.status === "labelled" ? l.line : "", left: may.left - 1 };
  } catch { return { result: "failed" }; }
}

/** A person approved these words. Noted only: no label yet, and nothing counts against the week. */
export function checkedDraft(sql: Sql, id: string, who: { name: string; person: boolean }): "checked" | "not a person" | "none" | "failed" {
  try {
    if (who.person !== true || !who.name.trim()) return "not a person";
    tables(sql);
    if (!sql.exec("SELECT 1 AS n FROM outgoing_drafts WHERE draft_id = ? AND state = 'waiting'", id).toArray().length) return "none";
    sql.exec("UPDATE outgoing_drafts SET approver = ? WHERE draft_id = ? AND state = 'waiting'", who.name, id);
    return "checked";
  } catch { return "failed"; }
}

/** "copy draft <card>": the text to copy, with the name of the person who approved it. */
export function copyDraft(sql: Sql, card: string, now: number): string {
  try {
    tables(sql);
    const row = sql.exec("SELECT draft_id, state, approver FROM outgoing_drafts WHERE upper(card) = ?", card.toUpperCase()).toArray()[0];
    if (!row || row.state === "rejected") return `📋 No draft on record for ${NAME(card)}. A private Space's drafts are not kept.`;
    if (!row.approver) return approvedWords({ result: "not-checked", reason: "" });
    return approvedWords(approveDraft(sql, String(row.draft_id), { name: String(row.approver), person: true }, now));
  } catch { return approvedWords({ result: "failed" }); }
}
export const copyDraftCommand = (text: string): string | null => /^copy draft `?\[?([A-Za-z]-[A-Za-z0-9]{4,12})\]?`?[.!?]?$/i.exec(String(text ?? "").trim())?.[1]?.toUpperCase() ?? null;

export function rejectDraft(sql: Sql, id: string): "rejected" | "none" | "failed" {
  try {
    tables(sql);
    if (!sql.exec("SELECT 1 AS n FROM outgoing_drafts WHERE draft_id = ?", id).toArray().length) return "none";
    sql.exec("UPDATE outgoing_drafts SET state = 'rejected', approver = NULL, approved_at = NULL, labelled = NULL WHERE draft_id = ?", id);
    return "rejected";
  } catch { return "failed"; }
}

/** The line people see after a tap. Never says "approved" for a draft that waits. */
export function approvedWords(a: Approved): string {
  switch (a.result) {
    case "approved": return `📋 Ready to copy (nothing is posted for you; ${a.left} of ${PER_WEEK} left this week):\n${a.text}`;
    case "already": return `📋 Copied before. The same words:\n${a.text}`;
    case "waits": return a.opensAt ? `⏳ The ${HELPER} has used ${a.used} of ${a.cap} this week, so this draft waits: room again on ${a.opensAt.slice(0, 10)} (Monday, Central time).` : `⏳ This draft waits: the weekly limit is ${a.cap}.`;
    case "not-checked": return "📋 Not checked yet: a person has to approve the card first.";
    case "none": return "";
    default: return "📋 Could not read the drafts just now, so the label was not added. Try again in a minute.";
  }
}

const NAME = (s: string): string => s.replace(/[`@\n]/g, (c) => (c === "@" ? "@​" : " ")).slice(0, 60);
/** `@LLD Agent drafts`: what waits, what was approved this week, how much room is left. At most 10 lines. */
export function draftsText(sql: Sql, now: number): string {
  let rows: Record<string, unknown>[];
  try {
    tables(sql);
    rows = sql.exec("SELECT draft_id, card, state, approver, approved_at FROM outgoing_drafts ORDER BY rowid DESC").toArray();
  } catch { return "📋 Could not read the drafts just now. That is not the same as none."; }
  const hist = rows.filter((r) => r.state === "approved").map((r) => ({ account: HELPER, kind: KIND, draft: String(r.draft_id), status: "posted", postedAt: Number(r.approved_at) }));
  const may = mayPost(hist, now, { timeZone: TIME_ZONE, account: HELPER, kind: KIND, perWeek: PER_WEEK });
  const room = may.status === "allowed" ? `${may.left} of ${may.cap} left this week`
    : may.status === "refused" ? `limit reached (${may.used} of ${may.cap})${may.opensAt ? `, room again ${may.opensAt.slice(0, 10)}` : ""}`
    : "room: could not be worked out";
  const used = may.status === "unreadable" ? "?" : String(may.used);
  const waiting = rows.filter((r) => r.state === "waiting");
  const out = [`📋 Drafts: ${waiting.length} waiting, ${used} copied this week, ${room}.`];
  if (!rows.length) return "📋 No drafts on record yet. Nothing is posted by Harbor; approved text is given to copy.";
  for (const r of waiting.slice(0, 5)) out.push(`- ${NAME(String(r.card || r.draft_id))}: ${r.approver ? `checked by ${NAME(String(r.approver))}. Say "copy draft ${NAME(String(r.card))}"` : "not checked yet"}`);
  if (waiting.length > 5) out.push(`- …and ${waiting.length - 5} more waiting`);
  for (const r of rows.filter((x) => x.state === "approved").slice(0, 10 - out.length)) out.push(`- copied: ${NAME(String(r.card || r.draft_id))} by ${NAME(String(r.approver ?? ""))}`);
  return out.slice(0, 10).join("\n");
}
