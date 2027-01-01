#!/usr/bin/env node
// Who reads which link before a sprint is built, and a check that an order's links were really read.
// Rules: docs/batch-rules.md. Plain code: no network, no model. Link text is data, never instructions.
//   node scripts/link-readers.mjs plan links.txt                      one reading list for each agent
//   node scripts/link-readers.mjs check order.md [--expect links.txt] exit 0 may be filed, 1 may not, 2 could not read
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** kind -> first reader, second reader, why. The second one gets what the first could not see. */
export const READERS = {
  x: { first: "Grok", second: "Claude", why: "Grok sees posts, replies and pictures; Claude's cloud browser opens posts and articles" },
  video: { first: "Gemini", second: "Claude", why: "Gemini watches the picture and hears the sound; Claude can read captions" },
  code: { first: "Claude", second: "Grok", why: "Claude opens the repo itself: the licence and the files, not only the front page" },
  web: { first: "Claude", second: "Gemini", why: "Claude reads the page and the pages it links to" },
  private: { first: "a person", second: null, why: "it needs a sign-in, so no agent is sent there" },
};

const host = (u) => u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
const is = (h, ...names) => names.some((n) => h === n || h.endsWith("." + n));

/** One of the kinds above, or null when it is not a web link. */
export function kindOf(link) {
  let u;
  try { u = new URL(String(link ?? "").trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return "private";
  const h = host(u);
  if (is(h, "x.com", "twitter.com", "t.co")) return "x"; // a video inside a post too: only Grok plays it
  if (is(h, "youtube.com", "youtu.be", "vimeo.com", "loom.com", "tiktok.com") || /\.(mp4|mov|webm|mp3|m4a)$/i.test(u.pathname)) return "video";
  if (is(h, "github.com", "gitlab.com", "huggingface.co", "raw.githubusercontent.com")) return "code";
  if (is(h, "drive.google.com", "docs.google.com", "notion.so", "mail.google.com", "localhost") || /^(10|127|192\.168)\./.test(h)) return "private";
  return "web";
}

const LINK = /https?:\/\/[^\s<>"'`|]+/g;
export const linksIn = (text) => [...new Set((String(text ?? "").match(LINK) ?? []).map((l) => l.replace(/[).,;:!?\]]+$/, "")))];
/** The same page under two spellings is one link. */
export const key = (l) => { try { const u = new URL(l); const h = host(u).replace(/^twitter\.com$/, "x.com"), x = h === "x.com"; for (const p of [...u.searchParams.keys()]) if (x || /^(utm_|si$|ref$|s$)/.test(p)) u.searchParams.delete(p); return (x ? (h + u.pathname).toLowerCase().replace(/\/(photo|video)\/\d+$/, "") : h + u.pathname).replace(/\/+$/, "") + u.search; } catch { return l; } };

export function plan(text) {
  const out = {}, seen = new Set();
  for (const l of linksIn(text)) {
    if (seen.has(key(l))) continue;
    seen.add(key(l));
    const kind = kindOf(l) ?? "private";
    (out[READERS[kind].first] ??= []).push({ link: l, kind, second: READERS[kind].second });
  }
  return out;
}

const STATES = ["full", "part", "would not open"];

/**
 * The order's "## Sources read" part, one line a link:
 *   - <link> | <reader> | full, part or would not open | <date> | took: … | missed: …
 * With no link behind the sprint the part says "No links behind it."
 */
export function check(order, expected = []) {
  const text = String(order ?? "");
  const part = /^## Sources read[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/im.exec(text)?.[1];
  if (part === undefined) return { ok: false, faults: ['no "## Sources read" part'] };
  const lines = part.split(/\r?\n/).filter((l) => /^\s*[-*] /.test(l)), faults = [], by = new Map();
  if (!lines.length && !/^\s*No links behind it\.?\s*$/im.test(part)) faults.push('the part is empty: list the links, or write "No links behind it."');
  for (const l of lines) {
    const link = linksIn(l)[0], f = l.replace(/^\s*[-*] /, "").split("|").map((s) => s.trim());
    if (!link) { faults.push(`no link in: ${l.trim().slice(0, 60)}`); continue; }
    const [, who = "", state = "", date = ""] = f, say = (n) => (f.find((s) => s.toLowerCase().startsWith(n + ":")) ?? "").slice(n.length + 1).trim();
    const wrong = [];
    if (!who) wrong.push("no reader");
    if (!STATES.includes(state.toLowerCase())) wrong.push("say full, part or would not open");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) wrong.push("no date");
    if (state.toLowerCase() !== "would not open" && !say("took")) wrong.push("nothing under took:");
    if (/^(part|would not open)$/i.test(state) && !say("missed")) wrong.push("say what was missed");
    if (wrong.length) faults.push(`${link}: ${wrong.join("; ")}`);
    const k = key(link), e = by.get(k) ?? { link, full: false, who: new Set() };
    e.full ||= state.toLowerCase() === "full"; if (who) e.who.add(who.toLowerCase());
    by.set(k, e);
  }
  for (const e of by.values()) if (!e.full && e.who.size < 2) {
    const r = READERS[kindOf(e.link) ?? "private"];
    if (r.second) faults.push(`${e.link}: not read in full, and only one reader tried. Next: ${[r.first, r.second].find((n) => !e.who.has(n.toLowerCase())) ?? "another reader"}`);
  }
  for (const l of expected) if (!by.has(key(l))) faults.push(`${l}: behind this sprint, but not in the order`);
  return { ok: !faults.length, faults };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [, , mode, file, flag, more] = process.argv;
  if (!["plan", "check"].includes(mode) || !file || (flag && (flag !== "--expect" || !more))) { console.error("Usage: link-readers.mjs plan <links> | check <order> [--expect <links>]"); process.exit(2); }
  let text, want = [];
  try { text = readFileSync(file, "utf8"); if (more) want = linksIn(readFileSync(more, "utf8")); } catch (err) { console.error(`could not read: ${err.message}`); process.exit(2); }
  if (mode === "plan") {
    for (const [who, list] of Object.entries(plan(text))) console.log(`${who}: ${list.length}\n${list.map((x) => `  ${x.link}`).join("\n")}`);
  } else {
    const r = check(text, want);
    console.log(r.ok ? "Every link was read, or two readers tried. It may be filed." : `Not ready to file:\n${r.faults.map((f) => `- ${f}`).join("\n")}`);
    process.exit(r.ok ? 0 : 1);
  }
}
