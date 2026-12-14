// 639I · Craft Anything "Study" step for a card's link (github.com/storytold/craft-anything, MIT OR Apache-2.0).
//
// Starts `craft-anything-cli mcp` in clean-room mode (nothing inside the target is read: only what any visitor
// sees) and drives it over MCP stdio in ONE process, so the private browser stays open between steps:
//   web_site_open → web_site_capture (screenshots, design tokens, layout, links, form outlines; never values)
//   → core_report_write (readable report with evidence ids).
// Output: <out>/capture/… and <out>/study.md, plus a short summary on stdout and in the job summary.
// The spec writer and builders cite this evidence; it never decides anything by itself.
//
// Usage: node scripts/craft-study.mjs (--url https://site | --url-from-issue) --out /abs/dir [--cli /path/craft-anything-cli]
// --url-from-issue reads the issue body from ISSUE_BODY and studies its **Source:** link (none → exit 0).

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";

export const STUDY_VERSION = "craft-study-v1";
/** The tools this step may call, in order. Anything else is refused (no rebuild, no code runs on the target). */
export const STUDY_TOOLS = ["web_site_open", "web_site_capture", "core_report_write"];

/** Only public http(s) pages; no credentials, no local or private addresses. */
export function studyUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? "").trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) return null;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === "[::1]" || /^\[(fc|fd|fe80)/i.test(h)) return null;
  return u.toString();
}

/** The "Design at a glance" part of the capture notes (fonts, sizes, colours, spacing), for the issue comment. */
export function designSection(notes) {
  const m = String(notes ?? "").match(/\n(## Design at a glance\n[\s\S]*?)(?=\n## |$)/);
  return m ? `\n${m[1].replace(/^## /, "### ").trim()}\n` : "";
}

/** The card's link in a Harbor build issue: the "**Source:** [title](url)" line the spec writer adds. */
export function sourceUrl(body) {
  const m = String(body ?? "").match(/\*\*Source:\*\*\s*\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/);
  return m ? studyUrl(m[1]) : null;
}

/** A minimal MCP stdio client: newline-delimited JSON-RPC. */
export function mcpClient(child) {
  let id = 0;
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (l) => {
    let m;
    try { m = JSON.parse(l); } catch { return; }
    if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  });
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + "\n");
  const rpc = (method, params, timeoutMs = 180_000) => new Promise((resolve, reject) => {
    const n = ++id;
    const t = setTimeout(() => { waiting.delete(n); reject(new Error(`${method}: no answer in ${timeoutMs / 1000}s`)); }, timeoutMs);
    waiting.set(n, (m) => { clearTimeout(t); m.error ? reject(new Error(`${method}: ${m.error.message ?? "error"}`)) : resolve(m.result); });
    send({ jsonrpc: "2.0", id: n, method, params });
  });
  return {
    async init() {
      await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "harbor-craft-study", version: "1" } }, 60_000);
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
    },
    async call(name, args) {
      if (!STUDY_TOOLS.includes(name)) throw new Error(`refused: ${name} is not a study tool`);
      const r = await rpc("tools/call", { name, arguments: args });
      const text = (r?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      if (r?.isError) throw new Error(`${name}: ${text.slice(0, 300)}`);
      try { return JSON.parse(text); } catch { return { text }; }
    },
  };
}

/** The headline facts for the summary, from the open + capture evidence. */
export function summarize(url, open, capture) {
  const f = open?.result?.facts ?? {};
  const c = capture?.result ?? {};
  return [
    `## Craft Anything study (${STUDY_VERSION}, clean room)`,
    `- Page: ${url}`,
    `- Title: ${f.title || open?.result?.title || "?"}`,
    `- Links: ${f.links ?? "?"} · Forms: ${f.forms ?? "?"} · Images: ${f.images ?? "?"}`,
    c.directory || c.output_directory ? `- Capture: screenshots, design tokens and layout saved` : "",
    `- Evidence: ${[open?.id, capture?.id].filter(Boolean).map((i) => String(i).slice(0, 15)).join(", ") || "none"}`,
  ].filter(Boolean).join("\n");
}

async function main() {
  const a = process.argv.slice(2);
  const get = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : undefined);
  const url = a.includes("--url-from-issue") ? sourceUrl(process.env.ISSUE_BODY) : studyUrl(get("--url"));
  if (!url && a.includes("--url-from-issue")) { console.log("No public Source link in this issue; nothing to study."); process.exit(0); }
  const out = get("--out");
  const cli = get("--cli") ?? "craft-anything-cli";
  if (!url) { console.error("::error::--url must be a public http(s) page"); process.exit(1); }
  if (!out || !isAbsolute(out)) { console.error("::error::--out must be an absolute folder"); process.exit(1); }
  mkdirSync(out, { recursive: true });
  const child = spawn(cli, ["--project", join(dirname(out), "craft-project.cany"), "--clean-room", "--allow-run", "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
  const mcp = mcpClient(child);
  try {
    await mcp.init();
    const open = await mcp.call("web_site_open", { url, headless: true });
    const capDir = join(out, "capture");
    const capture = existsSync(capDir) ? null : await mcp.call("web_site_capture", { output_directory: capDir });
    const report = await mcp.call("core_report_write", { format: "markdown", include_evidence: true });
    const summary = summarize(url, open, capture);
    const captureNotes = existsSync(join(capDir, "README.md")) ? readFileSync(join(capDir, "README.md"), "utf8") : "";
    writeFileSync(join(out, "study.md"), `${summary}\n\n${captureNotes}\n\n${report?.result?.report ?? report?.result?.text ?? report?.text ?? ""}\n`);
    writeFileSync(join(out, "evidence.json"), JSON.stringify({ version: STUDY_VERSION, url, open, capture }, null, 2));
    console.log(summary);
    writeFileSync(join(out, "summary.md"), `${summary}\n${designSection(captureNotes)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  } finally {
    child.stdin.end();
    child.kill();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(() => process.exit(0), (err) => { console.error(`::error::${String(err.message ?? err)}`); process.exit(1); });
}
