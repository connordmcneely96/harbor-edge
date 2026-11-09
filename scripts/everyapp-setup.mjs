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

/** One printable log line for an event. */
export function line(ev) {
  const e = redact(ev);
  const head = e.type === "step" ? `${e.status === "ok" ? "🟢" : e.status === "fail" ? "🔴" : "⚪"} ${e.step} ${e.status}`
    : e.type === "error" ? `🔴 ${e.code}` : e.type === "warning" ? `🟡 ${e.code}` : e.type === "action_required" ? `🟡 ${e.action}` : e.type === "done" ? "🟢 done" : `· ${e.step ?? e.type}`;
  return `${head}${e.message ? `: ${String(e.message).split("\n")[0]}` : ""}`;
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
  const d = redact(last?.data ?? {});
  const summary = [
    "## EveryApp setup",
    `- Result: ${last?.type === "done" ? "🟢 done" : last?.type === "error" ? `🔴 ${last.code}` : last?.type === "action_required" ? `🟡 waiting: ${last.action}` : "⚪ no result"}`,
    d.gatewayUrl ? `- Gateway: ${d.gatewayUrl}` : "",
    d.adminUrl ? `- Admin: ${d.adminUrl}` : "",
    d.owner?.email || d.owner ? `- Owner: set` : "",
    d.fix ? `- Fix: ${d.fix}` : "",
    d.rerunNote ? `- Then: ${d.rerunNote}` : "",
  ].filter(Boolean).join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  console.log(summary);
  process.exit(code ?? 1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
