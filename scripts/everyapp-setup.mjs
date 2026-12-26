// 639H · Runs `everyapp setup --json` in GitHub Actions and keeps the one-time owner link out of the log.
//
// EveryApp withholds the owner link whenever CI is set, so the workflow clears CI for this step. This
// script then reads the NDJSON events, prints each one with every link-like secret replaced by "[sent to
// your phone]", masks the raw value for GitHub, and sends the owner link privately: Telegram first
// (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID), then ntfy (NTFY_TOPIC). With neither set it refuses to start,
// because the link is the owner password until it is used.
//
// Usage: node scripts/everyapp-setup.mjs --domain apps.example.com [--access]
// Exit code: the everyapp exit code (0 done, 1 error, 2 waiting on a person).

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

/** Values that must never reach a log: setup/invite/reset links and EveryApp tokens. */
const SECRET = /https?:\/\/[^\s"']*(?:#token=|[?&]token=|\/setup#|\/invite|\/reset)[^\s"']*|\b(?:est|epat|eit|ert)_[A-Za-z0-9_-]{8,}/g;

/** Secret strings found anywhere in an event (deep). */
export function secretsIn(value, out = new Set()) {
  if (typeof value === "string") for (const m of value.matchAll(SECRET)) out.add(m[0]);
  else if (Array.isArray(value)) for (const v of value) secretsIn(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) secretsIn(v, out);
  return out;
}

/** A copy of the event with every secret replaced. */
export function redact(value) {
  if (typeof value === "string") return value.replace(SECRET, "[sent to your phone]");
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  return value;
}

/** The owner link of a claim_owner event, if this is one. */
export function ownerLink(ev) {
  if (ev?.type !== "action_required" || ev.action !== "claim_owner") return null;
  const url = ev.data?.url ?? ev.data?.setupUrl;
  return typeof url === "string" && /^https:\/\//.test(url) ? url : null;
}

/** Which private channel will carry the link, or null when none is set. */
export function channel(env) {
  if (env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_CHAT_ID?.trim()) return "telegram";
  if (env.NTFY_TOPIC?.trim()) return "ntfy";
  return null;
}

export async function sendPrivately(env, text, send = fetch) {
  const via = channel(env);
  if (via === "telegram") {
    const r = await send(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN.trim()}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID.trim(), text, disable_web_page_preview: true }),
    });
    if (!r.ok) throw new Error(`Telegram answered ${r.status}`);
  } else if (via === "ntfy") {
    const server = (env.NTFY_SERVER || "https://ntfy.sh").replace(/\/$/, "");
    const headers = { Title: "EveryApp owner link", Priority: "high", Tags: "key" };
    if (env.NTFY_TOKEN?.trim()) headers.Authorization = `Bearer ${env.NTFY_TOKEN.trim()}`;
    const r = await send(`${server}/${encodeURIComponent(env.NTFY_TOPIC.trim())}`, { method: "POST", headers, body: text });
    if (!r.ok) throw new Error(`ntfy answered ${r.status}`);
  } else {
    throw new Error("no private channel");
  }
  return via;
}

/** What EveryApp reads before it installs anything, with the name Cloudflare's token page gives each permission. */
const NEEDS = [
  { name: "Account · Workers Scripts · Edit", path: (a) => `/accounts/${a}/workers/scripts` },
  { name: "Account · D1 · Edit", path: (a) => `/accounts/${a}/d1/database?per_page=10` },
  { name: "Account · Workers KV Storage · Edit", path: (a) => `/accounts/${a}/storage/kv/namespaces?per_page=10` },
];

/**
 * The permissions the token is missing, all of them at once. It can only see that a read is refused: a token with
 * Read where Edit is needed passes here and is refused later by EveryApp itself. A network fault is not "missing".
 */
export async function missingPermissions(env, domain, send = fetch) {
  const get = async (path) => {
    const r = await send(`https://api.cloudflare.com/client/v4${path}`, { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } }).catch(() => null);
    return { refused: r?.status === 401 || r?.status === 403, body: r?.ok ? await r.json().catch(() => null) : null };
  };
  const missing = [];
  for (const n of NEEDS) if ((await get(n.path(env.CLOUDFLARE_ACCOUNT_ID))).refused) missing.push(n.name);
  // The zone is the longest parent of the address this token can see.
  const parts = domain.split(".");
  let zone = null, asked = false;
  for (let i = 0; i < parts.length - 1 && !zone; i++) {
    const z = await get(`/zones?name=${encodeURIComponent(parts.slice(i).join("."))}`);
    if (z.body || z.refused) asked = true;
    zone = z.body?.result?.[0]?.id ?? null;
  }
  if (!zone && asked) missing.push("Zone · Zone · Read (and the domain under Zone Resources)");
  if (zone && (await get(`/zones/${zone}/dns_records?per_page=5`)).refused) missing.push("Zone · DNS · Edit");
  return missing;
}

/** One printable log line for an event. */
export function line(ev) {
  const e = redact(ev);
  const head = e.type === "step" ? `${e.status === "ok" ? "🟢" : e.status === "fail" ? "🔴" : "⚪"} ${e.step} ${e.status}`
    : e.type === "error" ? `🔴 ${e.code}` : e.type === "warning" ? `🟡 ${e.code}` : e.type === "action_required" ? `🟡 ${e.action}` : e.type === "done" ? "🟢 done" : `· ${e.step ?? e.type}`;
  return `${head}${e.message ? `: ${String(e.message).split("\n").slice(0, e.type === "error" ? 3 : 1).join(" ")}` : ""}`;
}

/**
 * What the run's result is. EveryApp exits 2 when only a person can finish. For the owner account that is not a
 * failure: it is installed, and the link on the phone still works. Any other stop keeps its own exit code.
 */
export function outcome(code, last, sentLink) {
  if (code === 2 && last?.type === "action_required" && last.action === "claim_owner" && sentLink) {
    return { exit: 0, note: "EveryApp is installed. One step is left: open the link on your phone and create the owner account. It works for 24 hours from when it was sent. No need to run this again." };
  }
  return { exit: code ?? 1, note: null };
}

async function main() {
  const args = process.argv.slice(2);
  const domain = args[args.indexOf("--domain") + 1];
  if (!args.includes("--domain") || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain ?? "")) {
    console.error("::error::Pass --domain apps.<your domain>");
    process.exit(1);
  }
  if (!channel(process.env)) {
    console.error("::error::Add TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID (or NTFY_TOPIC) as repo secrets first. The owner link goes there, never into this log.");
    process.exit(1);
  }
  const missing = await missingPermissions(process.env, domain);
  if (missing.length) {
    const text = `The Cloudflare token (CLOUDFLARE_API_TOKEN) is missing: ${missing.join("; ")}. Nothing was changed. Add ${missing.length === 1 ? "it" : "them"} at https://dash.cloudflare.com/profile/api-tokens (the token's ⋯ menu, Edit), then run this again. The token's value stays the same.`;
    console.error(`::error::${text}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## EveryApp setup\n🔴 ${text}\n`);
    process.exit(1);
  }
  const cmd = ["setup", "--domain", domain, "--json", ...(args.includes("--access") ? [] : ["--no-access"])];
  const env = { ...process.env };
  delete env.CI; // EveryApp hides the owner link under CI; this script keeps it out of the log instead.
  const child = spawn("everyapp", cmd, { env, stdio: ["ignore", "pipe", "inherit"] });
  let last = null;
  const sent = new Set();
  for await (const raw of createInterface({ input: child.stdout })) {
    let ev;
    try { ev = JSON.parse(raw); } catch { console.log(String(raw).replace(SECRET, "[hidden]")); continue; }
    for (const s of secretsIn(ev)) console.log(`::add-mask::${s}`);
    const link = ownerLink(ev);
    if (link && !sent.has(link)) {
      sent.add(link);
      const via = await sendPrivately(process.env, `EveryApp: create the owner account (works once, about 24 h):\n${link}`);
      console.log(`🔑 Owner link sent by ${via}. Open it on your phone and create the owner account. This run waits up to 15 minutes.`);
    }
    console.log(line(ev));
    last = ev;
  }
  const code = await new Promise((r) => child.on("close", r));
  const end = outcome(code, last, sent.size > 0);
  if (end.note) console.log(`::warning::${end.note}`);
  const d = redact(last?.data ?? {});
  const summary = [
    "## EveryApp setup",
    `- Result: ${last?.type === "done" ? "🟢 done" : last?.type === "error" ? `🔴 ${last.code}` : last?.type === "action_required" ? `🟡 waiting: ${last.action}` : "⚪ no result"}`,
    end.note ? `- ${end.note}` : "",
    d.gatewayUrl ? `- Gateway: ${d.gatewayUrl}` : "",
    d.adminUrl ? `- Admin: ${d.adminUrl}` : "",
    d.owner?.email || d.owner ? `- Owner: set` : "",
    d.fix ? `- Fix: ${d.fix}` : "",
    d.rerunNote ? `- Then: ${d.rerunNote}` : "",
  ].filter(Boolean).join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  console.log(summary);
  process.exit(end.exit);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
