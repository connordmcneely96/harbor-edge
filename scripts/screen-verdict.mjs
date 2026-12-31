#!/usr/bin/env node
// Browser check with four answers: passed, failed, blocked, not tested (runway 131, part 1, issue #349).
// Uses SCREENS and plan from ./look.mjs. Never opens a live address.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCREENS, plan } from "./look.mjs";

export const STATUS_PASSED = "passed";
export const STATUS_FAILED = "failed";
export const STATUS_BLOCKED = "blocked";
export const STATUS_NOT_TESTED = "not tested";
export const TOTAL_PASSED = "passed";
export const TOTAL_FAILED = "failed";
export const TOTAL_NOT_FINISHED = "not finished";

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g;
const plain = (s) => String(s ?? "").replace(CONTROL_RE, " ").replace(/\|/g, " ").replace(/\s+/g, " ").trim();

/**
 * Total verdict rule:
 * - "passed" only when there is at least one check and EVERY check passed.
 * - One blocked or not tested check means "not finished".
 * - Otherwise if any check failed, "failed".
 */
export function totalVerdict(checks) {
  if (!Array.isArray(checks) || checks.length === 0) return TOTAL_NOT_FINISHED;
  if (checks.some((c) => c.status === STATUS_BLOCKED || c.status === STATUS_NOT_TESTED)) return TOTAL_NOT_FINISHED;
  if (checks.some((c) => c.status === STATUS_FAILED)) return TOTAL_FAILED;
  return checks.every((c) => c.status === STATUS_PASSED) ? TOTAL_PASSED : TOTAL_NOT_FINISHED;
}

/**
 * Determine which screens and checks apply to the changed files.
 * If an app file belongs to no known screen, ALL screens are listed as not tested.
 */
export function checksForChanged(changedFiles) {
  const changed = Array.isArray(changedFiles) ? changedFiles.filter((f) => typeof f === "string" && f.trim()) : [];
  const { screens, missed } = plan(changed);
  if (screens.length === 0 && missed.length === 0) return { screens: [], missed: [], unmapped: false, docsOnly: true, checks: [] };
  if (missed.length > 0) {
    const checks = SCREENS.map((s) => ({
      screen: s.id, go: s.go, tap: s.tap ?? null, see: s.see, status: STATUS_NOT_TESTED,
      steps: [`unmapped app file(s): ${missed.join(", ")}`],
      why: `Unmapped app file(s) changed: ${missed.join(", ")}`, picture: null,
    }));
    return { screens: SCREENS.map((s) => s.id), missed, unmapped: true, docsOnly: false, checks };
  }
  const selected = SCREENS.filter((s) => screens.includes(s.id));
  const checks = selected.map((s) => ({
    screen: s.id, go: s.go, tap: s.tap ?? null, see: s.see, status: STATUS_NOT_TESTED,
    steps: [`open ${s.go}`, ...(s.tap ? [`tap ${s.tap}`] : []), `expect ${s.see} visible`],
    why: "", picture: null,
  }));
  return { screens: selected.map((s) => s.id), missed: [], unmapped: false, docsOnly: false, checks };
}

function defaultChangedFiles(repo, base) {
  return execFileSync("git", ["diff", "--name-only", "-z", `${base}...HEAD`], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    .split("\0").filter(Boolean);
}

/** Default local browser runner matching scripts/look.mjs (local only, never live). */
async function runWithLocalBrowser(checks, outDir, repo) {
  const dist = mkdtempSync(join(tmpdir(), "screen-verdict-"));
  writeFileSync(join(dist, "web.html"), '<!doctype html><html><head><title>Rowboat Spaces</title><script src="/theme.js"></script></head><body><h1>Rowboat</h1></body></html>');
  const built = spawnSync(process.execPath, [join(repo, "web-theme/apply.mjs"), dist], {
    cwd: repo, env: { ...process.env, APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "acme" }, encoding: "utf8",
  });
  if (built.status !== 0) {
    const why = plain(built.stderr?.trim().split("\n").pop() || "app build failed");
    return checks.map((c) => ({ ...c, status: STATUS_BLOCKED, why: `app did not build: ${why}` }));
  }
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  const server = createServer((req, res) => {
    let f = normalize(decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname));
    if (f.endsWith("/")) f += "index.html";
    const p = join(dist, f);
    if (!p.startsWith(dist) || !existsSync(p)) { res.statusCode = 404; return res.end(); }
    res.setHeader("content-type", TYPES[extname(p)] ?? "application/octet-stream");
    res.end(readFileSync(p));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://localhost:${server.address().port}`;
  let browser;
  try {
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }), args: ["--no-proxy-server"] });
  } catch (err) {
    server.close();
    const why = plain(String(err?.message ?? err).split("\n")[0]);
    return checks.map((c) => ({ ...c, status: STATUS_BLOCKED, why: `browser did not start: ${why}` }));
  }
  const results = [];
  const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST" };
  let answer;
  try {
    await import(join(repo, "test/hooks.mjs")); // the made-up data is written in the app's own TypeScript
    ({ answer } = await import(join(repo, "test/look/world.mjs")));
  } catch (err) { // an empty Harbor would fail or pass for the wrong reason
    await browser.close();
    server.close();
    return checks.map((c) => ({ ...c, status: STATUS_BLOCKED, why: `the made-up data did not load: ${plain(String(err?.message ?? err).split("\n")[0])}` }));
  }
  for (const c of checks) {
    if (!browser.isConnected()) { results.push({ ...c, status: STATUS_BLOCKED, why: "the browser stopped" }); continue; }
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: "block" });
    const errors = [];
    await ctx.route((u) => u.origin !== origin, (r) => {
      const req = r.request();
      const u = new URL(req.url());
      if (u.hostname !== "acme.spaces.example.com") { errors.push(`blocked live address: ${u.hostname}`); return r.abort(); }
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
      const body = req.method() === "GET" ? answer(u.pathname) : { ok: true };
      if (!body) errors.push(`it asks for ${u.pathname}, which test/look/world.mjs doesn't know`);
      return r.fulfill({ status: body ? 200 : 404, headers: cors, json: body ?? {} });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`page error: ${e.message}`));
    let status = STATUS_PASSED;
    let picture = null;
    try {
      await page.goto(`${origin}/harbor/${c.go}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      if (c.tap) await page.locator(`${c.tap}:visible`).first().click({ timeout: 6000 });
      await page.locator(c.see.split(",").map((x) => `${x.trim()}:visible`).join(", ")).first().waitFor({ timeout: 8000 });
      if (errors.length > 0) status = STATUS_FAILED;
    } catch (err) {
      status = STATUS_FAILED;
      errors.push(plain(String(err?.message ?? err).split("\n")[0]));
    }
    // The browser going away says nothing about the screen.
    if (status === STATUS_FAILED && !browser.isConnected()) { results.push({ ...c, status: STATUS_BLOCKED, why: "the browser stopped" }); continue; }
    if (status === STATUS_FAILED) {
      mkdirSync(outDir, { recursive: true });
      const picName = `${c.screen.toLowerCase().replace(/\W+/g, "-")}-fail.png`;
      picture = picName;
      await page.screenshot({ path: join(outDir, picName) }).catch(() => { picture = null; });
    }
    results.push({ ...c, status, why: errors.join("; "), picture });
    await ctx.close().catch(() => {});
  }
  await browser.close().catch(() => {});
  server.close();
  return results;
}

/** Run the screen verdict for changedFiles. Accepts an injected runner for testing without a browser. */
export async function runScreenVerdict({ changedFiles, outDir = "screen-verdict", repo = process.cwd(), runner = null }) {
  const planInfo = checksForChanged(changedFiles);
  if (planInfo.docsOnly) return { total: TOTAL_NOT_FINISHED, docsOnly: true, unmapped: false, screens: [], missed: [], checks: [] };
  if (planInfo.unmapped) {
    return { total: totalVerdict(planInfo.checks), docsOnly: false, unmapped: true, screens: planInfo.screens, missed: planInfo.missed, checks: planInfo.checks };
  }
  const executed = runner ? await runner(planInfo.checks, outDir, repo) : await runWithLocalBrowser(planInfo.checks, outDir, repo);
  return { total: totalVerdict(executed), docsOnly: false, unmapped: false, screens: planInfo.screens, missed: [], checks: executed };
}

export function formatVerdictReport(res) {
  const lines = [`# Screen verdict: ${res.docsOnly ? "no screen touched" : res.total}`, ""];
  if (res.docsOnly) {
    lines.push("No screens touched (docs or non-app changes only).");
    return lines.join("\n") + "\n";
  }
  if (res.unmapped) {
    lines.push(`Unmapped app file(s): ${res.missed.map(plain).join(", ")}. Every screen is listed as not tested.`);
    lines.push("");
  }
  lines.push("| Screen | Answer | Steps | Why | Picture |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const c of res.checks) {
    lines.push(`| ${plain(c.screen)} | ${plain(c.status)} | ${plain(c.steps.join(" -> "))} | ${plain(c.why || "-")} | ${plain(c.picture || "-")} |`);
  }
  return lines.join("\n") + "\n";
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function parseArgs(argv) {
  const args = { base: null, out: null, repo: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") args.base = argv[++i] ?? null;
    else if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--repo") args.repo = argv[++i] ?? process.cwd();
  }
  return args;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.base || !args.out) {
    process.stderr.write("Usage: node scripts/screen-verdict.mjs --base <commit> --out <file> [--repo <dir>]\n");
    process.exit(1);
  }
  const repo = resolve(args.repo);
  const changedFiles = defaultChangedFiles(repo, args.base);
  const outPath = resolve(args.out);
  const res = await runScreenVerdict({ changedFiles, outDir: dirname(outPath), repo });
  writeAtomic(outPath, formatVerdictReport(res));
  // 0 only for "every check passed" or "no screen touched". Not finished is not a pass.
  process.exitCode = res.docsOnly || res.total === TOTAL_PASSED ? 0 : res.total === TOTAL_FAILED ? 1 : 3;
}
