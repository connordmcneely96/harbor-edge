#!/usr/bin/env node
// Look at the app (runway 72, 113, 131): opens every screen of harbor-app/ on a phone-size browser with made-up data and says, for
// each one, passed, failed, blocked or not tested. No sign-in, no network, no real data. It judges what a machine can: the screen
// opens, nothing errors, nothing is cut off or off the side, and every control is big enough for a thumb. Whether it looks right
// is still a person's call, so it keeps the pictures.
//   node scripts/look.mjs [--changed file,file] [--out look]      needs: npm install --no-save playwright-core@1.63.0, and Chrome
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

/** Every screen: how to reach it, what must be there, and which files draw it. */
export const SCREENS = [
  { id: "Bridge", go: "#/bridge", see: "#decide .row", files: ["app.js", "scene.js", "progress.js", "backups.js"] },
  { id: "Decide deck", go: "#/bridge", tap: "#hero-go", see: ".deck-card", files: ["deck.js", "later.js"] },
  { id: "Catch me up", go: "#/bridge", tap: "#catchup-go", see: "#catchup-out:not([hidden]) .catchup-text", files: ["app.js"] },
  // Runway 172: a made-up voice (the browser here has none), so "Listen" shows; the player sheet opens and never speaks.
  { id: "Listen to Catch me up", go: "#/bridge", voice: true, tap: ["#catchup-go", "#catchup-listen"], see: "dialog[open] .listen-row button", files: ["listen.js", "app.js"] },
  { id: "Listen to a message", go: "#/chat/sp1/r1", voice: true, tap: [".msg-more", "dialog[open] .msg-acts button:has-text(Listen)"], see: "dialog[open] .listen-row button", files: ["listen.js", "chat.js"] },
  { id: "New", go: "#/bridge", tap: "[data-new]", see: ".compose textarea, .compose .talk", files: ["compose.js", "talk.js"] },
  { id: "Pull request", go: "#/bridge", tap: "#pull-rows a", see: ".pull-part", files: ["pull.js", "notes.js"] },
  { id: "Settings", go: "#/bridge", tap: "#settings-open", see: ".seg button", files: ["settings.js"] },
  { id: "Find", go: "#/bridge", tap: "[data-find]", see: "dialog[open] input", files: ["find.js"] },
  { id: "Builds", go: "#/builds", see: "#r-review .row", files: ["app.js"] },
  { id: "All sprints", go: "#/sprints", see: ".sp-row, .sp-sec", files: ["sprints.js", "station.js"] },
  { id: "Spaces", go: "#/spaces", see: "#spaces .rows li, #spaces .rows a", files: ["spaces.js"] },
  { id: "Activity", go: "#/activity", see: "#activity .rows li", files: ["spaces.js"] },
  { id: "Agents", go: "#/agents", see: "#agents-crew li", files: ["agents.js"] },
  // Runway 320: the Builders part, and the sheet for a free builder and for a browser builder.
  { id: "Builders", go: "#/agents", see: "#agents-builders li", files: ["builders.js"] },
  { id: "Give an order to a free builder", go: "#/agents", tap: "#agents-builders li button:has-text(MiMo)", see: "dialog[open] .pick-row", files: ["builders.js"] },
  { id: "Give an order to a browser builder", go: "#/agents", tap: "#agents-builders li button:has-text(Mistral)", see: "dialog[open] .pick-row", files: ["builders.js"] },
  { id: "Tool catalog", go: "#/catalog", see: "#catalog-list > *", files: ["catalog.js"] },
  { id: "AI models", go: "#/catalog", tap: "#catalog-tabs [data-show=models]", see: "#catalog-list .catalog-source", files: ["catalog.js", "ai-models.json"] },
  { id: "Chat", go: "#/chat/sp1/r1", see: ".msgs", files: ["chat.js", "rich.js", "chips.js", "offline.js", "talk.js"] },
  // Runway 311: three things waiting on the phone (one refused, a name with odd characters), the list behind the line, and the sign-out question.
  { id: "Waiting to send", go: "#/bridge", store: "waiting", tap: "#waiting-line", see: ".wait-row .btn-signal", files: ["waiting.js", "app.js", "compose.js", "chat.js", "deck.js", "session.js"] },
  { id: "Sign out with things waiting", go: "#/bridge", store: "waiting", tap: "#signout", see: "dialog[open] .wait .btn-signal", files: ["waiting.js", "app.js"] },
  // Runway 310: read once, cut the connection, open the app again. The copy must show with its time.
  { id: "Thread with no signal", go: "#/chat/sp1/r1", see: ".msgs li", cut: true, seeCut: "#chat-status:has-text(No signal)", files: ["chat.js", "offline.js"] },
  { id: "Sprint map with no signal", go: "#/sprints", see: ".sp-row, .sp-sec", cut: true, seeCut: "#sprints-status:has-text(No signal)", files: ["sprints.js", "offline.js"] },
  { id: "Merge with no signal", go: "#/bridge", see: "#pull-rows a", cut: true, tapCut: "#pull-rows a", seeCut: "dialog[open] button[disabled]:has-text(Merge)", files: ["app.js", "offline.js"] },
];
/** Drawn by no screen above, or behind a sign-in or a real phone. Named, so "not tested" is said out loud. */
export const NOT_HERE = { "sw.js": "offline copy", "pwa.js": "install and alerts", "session.js": "signing in", "files.js": "files in a Space", "theme.js": "day and night follow the phone", "sheet.js": "", "manifest.webmanifest": "install", "config.js": "" };
const SHARED = /^(app\.css|index\.html|sheet\.js|theme\.js|config\.js)$/;

/** Which screens a change can touch, and what nobody looked at. */
export function plan(changed) {
  const app = (changed ?? []).filter((f) => /^(harbor-app|web-theme)\//.test(f)).map((f) => f.split("/").pop());
  if (changed && !app.length) return { screens: [], missed: [] };
  const all = !changed || app.some((f) => SHARED.test(f)) || changed.some((f) => f.startsWith("web-theme/"));
  return {
    screens: SCREENS.filter((s) => all || s.files.some((f) => app.includes(f))).map((s) => s.id),
    missed: app.filter((f) => /\.(js|webmanifest)$/.test(f) && !SCREENS.some((s) => s.files.includes(f)) && NOT_HERE[f] !== "").map((f) => `${f}${NOT_HERE[f] ? ` (${NOT_HERE[f]})` : " (no screen in scripts/look.mjs shows it: add one)"}`),
  };
}

/** One word for the whole look. A machine that couldn't look has not passed anything. */
export function verdict(rows) {
  if (rows.some((r) => r.word === "failed")) return "failed";
  if (rows.some((r) => r.word === "blocked")) return "blocked";
  return rows.some((r) => r.word === "passed") ? "passed" : "not tested";
}
const MARK = { passed: "✅ Passed", failed: "🔴 Failed", blocked: "⏸ Blocked", "not tested": "◻️ Not tested" };
const plain = (s) => String(s).replace(/[|`<>\r\n]/g, " ").slice(0, 160);
export function report(rows, missed) {
  return [`## The app on a phone: ${MARK[verdict(rows)]}`, "", "| Screen | 390 wide | 320 wide, text at 200% |", "|---|---|---|",
    ...[...new Set(rows.map((r) => r.id))].map((id) => `| ${id} | ${["390", "320"].map((w) => { const r = rows.find((x) => x.id === id && x.at === w); return r ? MARK[r.word] + (r.why.length ? `: ${r.why.map(plain).join("; ")}` : "") : MARK["not tested"]; }).join(" | ")} |`),
    ...(missed.length ? ["", `Not tested here: ${missed.map(plain).join(", ")}.`] : []), "", "Made-up data. A pass means it opens, nothing errors, nothing is cut off and every control fits a thumb. Look at the pictures for the rest."].join("\n");
}

/** Runs in the page: text cut off or off the side, and controls too small for a thumb. */
function faults() {
  const wide = document.documentElement.clientWidth; // not innerWidth: a phone widens that to fit whatever runs off the side
  const out = [], top = document.querySelector("dialog[open]") ?? document.body;
  const name = (e) => `${e.id ? `#${e.id}` : e.className && typeof e.className === "string" ? `.${e.className.split(" ")[0]}` : e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 24)}"`;
  const scrolls = (e) => { for (let p = e; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true; return false; };
  if (document.documentElement.scrollWidth > wide + 1) out.push(`the page is ${document.documentElement.scrollWidth} wide on a ${wide} screen`);
  for (const e of top.querySelectorAll("*")) {
    if (!e.offsetParent || e.closest("svg,canvas,pre,.patch,.sr,.sp-map,.station,.st-floor")) continue;
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    if (!r.width || !r.height || c.visibility === "hidden") continue;
    if ([...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) {
      if (/hidden|clip/.test(c.overflowY) && e.scrollHeight > e.clientHeight + 3 && c.webkitLineClamp === "none") out.push(`cut off: ${name(e)}`);
      const right = c.overflowX === "visible" ? Math.max(r.right, r.left + e.scrollWidth) : r.right; // words can spill out of a box that fits
      if (right > wide + 1 && !scrolls(e)) out.push(`off the side: ${name(e)}`);
    }
    if (e.matches("textarea,input:not([type=checkbox]):not([type=radio])") && (parseFloat(c.lineHeight) || parseFloat(c.fontSize) * 1.2) + parseFloat(c.paddingTop) + parseFloat(c.paddingBottom) > e.clientHeight + 3) out.push(`too low for its text: ${name(e)}`);
    if (e.matches("button,summary,select,input:not([type=hidden]),textarea,a[href]") && !e.closest(".rich,p,.hint") && r.height < 43.5) out.push(`${Math.round(r.height)} px tall: ${name(e)}`);
  }
  return [...new Set(out)].slice(0, 6);
}

/** What a screen needs before it opens: a made-up voice, or things waiting to send. The night check uses the same. */
export async function prepare(page, s) {
  if (s.voice) await page.addInitScript(() => { const synth = { getVoices: () => [{ name: "Made-up" }], speak() {}, cancel() {}, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {} }; Object.defineProperty(window, "speechSynthesis", { value: synth }); window.SpeechSynthesisUtterance = function (t) { this.text = t; }; });
  if (s.store === "waiting") await page.addInitScript(() => { // made-up words only; the person is the made-up "u1" of test/look/world.mjs
    const t = Date.now(), base = { failures: 0, dueAt: t + 36e5, at: t - 6e4 };
    const list = [{ key: "k1", kind: "idea", thread: "sp2", state: "waiting", text: "A tide table that says when the harbor floods, with a very long line that has to wrap on a small phone: ünïcödé ☃ 潮", ...base }, { key: "k2", kind: "message", thread: "sp1/r1", state: "no_answer", text: "On my way", ...base, failures: 1 }, { key: "k3", kind: "vote", thread: "sp1/m9", card: "H-ABCDEF:1", cardVersion: "card:m9", state: "refused", reason: "This card changed. Look again", ...base, dueAt: t }];
    try { localStorage.setItem("harbor-waiting", JSON.stringify({ who: "u1", list: JSON.stringify(list) })); } catch { /* a blank page has no storage */ }
  });
}
/** Taps what opens the screen, in order. `:has-text(word)` picks the one with that word. */
export async function tapAll(page, s) {
  for (const t of [].concat(s.tap ?? [])) { const [sel, word] = t.split(":has-text("); await page.locator(`${sel}:visible`, word ? { hasText: word.slice(0, -1) } : {}).first().click({ timeout: 6000 }); }
}

async function main(args) {
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] ?? "" : undefined), changed = opt("--changed")?.split(",").map((s) => s.trim()).filter(Boolean), out = opt("--out") ?? "look";
  const { screens, missed } = plan(changed), rows = [];
  mkdirSync(out, { recursive: true });
  const finish = () => {
    const text = screens.length ? report(rows, missed) : "## The app on a phone: ◻️ Not tested\n\nNothing under `harbor-app/` or `web-theme/` changed.";
    writeFileSync(join(out, "report.md"), text); console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
    process.exitCode = verdict(rows) === "failed" ? 1 : 0;
  };
  if (!screens.length) return finish();
  const blocked = (why) => { for (const id of screens) for (const at of ["390", "320"]) rows.push({ id, at, word: "blocked", why: [why] }); console.log(`::warning::The app was not looked at: ${why}`); finish(); };

  const { answer } = await import("../test/look/world.mjs"), dist = mkdtempSync(join(tmpdir(), "look-"));
  writeFileSync(join(dist, "web.html"), "<!doctype html><html><head><title>Rowboat Spaces</title><script src=\"/theme.js\"></script></head><body><h1>Rowboat</h1></body></html>");
  const built = spawnSync(process.execPath, ["web-theme/apply.mjs", dist], { env: { ...process.env, APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "acme" }, encoding: "utf8" });
  if (built.status !== 0) { for (const id of screens) rows.push({ id, at: "390", word: "failed", why: [`the app didn't build: ${plain(built.stderr.trim().split("\n").pop())}`] }); return finish(); }
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/json", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  const server = createServer((q, r) => {
    let f = normalize(decodeURIComponent(new URL(q.url, "http://x").pathname)); if (f.endsWith("/")) f += "index.html";
    const p = join(dist, f); if (!p.startsWith(dist) || !existsSync(p)) { r.statusCode = 404; return r.end(); }
    r.setHeader("content-type", TYPES[extname(p)] ?? "application/octet-stream"); r.end(readFileSync(p));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://localhost:${server.address().port}`;
  let browser;
  try {
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }), args: ["--no-proxy-server"] });
  } catch (err) { server.close(); return blocked(`no browser here (${String(err.message ?? err).split("\n")[0]})`); }
  const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST" };
  for (const [at, big] of [["390", false], ["320", true]]) for (const s of SCREENS.filter((x) => screens.includes(x.id))) {
    let cut = false; // the made-up team stops answering: no signal
    const why = [], ctx = await browser.newContext({ viewport: { width: Number(at), height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: "block", colorScheme: big ? "light" : "dark" });
    await ctx.route((u) => u.origin !== origin, (r) => {
      const q = r.request(), u = new URL(q.url());
      if (cut && u.hostname === "acme.spaces.example.com") return r.abort("internetdisconnected");
      if (u.hostname !== "acme.spaces.example.com") { why.push(`it calls ${u.hostname}`); return r.abort(); }
      if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
      const a = q.method() === "GET" ? answer(u.pathname) : { ok: true };
      if (!a) why.push(`it asks for ${u.pathname}, which test/look/world.mjs doesn't know: add it`); // or a screen that says "can't reach the team" would pass
      return r.fulfill({ status: a ? 200 : 404, headers: cors, json: a ?? {} });
    });
    const page = await ctx.newPage(); page.on("pageerror", (e) => why.push(`error: ${e.message}`));
    if (big) await page.addInitScript(() => { localStorage.setItem("rowboat-theme", "light"); localStorage.setItem("harbor-text", "200"); addEventListener("DOMContentLoaded", () => { const c = document.createElement("style"); c.textContent = "html{font-size:200%!important}"; document.head.append(c); }); });
    await prepare(page, s);
    if (s.cut) await page.addInitScript(() => { localStorage.setItem("rowboat.spaces.web.session.v1", JSON.stringify({ issuer: "https://auth.example.com", clientId: "look", tokens: { access: "a", refresh: "r", expiresAt: Date.now() + 36e5 } })); }); // a stored sign-in, as on a real phone
    try {
      await page.goto(`${origin}/harbor/${s.go}`); await page.waitForLoadState("networkidle").catch(() => {});
      await tapAll(page, s);
      await page.locator(`${s.see.split(",").map((x) => `${x.trim()}:visible`).join(", ")}`).first().waitFor({ timeout: 8000 });
      if (s.cut) { // it was read and kept: now cut the connection, open the app again, and look for the copy with its time
        await page.waitForTimeout(1500); cut = true; await page.reload(); await page.waitForLoadState("networkidle").catch(() => {});
        if (s.tapCut) await page.locator(`${s.tapCut}:visible`).first().click({ timeout: 6000 });
        const [sel, word] = s.seeCut.split(":has-text("); await page.locator(`${sel}:visible`, { hasText: new RegExp(word.slice(0, -1)) }).first().waitFor({ timeout: 8000 });
      }
      await page.waitForTimeout(700); why.push(...(await page.evaluate(faults)));
    } catch (err) { why.push(`it didn't open: ${String(err.message).split("\n")[0]}`); }
    await page.screenshot({ path: join(out, `${s.id.toLowerCase().replace(/\W+/g, "-")}-${at}.png`) }).catch(() => {});
    rows.push({ id: s.id, at, word: why.length ? "failed" : "passed", why: [...new Set(why)].slice(0, 5) }); await ctx.close();
  }
  await browser.close(); server.close(); finish();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
