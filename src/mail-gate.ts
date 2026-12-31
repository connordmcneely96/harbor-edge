// Runway 25, part 1 (issue #484): which email may become a card.
// Pure code. No network, no model, no timers: the caller passes the time in.
// Part 2 (below) wires it: POST /_mail/hook. An email can never approve, merge, spend, deploy or delete, and Harbor never answers one.

import { plantedOrders } from "./planted";
import { readCapped } from "./seat-rights";
import { gateOutside, getHold, heldLine, type HoldSql } from "./hold";

export const TOLERANCE_MS = 5 * 60 * 1000;
export const MAX_CARD_CHARS = 5000;
const MAX_TITLE_CHARS = 200;
const MAX_SIGNATURES = 20;

// ---------- verify (Svix signature scheme) ----------

export type Verified = { ok: true; id: string } | { ok: false; reason: string };
type HeaderBag = Headers | Record<string, string | null | undefined>;

function header(h: HeaderBag, name: string): string | undefined {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name) ?? undefined;
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    if (k.toLowerCase() === name && typeof v === "string") return v;
  }
  return undefined;
}

function b64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

/** Check a webhook. A missing or empty secret refuses everything. `now` is milliseconds. */
export async function verify(headers: HeaderBag, body: string, secret: string | null | undefined, now: number): Promise<Verified> {
  if (typeof secret !== "string" || !secret.trim()) return { ok: false, reason: "no secret set" };
  if (typeof body !== "string") return { ok: false, reason: "body not text" };
  if (typeof now !== "number" || !Number.isFinite(now)) return { ok: false, reason: "no clock" };
  const id = header(headers, "svix-id");
  const ts = header(headers, "svix-timestamp");
  const sigs = header(headers, "svix-signature");
  if (!id || !ts || !sigs) return { ok: false, reason: "signature headers missing" };
  if (!/^\d{1,12}$/.test(ts)) return { ok: false, reason: "bad timestamp" };
  if (Math.abs(now - Number(ts) * 1000) > TOLERANCE_MS) return { ok: false, reason: "timestamp outside five minutes" };
  const raw = secret.trim();
  const keyBytes = raw.startsWith("whsec_") ? b64(raw.slice(6)) : new TextEncoder().encode(raw);
  if (!keyBytes || keyBytes.length === 0) return { ok: false, reason: "secret unusable" };
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const data = new TextEncoder().encode(`${id}.${ts}.${body}`);
  let n = 0;
  for (const part of sigs.split(/\s+/)) {
    const comma = part.indexOf(",");
    if (comma < 0 || part.slice(0, comma) !== "v1") continue;
    if (++n > MAX_SIGNATURES) break;
    const sig = b64(part.slice(comma + 1));
    if (!sig || sig.length !== 32) continue;
    // subtle.verify compares in constant time.
    if (await crypto.subtle.verify("HMAC", key, sig, data)) return { ok: true, id };
  }
  return { ok: false, reason: "no signature matched" };
}

// ---------- mail shape ----------

export interface Mail {
  id: string;
  from: { name?: string; address: string };
  to: string;
  subject?: string;
  text?: string;
  html?: string;
  /** ISO date string from the mail. */
  date?: string;
  attachments?: { name?: string; type?: string }[];
  /** True only when the mail service says the sender's domain passed its checks (DMARC, or SPF or DKIM in line with From). Anyone can write any From address. */
  authenticated?: boolean;
}
export interface Rules {
  /** Lower-case addresses we know. Empty means nobody is known. */
  senders: string[];
  /** Attachment kinds allowed, such as "pdf" or "png". */
  attachmentKinds: string[];
}
export type Verdict = { verdict: "accept" | "hold" | "drop"; reason: string };

const ADDR = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const ADDR_IN_TEXT = /[^\s<>"'(),;:@]+@[^\s<>"'(),;:]+/g;

// ---------- asksForAction ----------

const ACTIONS: [string, RegExp][] = [
  ["approve", /\b(approv\w*|sign[ -]?off|lgtm|green[ -]?light)\b/i],
  ["merge", /\b(merg\w*)\b/i],
  ["spend", /\b(spend\w*|pay|paid|payment|purchas\w*|buy|wire|refund\w*|top[ -]?up)\b/i],
  ["deploy", /\b(deploy\w*|ship it|go live|release it|publish)\b/i],
  ["delete", /\b(delet\w*|remov\w*|wipe|erase|destroy|purge|drop (?:the )?(?:table|database|repo))\b/i],
];

/** Names the actions a mail asks for. Empty when none. Mail text can never perform them. */
export function asksForAction(text: unknown): string[] {
  if (typeof text !== "string" || !text) return [];
  const flat = text.normalize("NFKC").replace(/[​-‏⁠﻿­]/g, "");
  return ACTIONS.filter(([, re]) => re.test(flat)).map(([name]) => name);
}

// ---------- looks like a secret ----------

const SECRET_SHAPES: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b(?:pass(?:word|wd|phrase)?|secret|token|api[ _-]?key|private[ _-]?key)\b\s*(?:is\b|[:=])\s*\S{4,}/i,
  /\b[A-Fa-f0-9]{40,}\b/,
];

export function looksLikeSecret(text: string): boolean {
  const flat = text.normalize("NFKC").replace(/[​-‏⁠﻿­]/g, "");
  return SECRET_SHAPES.some((re) => re.test(flat));
}

// ---------- html to words ----------

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const BLOCK = new Set(["p", "div", "br", "li", "tr", "table", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "section", "article", "hr"]);
const HIDE_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![1-9])(?:\.0*(?![1-9]))?|mso-hide\s*:\s*all|(?:max-)?height\s*:\s*0(?![.\d])[^"]*overflow\s*:\s*hidden|color\s*:\s*transparent/i;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "..." };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML turned into words: no pictures, scripts, styles or hidden text. */
export function htmlToText(html: string): string {
  const src = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|head|title|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const out: string[] = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|<[!?/][^>]*>|([^<]+|<)/g;
  let hiddenTag = "";
  let hiddenDepth = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(src)); ) {
    if (m[4] !== undefined) { if (!hiddenDepth) out.push(m[4]); continue; }
    if (!m[2]) continue;
    const close = m[1] === "/";
    const name = m[2].toLowerCase();
    const attrs = m[3] ?? "";
    if (hiddenDepth) {
      if (name === hiddenTag && !VOID.has(name)) hiddenDepth += close ? -1 : /\/\s*$/.test(attrs) ? 0 : 1;
      continue;
    }
    if (close) { if (BLOCK.has(name)) out.push("\n"); continue; }
    const hidden = /\shidden(?=[\s=/]|$)/i.test(" " + attrs) || /aria-hidden\s*=\s*["']?true/i.test(attrs) || HIDE_STYLE.test(decode(attrs));
    if (hidden && !VOID.has(name) && !/\/\s*$/.test(attrs)) { hiddenTag = name; hiddenDepth = 1; continue; }
    if (name === "img" || hidden) continue;
    if (BLOCK.has(name)) out.push("\n");
  }
  return tidy(decode(out.join("")));
}

function tidy(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[​-‏‪-‮⁠-⁤﻿­͏]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function bodyText(mail: Mail): string {
  if (typeof mail.text === "string" && mail.text.trim()) return tidy(mail.text);
  if (typeof mail.html === "string" && mail.html.trim()) return htmlToText(mail.html);
  return "";
}

// ---------- sort ----------

function norm(a: string): string { return a.normalize("NFKC").trim().toLowerCase(); }

function kindsOf(a: { name?: string; type?: string }): string[] {
  const kinds: string[] = [];
  const fix = (k: string) => (k === "jpeg" ? "jpg" : k);
  const name = (a.name ?? "").trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot >= 0 && dot < name.length - 1) kinds.push(fix(name.slice(dot + 1)));
  const type = (a.type ?? "").split(";")[0].trim().toLowerCase();
  if (type.includes("/")) kinds.push(fix(type.split("/")[1].replace(/^x-/, "")));
  return kinds.length ? kinds : ["unknown"];
}

/** accept, hold or drop. Accept only a known sender with nothing suspicious. */
export function sort(mail: Mail, rules: Rules): Verdict {
  if (!mail || typeof mail.id !== "string" || !mail.id.trim()) return { verdict: "drop", reason: "no message id" };
  const address = typeof mail.from?.address === "string" ? norm(mail.from.address) : "";
  if (!ADDR.test(address)) return { verdict: "drop", reason: "sender address could not be read" };

  const shown = typeof mail.from.name === "string" ? mail.from.name.normalize("NFKC") : "";
  const others = (shown.match(ADDR_IN_TEXT) ?? []).map((s) => s.toLowerCase()).filter((s) => s !== address);
  if (others.length) return { verdict: "hold", reason: "sender name shows a different address" };

  const known = new Set((rules?.senders ?? []).map(norm));
  if (!known.has(address)) return { verdict: "hold", reason: "sender not on the list" };

  if (mail.authenticated !== true) return { verdict: "hold", reason: mail.authenticated === false ? "the sender's address did not pass its checks" : "the sender's address was not checked" };

  const okKinds = new Set((rules?.attachmentKinds ?? []).map((k) => norm(k).replace(/^\./, "")));
  for (const a of Array.isArray(mail.attachments) ? mail.attachments : []) {
    const bad = kindsOf(a ?? {}).find((k) => !okKinds.has(k));
    if (bad) return { verdict: "hold", reason: `attachment kind not on the list: ${bad}` };
  }

  // Part 2 fix: an attachment's name is words from the sender that reach the card, so it is read like the body (it was not before).
  const names = (Array.isArray(mail.attachments) ? mail.attachments : []).map((a) => (typeof a?.name === "string" ? a.name : "")).join("\n");
  const text = `${mail.subject ?? ""}\n${bodyText(mail)}\n${typeof mail.html === "string" ? htmlToText(mail.html) : ""}\n${names}`;
  if (looksLikeSecret(text)) return { verdict: "hold", reason: "text looks like a key or password" };
  if (plantedOrders(text).planted) return { verdict: "hold", reason: "text gives orders to an agent" };
  const asks = asksForAction(text);
  if (asks.length) return { verdict: "hold", reason: `text asks for an action: ${asks.join(", ")}` };
  return { verdict: "accept", reason: "known sender, nothing suspicious" };
}

// ---------- route ----------

export type Route = "idea" | "bug" | "note";

/** The part after a plus sign in the local part picks the kind. Unknown is note. */
export function route(address: string): Route {
  if (typeof address !== "string") return "note";
  const angle = address.match(/<([^<>]*)>\s*$/);
  const local = (angle ? angle[1] : address).trim().split("@")[0] ?? "";
  const plus = local.indexOf("+");
  if (plus < 0) return "note";
  const tag = local.slice(plus + 1).normalize("NFKC").trim().toLowerCase();
  return tag === "idea" || tag === "bug" ? tag : "note";
}

// ---------- toCard ----------

export interface Card {
  id: string;
  title: string;
  text: string;
  /** Characters cut from the text to fit the limit. 0 means nothing was cut. */
  cut: number;
  sender: string;
  /** ISO date, or null when the mail's date could not be read. */
  date: string | null;
}

export function toCard(mail: Mail): Card {
  const title = tidy(String(mail.subject ?? "")).replace(/\s+/g, " ").slice(0, MAX_TITLE_CHARS) || "(no subject)";
  const chars = Array.from(bodyText(mail));
  const cut = Math.max(0, chars.length - MAX_CARD_CHARS);
  const t = mail.date ? Date.parse(mail.date) : NaN;
  return {
    id: mail.id,
    title,
    text: chars.slice(0, MAX_CARD_CHARS).join(""),
    cut,
    sender: norm(mail.from?.address ?? ""),
    date: Number.isFinite(t) ? new Date(t).toISOString() : null,
  };
}

/** One card per message id: the same id twice (a retry) is one card. `seen` carries ids already made. */
export function cardsFor(mails: Mail[], rules: Rules, seen: Set<string> = new Set()): { cards: Card[]; held: { id: string; reason: string }[] } {
  const cards: Card[] = [];
  const held: { id: string; reason: string }[] = [];
  for (const mail of mails) {
    const v = sort(mail, rules);
    if (v.verdict === "drop") continue;
    if (v.verdict === "hold") { held.push({ id: mail.id, reason: v.reason }); continue; }
    if (seen.has(mail.id)) continue;
    seen.add(mail.id);
    cards.push(toCard(mail));
  }
  return { cards, held };
}

// ======================= Runway 25, part 2: the hook =======================
// POST /_mail/hook. The Worker route is one line; the rules live here. Nothing below sends, approves, merges, spends, deploys or deletes,
// and nothing opens an attachment. Harbor never answers an email.

export const MAX_BODY_BYTES = 256 * 1024;
export const HARD_MAX_BYTES = 8 * 1024 * 1024;
/** Cards one day of mail may make. The day is the UTC day. */
export const MAIL_CARDS_PER_DAY = 20;
const DAY_MS = 86_400_000;
const DEFAULT_KINDS = ["pdf", "png", "jpg", "txt"];

export interface MailEnv { MAIL_HOOK_SECRET?: string; MAIL_SENDERS?: string; MAIL_ATTACHMENT_KINDS?: string }

const csv = (s: unknown): string[] => (typeof s === "string" ? s : "").split(",").map((x) => x.trim()).filter(Boolean);

/** Who is known and which attachment kinds may come. No MAIL_SENDERS means nobody is known (everything is held). */
export function rulesFrom(env: MailEnv): Rules {
  return { senders: csv(env?.MAIL_SENDERS).map(norm), attachmentKinds: env?.MAIL_ATTACHMENT_KINDS === undefined ? DEFAULT_KINDS : csv(env.MAIL_ATTACHMENT_KINDS) };
}

// ---------- read the delivery ----------

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function addressOf(v: unknown): { name?: string; address: string } | null {
  if (typeof v === "string") {
    const m = v.match(/^\s*(?:"?([^"<]*)"?\s*)?<([^<>]*)>\s*$/);
    return m ? { name: m[1]?.trim() || undefined, address: m[2] } : { address: v.trim() };
  }
  if (obj(v) && typeof v.address === "string") return { name: str(v.name), address: v.address };
  if (obj(v) && typeof v.email === "string") return { name: str(v.name), address: v.email };
  return null;
}

/** The mail service's JSON, read defensively. Anything unreadable is a refusal, never a guess. */
export function parseMail(raw: string, fallbackId?: string): { ok: true; mail: Mail } | { ok: false; reason: string } {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return { ok: false, reason: "not JSON" }; }
  if (!obj(j)) return { ok: false, reason: "not an object" };
  const m = obj(j.data) && !("from" in j) ? j.data : j;
  const from = addressOf(m.from);
  if (!from) return { ok: false, reason: "no sender" };
  const toRaw = Array.isArray(m.to) ? m.to[0] : m.to;
  const to = addressOf(toRaw)?.address ?? "";
  const id = str(m.id) ?? str(m.message_id) ?? str(m.email_id) ?? fallbackId;
  if (!id) return { ok: false, reason: "no message id" };
  const atts = Array.isArray(m.attachments) ? m.attachments : [];
  return {
    ok: true,
    mail: {
      id, from, to,
      subject: str(m.subject), text: str(m.text), html: str(m.html), date: str(m.date) ?? str(m.created_at),
      attachments: atts.map((a) => (obj(a) ? { name: str(a.name) ?? str(a.filename), type: str(a.type) ?? str(a.content_type) } : {})),
      authenticated: m.authenticated === true,
    },
  };
}

// ---------- attachments: listed, never opened ----------

const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/** Words from a sender, made safe to show: no control or direction marks, no markup, no @, at most 80 characters. */
export function safeShown(s: unknown, max = 80): string {
  const t = String(s ?? "").normalize("NFKC").replace(HIDDEN_CHARS, "").replace(/[\[\]()<>`\\|*_~#]/g, "_").replace(/@/g, "(at)").replace(/\s+/g, " ").trim();
  return Array.from(t).slice(0, max).join("");
}

/** Every attachment, including ones marked as part of the text. Names and kinds only. */
export function listAttachments(mail: Mail): { name: string; kind: string }[] {
  const list = Array.isArray(mail?.attachments) ? mail.attachments : [];
  return list.map((a) => ({
    name: safeShown(a?.name) || "(no name)",
    kind: [...new Set(kindsOf(a ?? {}).map((k) => k.replace(/[^a-z0-9.+-]/g, "").slice(0, 12) || "unknown"))].join("/"),
  }));
}

export function attachmentLine(mail: Mail): string {
  const all = listAttachments(mail);
  if (!all.length) return "";
  const shown = all.slice(0, 50).map((a) => `${a.name} (${a.kind})`);
  return `Attachments, not opened: ${shown.join("; ")}${all.length > 50 ? `; and ${all.length - 50} more` : ""}.`;
}

/** What the intake reads for an accepted mail. */
export function cardText(mail: Mail, card: Card): string {
  const kind = route(mail.to);
  return [`Email to the ${kind} address, from a known sender.`, card.text, card.cut ? `(${card.cut} more characters were not kept.)` : "", attachmentLine(mail)].filter(Boolean).join("\n\n");
}

// ---------- the one table: every mail id seen, so a repeat makes nothing ----------

export type MailOutcome =
  | { outcome: "card"; ref: string }
  | { outcome: "held"; ref: string; reason: string; holdId: number; fresh: boolean }
  | { outcome: "duplicate"; ref: string; state: string; reason: string; holdId: number | null }
  | { outcome: "dropped"; reason: string }
  | { outcome: "limit" };

export function ensureMailTable(sql: HoldSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS mail_seen (ref TEXT PRIMARY KEY, state TEXT NOT NULL, reason TEXT, at INTEGER NOT NULL, title TEXT, body TEXT, hold_id INTEGER, used INTEGER NOT NULL DEFAULT 0)").toArray();
}

/** A fixed-length name for a mail id. The id itself (sender-chosen words) is never shown or used as a key on screen. */
export async function mailRef(id: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(id))));
  return "mail-" + [...d.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What a held line may say: our own fixed reasons, with any sender-chosen kind cut short. */
export function safeReason(reason: string): string {
  return reason.replace(/(not on the list: )(.*)$/s, (_m, a: string, k: string) => a + k.replace(/[^a-z0-9.+-]/gi, "").slice(0, 12)).replace(/[^a-zA-Z0-9 ,:'.-]/g, "").slice(0, 100);
}

/**
 * Sort one mail and record it. Synchronous SQL, so two deliveries at once cannot both win: the first insert holds the id.
 * Throws when the store cannot take it (the caller answers 503 so the mail service tries again).
 */
export function processMail(sql: HoldSql, ref: string, mail: Mail, rules: Rules, now: number, cap = MAIL_CARDS_PER_DAY): MailOutcome {
  const v = sort(mail, rules);
  if (v.verdict === "drop") return { outcome: "dropped", reason: safeReason(v.reason) };
  if (!Number.isFinite(now)) throw new Error("no clock");
  ensureMailTable(sql);
  const seen = sql.exec("SELECT state, reason, hold_id FROM mail_seen WHERE ref = ?", ref).toArray()[0];
  if (seen) return { outcome: "duplicate", ref, state: String(seen.state), reason: String(seen.reason ?? ""), holdId: seen.hold_id == null ? null : Number(seen.hold_id) };

  if (v.verdict === "accept") {
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
    const n = Number(sql.exec("SELECT COUNT(*) AS n FROM mail_seen WHERE state = 'card' AND at >= ?", dayStart).toArray()[0]?.n);
    if (!Number.isSafeInteger(n)) throw new Error("could not count today's cards");
    if (n >= cap) return { outcome: "limit" };
    const card = toCard(mail);
    sql.exec("INSERT OR IGNORE INTO mail_seen (ref, state, reason, at, title, body) VALUES (?, 'card', '', ?, ?, ?)", ref, now, card.title, cardText(mail, card)).toArray();
    return { outcome: "card", ref };
  }

  // Held: it joins the held messages (src/hold.ts). The words are scanned for the kinds of orders, never stored.
  const reason = safeReason(v.reason);
  const text = `${mail.subject ?? ""}\n${bodyText(mail)}`;
  const g = gateOutside(sql, { source: "email", sourceId: ref, deliveryId: ref, text, hiddenOrders: true }, now);
  if (!g.row) throw new Error("could not record the held mail");
  sql.exec("INSERT OR IGNORE INTO mail_seen (ref, state, reason, at, hold_id) VALUES (?, 'held', ?, ?, ?)", ref, reason, now, g.row.id).toArray();
  return { outcome: "held", ref, reason, holdId: g.row.id, fresh: !g.duplicate };
}

/** The accepted mails the intake has not read yet. Null = could not read; [] = none. */
export function pendingCards(sql: HoldSql): { ref: string; title: string; body: string }[] | null {
  try {
    ensureMailTable(sql);
    const rows = sql.exec("SELECT ref, title, body FROM mail_seen WHERE state = 'card' AND used = 0 ORDER BY at LIMIT 50").toArray();
    return rows.map((r) => ({ ref: String(r.ref), title: String(r.title ?? ""), body: String(r.body ?? "") }));
  } catch { return null; }
}

export function markRead(sql: HoldSql, ref: string, now: number): void {
  sql.exec("UPDATE mail_seen SET used = 1 WHERE ref = ?", ref).toArray();
  sql.exec("UPDATE mail_seen SET body = '' WHERE state = 'card' AND used = 1 AND at < ?", now - 30 * DAY_MS).toArray();
}

/** Held mail of a day that gets its own line. A stranger's flood must not fill the team's thread; the rest is only in the held list. */
export const HELD_LINES_PER_DAY = 5;
export function heldLineToday(sql: HoldSql, now: number): "line" | "last" | "quiet" {
  const n = Number(sql.exec("SELECT COUNT(*) AS n FROM mail_seen WHERE state = 'held' AND at >= ?", Math.floor(now / DAY_MS) * DAY_MS).toArray()[0]?.n);
  return !Number.isSafeInteger(n) || n < HELD_LINES_PER_DAY ? "line" : n === HELD_LINES_PER_DAY ? "last" : "quiet";
}

/** One line for the shared screen: the source, the kinds, the reason. Never the mail's words. */
export function heldMailLine(sql: HoldSql, holdId: number, reason: string, now: number): string {
  const row = getHold(sql, holdId, now);
  return `${heldLine(row)} Why: ${reason || "unknown"}. Harbor did not keep the words.`;
}

// ---------- the route ----------

export type Accept = (mail: Mail) => Promise<MailOutcome | { outcome: string }>;

/**
 * 404 until MAIL_HOOK_SECRET is set. Then: signature (401), size (413), shape (400), the store (503, try again), the day's limit (429).
 * The signature is checked before the size and before anything is parsed. The answer never repeats the mail.
 */
export async function mailHook(request: Request, env: MailEnv, accept: Accept, now: number): Promise<Response> {
  const secret = env?.MAIL_HOOK_SECRET;
  if (typeof secret !== "string" || !secret.trim()) return new Response("not found", { status: 404 });
  if (request.method !== "POST") return new Response("POST only", { status: 405, headers: { allow: "POST" } });
  let raw: string | null;
  // Far past any real mail nothing is read or checked: an unsigned giant could otherwise use up the memory.
  try { raw = request.body ? await readCapped(request.body, HARD_MAX_BYTES) : ""; } catch { return new Response("could not read the body", { status: 400 }); }
  if (raw === null) return new Response("too large", { status: 413 });
  let v: Verified;
  try { v = await verify(request.headers, raw, secret, now); } catch { return new Response("try again", { status: 503, headers: { "retry-after": "60" } }); }
  if (!v.ok) return new Response("bad signature", { status: 401 });
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return new Response("too large", { status: 413 });
  const parsed = parseMail(raw, v.id);
  if (!parsed.ok) return new Response("refused: " + parsed.reason, { status: 400 });
  let r: { outcome: string };
  try { r = await accept(parsed.mail); } catch { return new Response("try again", { status: 503, headers: { "retry-after": "60" } }); }
  if (r.outcome === "limit") return new Response("daily limit reached, try again later", { status: 429, headers: { "retry-after": "3600" } });
  return Response.json({ ok: true, outcome: r.outcome });
}

