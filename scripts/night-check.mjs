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
import { SCREENS, prepare, tapAll } from "./look.mjs";

export const EXIT_OK = 0;
export const EXIT_FAULT = 1;
export const EXIT_CANT_RUN = 2;
export const MAX_DURATION_MS = 15 * 60 * 1000;
/** How long a sheet may take to close after Back before it counts as stuck. */
export const BACK_MS = 4_000;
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
    let secondRun; // one second clean start for the screen, whatever failed the first time
    const firstByCheck = new Map((firstRun || []).map((r) => [r.check, r]));
    for (const checkName of CHECK_ORDER) {
      const r1 = firstByCheck.get(checkName);
      if (!r1 || r1.ok) continue;
      // Reproduce from a second clean start before counting the fault.
      try {
        secondRun ??= await checkRunner(screen, 2);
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
  let answer;
  try {
    await import(join(repo, "test/hooks.mjs")); // the data is written in the app's own TypeScript
    ({ answer } = await import(join(repo, "test/look/world.mjs")));
  } catch (err) { // without the made-up data every screen is empty, and that is not the app's fault
    await browser.close();
    server.close();
    throw new Error(`the made-up data did not load: ${plain(err?.message ?? err)}`);
  }
  const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST" };

  const seen = (screen) => screen.see.split(",").map((x) => `${x.trim()}:visible`).join(", ");
  /** A clean start: a new browser profile with made-up data. `state.signedOut` makes every address refuse from then on. */
  const start = async (screen) => {
    const state = { signedOut: false, words: new Set(), calls: 0 };
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: "block" });
    const collect = (v) => {
      if (typeof v === "string") { for (const line of v.split("\n")) if (line.trim().length >= 12) state.words.add(line.trim()); }
      else if (v && typeof v === "object") Object.values(v).forEach(collect);
    };
    await ctx.route((u) => u.origin !== origin, (r) => {
      const req = r.request();
      const u = new URL(req.url());
      state.calls++;
      if (state.signedOut) return r.fulfill({ status: 401, headers: cors, json: { error: "signed out" } });
      if (u.hostname !== "acme.spaces.example.com") return r.abort();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
      const body = req.method() === "GET" ? answer(u.pathname) : { ok: true };
      collect(body);
      return r.fulfill({ status: body ? 200 : 404, headers: cors, json: body ?? {} });
    });
    const page = await ctx.newPage();
    await prepare(page, screen);
    return { ctx, page, state };
  };
  const settle = async (page, ms = 400) => { await page.waitForLoadState("networkidle").catch(() => {}); await page.waitForTimeout(ms); };
  const bodyText = (page) => page.evaluate(() => {
    const top = document.querySelector("dialog[open]") ?? document.body;
    return [...top.children].filter((e) => e.tagName !== "NAV" && !e.querySelector(":scope > nav")).map((e) => e.innerText || "").join("\n").trim();
  });
  /** What the page looks like, without the numbers that tick by themselves. */
  const look = (page) => page.evaluate(() => `${location.hash}|${Math.round(scrollY)}|${document.activeElement?.matches("input,textarea,select") ? "typing" : ""}|${document.body.innerHTML.replace(/\d+/g, "")}`);

  const runner = async (screen, attempt) => {
    if (!browser.isConnected()) throw new Error("the browser stopped");
    const from = screen.go === "#/bridge" ? "#/builds" : "#/bridge"; // somewhere to go Back to
    const opened = [`Open ${from}`, `Go to ${screen.go}`, ...(screen.tap ? [`Tap ${[].concat(screen.tap).join(", then ")}`] : [])];
    const results = [];
    const say = async (page, check, ok, expected, actual, steps = opened) => {
      let picture = null;
      if (!ok) {
        mkdirSync(outDir, { recursive: true });
        const name = `${screen.id.toLowerCase().replace(/\W+/g, "-")}-${check}-try${attempt}.png`;
        picture = await page.screenshot({ path: join(outDir, name) }).then(() => name, () => null);
      }
      results.push({ check, ok, steps, expected, actual, picture });
    };
    const reach = async (page) => {
      await page.goto(`${origin}/harbor/${from}`);
      await settle(page);
      await page.evaluate((h) => { location.hash = h; }, screen.go);
      await settle(page);
    };

    // 1. Blank, sideways, the screen's own button, and Back, in one visit.
    {
      const { ctx, page, state } = await start(screen);
      try {
        await reach(page);
        const before = (await bodyText(page)).length;
        const shown = screen.tap ? before >= 20 : before >= 20 && (await page.locator(seen(screen)).first().waitFor({ timeout: 8000 }).then(() => true, () => false));
        await say(page, "not-blank", shown, screen.tap ? "the screen has content" : `${screen.see} is on the screen`, before < 20 ? "the screen was blank" : shown ? "content rendered" : `${screen.see} never showed`, opened.slice(0, 2));
        let works = true;
        if (screen.tap && shown) {
          works = await tapAll(page, screen)
            .then(() => page.locator(seen(screen)).first().waitFor({ timeout: 8000 })).then(() => true, () => false);
          if (!works) await say(page, "button-works", false, `${screen.see} opens`, `the tap on ${screen.tap} opened nothing`);
        }
        await page.waitForTimeout(400);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        await say(page, "no-side-scroll", wide <= 1, "the page fits the phone", wide > 1 ? `the page is ${wide} px too wide` : "fits");
        if (shown && works) {
          await page.goBack({ timeout: 5000 }).catch(() => {});
          await settle(page);
          const back = screen.tap
            ? await page.locator(seen(screen)).first().waitFor({ state: "hidden", timeout: BACK_MS }).then(() => true, () => false) // a slow machine is not a fault: give the sheet time to slide away
            : (await page.evaluate(() => location.hash)) === from;
          await say(page, "back-works", back, screen.tap ? "Back closes it" : `Back returns to ${from}`, back ? "Back worked" : `still on ${plain(await page.evaluate(() => location.hash))}`, [...opened, "Press Back"]);
        }
      } finally { await ctx.close().catch(() => {}); }
      // 2. Signed out: what this screen showed a member must be gone after the sign-in ends.
      const out = await start(screen);
      try {
        await reach(out.page);
        const member = await bodyText(out.page);
        const own = [...out.state.words].filter((w) => member.includes(w));
        out.state.signedOut = true;
        await out.page.reload();
        await settle(out.page, 800);
        const after = await out.page.evaluate(() => document.body.innerText || "");
        const leak = own.find((w) => after.includes(w));
        await say(out.page, "signed-out-privacy", !leak, "nothing from the team shows when signed out", leak ? `still showing: "${plain(leak).slice(0, 80)}"` : "nothing private", [...opened.slice(0, 2), "End the sign-in", "Reload"]);
      } finally { await out.ctx.close().catch(() => {}); }
      void state;
    }

    // 3. Every other button on the screen, one clean page each: something must happen.
    if (!results.some((r) => !r.ok && (r.check === "not-blank" || r.check === "button-works"))) {
      const { ctx, page, state } = await start(screen);
      let dead = null;
      try {
        let popups = 0;
        page.on("dialog", (d) => { popups++; d.dismiss().catch(() => {}); });
        page.on("popup", (p) => { popups++; p.close().catch(() => {}); });
        page.on("filechooser", () => { popups++; });
        const show = async () => {
          await page.goto("about:blank");
          await reach(page);
          if (screen.tap) await tapAll(page, screen);
          await page.waitForTimeout(400);
        };
        await show();
        // Not one already chosen (a second tap rightly does nothing), nor one that is switched off.
        const list = await page.evaluate(() => {
          const top = document.querySelector("dialog[open]") ?? document.body, names = new Set(), out = [];
          [...top.querySelectorAll("button")].forEach((b, at) => {
            const name = (b.getAttribute("aria-label") || b.innerText || b.id || "").trim().slice(0, 40);
            if (!b.offsetParent || b.disabled || b.matches('[aria-disabled=true],[aria-current],[aria-selected=true],[aria-pressed=true],[aria-checked=true]') || names.has(name)) return;
            names.add(name); out.push({ at, name });
          });
          return out.slice(0, 12);
        });
        for (const b of list) {
          await show();
          const button = page.locator((await page.locator("dialog[open]").count()) ? "dialog[open] button" : "body button").nth(b.at);
          const first = await look(page), calls = state.calls, seenPopups = popups;
          if (!(await button.click({ timeout: 4000 }).then(() => true, () => false))) { dead = { ...b, why: "can't be tapped" }; }
          else {
            await page.waitForTimeout(600);
            if ((await look(page)) === first && state.calls === calls && popups === seenPopups) dead = { ...b, why: "nothing happened" };
          }
          if (dead) break;
        }
        await say(page, "button-works", !dead, "something happens on each tap", dead ? `"${plain(dead.name)}": ${dead.why}` : `${list.length} buttons answered`, dead ? [...opened, `Tap "${plain(dead.name)}"`] : opened);
      } finally { await ctx.close().catch(() => {}); }
    }
    return results;
  };
  return { origin, runner, close: async () => { await browser.close(); server.close(); } };
}

export function formatNightReport(res) {
  if (res.exitCode === EXIT_CANT_RUN) {
    return ["# Night check: could not run", "", `Reason: ${plain(res.reason)}`, ...(res.unreached.length ? ["", `Screens not reached: ${res.unreached.map(plain).join(", ")}`] : []), ""].join("\n");
  }
  const lines = [res.exitCode === EXIT_FAULT ? "# Night check: 1 fault reproduced" : res.unreached.length ? `# Night check: nothing found on ${res.checked.length} screens, ${res.unreached.length} not reached` : "# Night check: nothing found", ""];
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
  const args = { out: null, url: null, screen: null, repo: process.cwd(), timeoutMs: MAX_DURATION_MS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--url") args.url = argv[++i] ?? null;
    else if (a === "--screen") args.screen = argv[++i] ?? ""; // one screen, to try a repro again
    else if (a === "--repo") args.repo = argv[++i] ?? process.cwd();
    else if (a === "--timeout-ms") args.timeoutMs = Math.min(Number(argv[++i]) || MAX_DURATION_MS, MAX_DURATION_MS);
  }
  return args;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) {
    process.stderr.write("Usage: node scripts/night-check.mjs --out <file> [--url <localUrl>] [--screen <name>] [--repo <dir>]\n");
    process.exit(EXIT_CANT_RUN);
  }
  const outPath = resolve(args.out);
  const cant = (reason) => ({ exitCode: EXIT_CANT_RUN, reason, fault: null, otherFaults: [], unreached: SCREENS.map((s) => s.id), checked: [] });
  if (args.url && !isLocalUrl(args.url)) {
    writeAtomic(outPath, formatNightReport(cant(`refused outside address: ${plain(args.url)}`)));
    process.exit(EXIT_CANT_RUN);
  }
  if (args.url) { // refusing is honest; looking somewhere else than asked is not
    writeAtomic(outPath, formatNightReport(cant("this check starts its own Harbor with made-up data. Leave --url out")));
    process.exit(EXIT_CANT_RUN);
  }
  const screens = args.screen === null ? SCREENS : SCREENS.filter((s) => s.id.toLowerCase() === args.screen.toLowerCase());
  if (!screens.length) {
    writeAtomic(outPath, formatNightReport(cant(`no screen is called ${plain(args.screen)}`)));
    process.exit(EXIT_CANT_RUN);
  }
  let session = null;
  try {
    session = await makeBrowserRunner(resolve(args.repo), dirname(outPath));
    const res = await runNightCheck({ screens, checkRunner: session.runner, deadlineMs: args.timeoutMs, targetUrl: session.origin });
    writeAtomic(outPath, formatNightReport(res));
    process.exitCode = res.exitCode;
  } catch (err) {
    writeAtomic(outPath, formatNightReport(cant(plain(err?.message ?? err))));
    process.exitCode = EXIT_CANT_RUN;
  } finally {
    if (session) await session.close().catch(() => {});
  }
}
