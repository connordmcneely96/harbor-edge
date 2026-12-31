// Runway 25, part 1 (issue #484): which email may become a card.
// Pure code. No network, no model, no timers: the caller passes the time in.
// Nothing in Harbor calls this yet. An email can never approve, merge, spend, deploy or delete.

import { plantedOrders } from "./planted";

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
  for (const a of mail.attachments ?? []) {
    const bad = kindsOf(a ?? {}).find((k) => !okKinds.has(k));
    if (bad) return { verdict: "hold", reason: `attachment kind not on the list: ${bad}` };
  }

  const text = `${mail.subject ?? ""}\n${bodyText(mail)}\n${typeof mail.html === "string" ? htmlToText(mail.html) : ""}`;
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
