#!/usr/bin/env node
// Night check (runway 81, part 1, issue #333).
// Opens every screen of a local Harbor on a phone-size browser with test data, checks five things,
// requires two clean-start reproductions, and writes one Markdown report with at most one full fault.
// Exit codes: 0 = nothing found, 1 = fault with repro, 2 = could not run.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCREENS } from "./look.mjs";

export const EXIT_OK = 0;
export const EXIT_FAULT = 1;
export const EXIT_CANT_RUN = 2;
export const MAX_DURATION_MS = 15 * 60 * 1000;
export const CHECK_ORDER = ["not-blank", "button-works", "back-works", "signed-out-privacy", "no-side-scroll"];

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g;
const plain = (s) => String(s ?? "").replace(CONTROL_RE, " ").replace(/\|/g, " ").replace(/\s+/g, " ").trim();
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Strictly allow only loopback addresses on this computer. */
export function isLocalUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return LOCAL_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Evaluate screens using an injected checkRunner(screen, attempt) that returns an array of
 * { check, ok, steps?, expected?, actual?, picture? } for that clean start.
 * A fault counts ONLY if it fails twice from two clean starts.
 */
export async function runNightCheck({ screens = SCREENS, checkRunner, clock = Date.now, deadlineMs = MAX_DURATION_MS, targetUrl = "http://127.0.0.1" }) {
  if (!isLocalUrl(targetUrl)) {
    return { exitCode: EXIT_CANT_RUN, reason: `refused outside address: ${plain(targetUrl)}`, fault: null, otherFaults: [], unreached: screens.map((s) => s.id), checked: [] };
  }
  const start = clock();
  const checked = [];
  const unreached = [];
  const confirmedFaults = [];
  const cantRun = (reason, from) => ({ exitCode: EXIT_CANT_RUN, reason, fault: null, otherFaults: [], unreached: screens.slice(from).map((s) => s.id), checked });

  for (let i = 0; i < screens.length; i++) {
    const screen = screens[i];
    if (clock() - start >= deadlineMs) {
      for (let j = i; j < screens.length; j++) unreached.push(screens[j].id);
      break;
    }
    let firstRun;
    try {
      firstRun = await checkRunner(screen, 1);
    } catch (err) {
      return cantRun(`check could not run: ${plain(err?.message ?? err)}`, i);
    }
    checked.push(screen.id);
    const firstByCheck = new Map((firstRun || []).map((r) => [r.check, r]));
    for (const checkName of CHECK_ORDER) {
      const r1 = firstByCheck.get(checkName);
      if (!r1 || r1.ok) continue;
      // Reproduce from a second clean start before counting the fault.
      let secondRun;
      try {
        secondRun = await checkRunner(screen, 2);
      } catch (err) {
        return cantRun(`reproduction could not run: ${plain(err?.message ?? err)}`, i + 1);
      }
      const r2 = (secondRun || []).find((r) => r.check === checkName);
      if (r2 && !r2.ok) {
        confirmedFaults.push({
          screen: screen.id,
          check: checkName,
          steps: r2.steps ?? r1.steps ?? [`Open ${screen.go}`, `Check ${checkName}`],
          expected: r2.expected ?? r1.expected ?? `${checkName} passes`,
          actual: r2.actual ?? r1.actual ?? `${checkName} failed twice`,
          picture: r2.picture ?? r1.picture ?? null,
        });
      }
    }
  }
  return {
    exitCode: confirmedFaults.length > 0 ? EXIT_FAULT : EXIT_OK,
    reason: "",
    fault: confirmedFaults[0] ?? null,
    otherFaults: confirmedFaults.slice(1).map((f) => `${f.screen}: ${f.check}`),
    unreached,
    checked,
  };
}

/** Build a real local-browser runner matching scripts/look.mjs. */
async function makeBrowserRunner(repo, outDir) {
  const dist = mkdtempSync(join(tmpdir(), "night-check-"));
  writeFileSync(join(dist, "web.html"), '<!doctype html><html><head><title>Rowboat Spaces</title><script src="/theme.js"></script></head><body><h1>Rowboat</h1></body></html>');
  const built = spawnSync(process.execPath, [join(repo, "web-theme/apply.mjs"), dist], {
    cwd: repo,
    env: { ...process.env, APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "acme" },
    encoding: "utf8",
  });
  if (built.status !== 0) throw new Error(`app build failed: ${plain(built.stderr?.trim().split("\n").pop() || "unknown error")}`);
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  const server = createServer((req, res) => {
    let f = normalize(decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname));
    if (f.endsWith("/")) f += "index.html";
    const p = join(dist, f);
    if (!p.startsWith(dist) || !existsSync(p)) {
      res.statusCode = 404;
      return res.end();
    }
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
    throw new Error(`browser did not start: ${plain(String(err?.message ?? err).split("\n")[0])}`);
  }
  let answer = () => ({ ok: true });
  try {
    ({ answer } = await import(join(repo, "test/look/world.mjs")));
  } catch {
    // Without world.mjs, unknown API paths get a plain ok answer.
  }
  const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST" };

  const runner = async (screen, attempt) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: "block" });
    await ctx.route((u) => u.origin !== origin, (r) => {
      const req = r.request();
      const u = new URL(req.url());
      if (u.hostname !== "acme.spaces.example.com") return r.abort();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
      const body = req.method() === "GET" ? answer(u.pathname) : { ok: true };
      return r.fulfill({ status: body ? 200 : 404, headers: cors, json: body ?? {} });
    });
    const page = await ctx.newPage();
    const picName = `${screen.id.toLowerCase().replace(/\W+/g, "-")}-try${attempt}.png`;
    const results = [];
    try {
      await page.goto(`${origin}/harbor/${screen.go}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      let tapOk = true;
      if (screen.tap) tapOk = await page.locator(`${screen.tap}:visible`).first().click({ timeout: 6000 }).then(() => true, () => false);
      await page.waitForTimeout(400);
      const state = await page.evaluate(() => {
        const text = document.body.innerText || "";
        return {
          textLen: text.trim().length,
          sideScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          privateLeak: /\b(?:api[_-]?key|secret[_-]?token|private\s+space\s+export)\b/i.test(text),
        };
      });
      let backOk = true;
      try {
        await page.goBack({ timeout: 3000 });
      } catch {
        backOk = false;
      }
      const items = [
        { check: "not-blank", ok: state.textLen > 0, actual: state.textLen > 0 ? "content rendered" : "screen was blank" },
        { check: "button-works", ok: tapOk, actual: tapOk ? "tap target responded" : "tap target missing or not tappable" },
        { check: "back-works", ok: backOk, actual: backOk ? "back returned" : "back failed" },
        { check: "signed-out-privacy", ok: !state.privateLeak, actual: state.privateLeak ? "private marker visible" : "no private text" },
        { check: "no-side-scroll", ok: !state.sideScroll, actual: state.sideScroll ? "page scrolled sideways" : "fits viewport" },
      ];
      for (const it of items) {
        let picture = null;
        if (!it.ok) {
          mkdirSync(outDir, { recursive: true });
          await page.screenshot({ path: join(outDir, picName) }).catch(() => {});
          picture = picName;
        }
        results.push({
          check: it.check,
          ok: it.ok,
          steps: [`Open ${screen.go}`, ...(screen.tap ? [`Tap ${screen.tap}`] : []), `Check ${it.check}`],
          expected: `${it.check} passes`,
          actual: it.actual,
          picture,
        });
      }
    } finally {
      await ctx.close();
    }
    return results;
  };
  return { origin, runner, close: async () => { await browser.close(); server.close(); } };
}

export function formatNightReport(res) {
  if (res.exitCode === EXIT_CANT_RUN) {
    return ["# Night check: could not run", "", `Reason: ${plain(res.reason)}`, ...(res.unreached.length ? ["", `Screens not reached: ${res.unreached.map(plain).join(", ")}`] : []), ""].join("\n");
  }
  const lines = [res.exitCode === EXIT_FAULT ? "# Night check: 1 fault reproduced" : "# Night check: nothing found", ""];
  if (res.fault) {
    lines.push(`- Screen: ${plain(res.fault.screen)}`);
    lines.push(`- Check: ${plain(res.fault.check)}`);
    lines.push(`- Expected: ${plain(res.fault.expected)}`);
    lines.push(`- Happened: ${plain(res.fault.actual)}`);
    lines.push(`- Picture: ${plain(res.fault.picture || "none")}`);
    lines.push("- Steps:");
    for (let i = 0; i < res.fault.steps.length; i++) lines.push(`  ${i + 1}. ${plain(res.fault.steps[i])}`);
  } else {
    lines.push("No reproducible fault found across reached screens.");
  }
  if (res.otherFaults.length > 0) lines.push("", `Other reproducible faults (${res.otherFaults.length}, by name only): ${res.otherFaults.map(plain).join(", ")}`);
  if (res.unreached.length > 0) lines.push("", `Screens not reached: ${res.unreached.map(plain).join(", ")}`);
  return lines.join("\n") + "\n";
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function parseArgs(argv) {
  const args = { out: null, url: null, repo: process.cwd(), timeoutMs: MAX_DURATION_MS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--url") args.url = argv[++i] ?? null;
    else if (a === "--repo") args.repo = argv[++i] ?? process.cwd();
    else if (a === "--timeout-ms") args.timeoutMs = Math.min(Number(argv[++i]) || MAX_DURATION_MS, MAX_DURATION_MS);
  }
  return args;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) {
    process.stderr.write("Usage: node scripts/night-check.mjs --out <file> [--url <localUrl>] [--repo <dir>]\n");
    process.exit(EXIT_CANT_RUN);
  }
  const outPath = resolve(args.out);
  const cant = (reason) => ({ exitCode: EXIT_CANT_RUN, reason, fault: null, otherFaults: [], unreached: SCREENS.map((s) => s.id), checked: [] });
  if (args.url && !isLocalUrl(args.url)) {
    writeAtomic(outPath, formatNightReport(cant(`refused outside address: ${plain(args.url)}`)));
    process.exit(EXIT_CANT_RUN);
  }
  let session = null;
  try {
    session = await makeBrowserRunner(resolve(args.repo), dirname(outPath));
    const res = await runNightCheck({ screens: SCREENS, checkRunner: session.runner, deadlineMs: args.timeoutMs, targetUrl: args.url || session.origin });
    writeAtomic(outPath, formatNightReport(res));
    process.exitCode = res.exitCode;
  } catch (err) {
    writeAtomic(outPath, formatNightReport(cant(plain(err?.message ?? err))));
    process.exitCode = EXIT_CANT_RUN;
  } finally {
    if (session) await session.close().catch(() => {});
  }
}
