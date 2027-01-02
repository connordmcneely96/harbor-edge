// 634D: the Harbor app (Bridge home) — install into the web build, its config, schedule and the data route's CORS.
import { budgetRows, loadoutLines, partLine, cardLines } from "../harbor-app/agents.js";
import { stripTypeScriptTypes } from "node:module";
import * as offlineApp from "../harbor-app/offline.js";
import * as offlineRules from "../src/offline-keep.ts";

test("budgetRows: per-agent weekly budget, bar capped at 100", () => {
  const r = budgetRows({ perAgent: { a: { usd: 1, cap: 4, calls: 3 }, b: { usd: 5, cap: 4, calls: 1 }, c: { usd: 0, cap: 0 } } });
  assert.deepEqual(r.map((x) => [x.name, x.pct, x.bar, x.level]), [["a", 25, 25, ""], ["b", 125, 100, "fail"], ["c", 0, 0, ""]]);
  assert.equal(r[0].text, "$1.00 of $4.00");
  assert.deepEqual(budgetRows(null), []);
});
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appConfig, installApp } from "../web-theme/apply.mjs";
import { nextEvents, blockedLine, waitedLine, agentRows, waitingView, waitingWord } from "../harbor-app/app.js";
import { bridgeCors } from "../src/worker.ts";
import { groupEntries } from "../harbor-app/catalog.js";

describe("Harbor app install", () => {
  test("lands at /harbor/ with its config", () => {
    const dist = mkdtempSync(join(tmpdir(), "dist-"));
    const msg = installApp(dist, { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team" });
    assert.match(msg, /installed at \/harbor\//);
    for (const f of ["index.html", "app.js", "chat.js", "files.js", "station.js", "catalog.js", "sprints.js", "progress.js", "session.js", "app.css", "manifest.webmanifest", "config.js"]) assert.ok(existsSync(join(dist, "harbor", f)), f);
    assert.equal(readFileSync(join(dist, "harbor", "config.js"), "utf8"), 'window.HARBOR = {"api":"https://lld-team.spaces.example.com","apex":"https://spaces.example.com","org":"lld-team"};\n');
  });
  test("refuses odd config values", () => {
    assert.throws(() => appConfig({ APEX_DOMAIN: "x.com\"><script>", AGENT_ORG: "lld" }));
    assert.throws(() => appConfig({ APEX_DOMAIN: "spaces.example.com" }));
  });
  test("the page has no inline script and no innerHTML with data", () => {
    const html = readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8");
    assert.doesNotMatch(html, /<script>(?!<\/script>)/);
    assert.doesNotMatch(readFileSync(new URL("../harbor-app/app.js", import.meta.url), "utf8"), /\.innerHTML\s*=/);
  });
  test("tap targets: the orange button is at least 44px tall", () => {
    assert.match(readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8"), /\.btn-signal\{[^}]*min-height:44px/);
  });
});

describe("Harbor's schedule on the Calendar card", () => {
  test("next daily intake is today at 13:00 UTC if it hasn't run yet", () => {
    const [first] = nextEvents(new Date("2026-11-05T09:00:00Z"));
    assert.deepEqual([first.name, first.at.toISOString()], ["Daily intake", "2026-11-05T13:00:00.000Z"]);
  });
  test("after 13:00 it's tomorrow; Monday 01:00 UTC brings the sprint proposal first", () => {
    assert.equal(nextEvents(new Date("2026-11-05T14:00:00Z"))[0].at.toISOString(), "2026-11-06T13:00:00.000Z");
    const sun = nextEvents(new Date("2026-11-08T20:00:00Z"));
    assert.deepEqual([sun[0].name, sun[0].at.toISOString()], ["Sprint proposal", "2026-11-09T01:00:00.000Z"]);
  });
});

describe("Bridge data route CORS", () => {
  test("only the web app's own origin may read with credentials", () => {
    assert.deepEqual(bridgeCors({ WEB_DOMAIN: "app.example.com" }, "https://app.example.com"), { "Access-Control-Allow-Origin": "https://app.example.com", "Access-Control-Allow-Credentials": "true", Vary: "Origin" });
    assert.deepEqual(bridgeCors({ WEB_DOMAIN: "app.example.com" }, "https://evil.example"), { Vary: "Origin" });
    assert.deepEqual(bridgeCors({}, "https://app.example.com"), { Vary: "Origin" });
  });
});

import { accessToken, mintSession, SESSION_KEY } from "../harbor-app/session.js";
import { bridgeAuthHeaders } from "../src/worker.ts";
import { applyToHtml } from "../web-theme/apply.mjs";

function memStore(v) { const m = new Map(v ? [[SESSION_KEY, JSON.stringify(v)]] : []); return { getItem: (k) => m.get(k) ?? null, setItem: (k, x) => m.set(k, x), _m: m }; }

describe("Harbor sign-in (reuses Rowboat's)", () => {
  test("Rowboat's cookie needs its Origin: the data route passes cookie, Origin and bearer, nothing else", () => {
    const r = new Request("https://lld-team.spaces.example.com/api/v1/bridge", { headers: { cookie: "harbor_session=t", origin: "https://app.example.com", "x-evil": "1" } });
    assert.deepEqual(bridgeAuthHeaders(r), { cookie: "harbor_session=t", origin: "https://app.example.com" });
  });
  test("no stored sign-in: no token, no request", async () => {
    let calls = 0;
    assert.equal(await accessToken({ storage: memStore(null), f: async () => (calls++, new Response()) }), null);
    assert.equal(await mintSession("https://spaces.example.com", { storage: memStore(null), f: async () => (calls++, new Response()) }), false);
    assert.equal(calls, 0);
  });
  test("a fresh token mints the cookie at the apex with credentials", async () => {
    const seen = [];
    const f = async (u, o) => (seen.push([u, o?.method, o?.credentials, o?.headers?.authorization]), new Response(null, { status: 204 }));
    const ok = await mintSession("https://spaces.example.com", { storage: memStore({ issuer: "https://spaces.example.com", clientId: "c", tokens: { access: "a1", refresh: "r1", expiresAt: Date.now() + 3600e3 } }), f });
    assert.equal(ok, true);
    assert.deepEqual(seen, [["https://spaces.example.com/v1/session", "POST", "include", "Bearer a1"]]);
  });
  test("a stale token is refreshed first and the new one saved where Rowboat keeps it", async () => {
    const store = memStore({ issuer: "https://spaces.example.com/", clientId: "c", tokens: { access: "old", refresh: "r1", expiresAt: Date.now() - 1 } });
    const f = async (u, o) => {
      if (u.endsWith("/.well-known/oauth-authorization-server")) return Response.json({ token_endpoint: "https://spaces.example.com/oauth/token" });
      if (u.endsWith("/oauth/token")) { assert.match(o.body, /grant_type=refresh_token&refresh_token=r1&client_id=c/); return Response.json({ access_token: "new", expires_in: 3600 }); }
      throw new Error(u);
    };
    assert.equal(await accessToken({ storage: store, f, locks: null }), "new");
    const saved = JSON.parse(store._m.get(SESSION_KEY));
    assert.equal(saved.tokens.access, "new");
    assert.equal(saved.tokens.refresh, "r1");
  });
  test("a refused refresh means signed out, not an error", async () => {
    const store = memStore({ issuer: "https://i", clientId: "c", tokens: { access: "old", refresh: "r1", expiresAt: 0 } });
    const f = async (u) => (u.includes("well-known") ? Response.json({ token_endpoint: "https://i/t" }) : Response.json({ error: "invalid_grant" }, { status: 400 }));
    assert.equal(await accessToken({ storage: store, f, locks: null }), null);
  });
});

describe("Harbor is the home page", () => {
  test("the home redirect runs first, before Night and Rowboat's theme", () => {
    const out = applyToHtml('<html><head><title>x</title><script src="/theme.js"></script></head><body></body></html>');
    assert.ok(out.indexOf("/harbor-home.js") < out.indexOf("/harbor-night.js"));
    assert.ok(out.indexOf("/harbor-night.js") < out.indexOf("/theme.js"));
  });
  test("every Rowboat page opens inside Harbor; ?classic and the sign-in callback stay on Rowboat", () => {
    const src = readFileSync(new URL("../web-theme/harbor-home.js", import.meta.url), "utf8");
    const store = new Map();
    const ss = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const run = (pathname, search = "", framed = false) => { let went = null; const w = {}; w.top = framed ? {} : w; new Function("location", "window", "sessionStorage", src)({ pathname, search, hash: "", replace: (u) => { went = u; } }, w, ss); return went; };
    assert.equal(run("/"), "/harbor/");
    assert.equal(run("/lld-team/s/abc"), "/harbor/#/r/lld-team/s/abc", "a Rowboat page opens inside Harbor");
    assert.equal(run("/lld-team/activity", "?x=1"), "/harbor/#/r/lld-team/activity?x=1");
    assert.equal(run("/auth/callback", "?code=x"), null);
    assert.equal(run("/", "?classic"), null);
    assert.equal(run("/lld-team/s/abc"), null, "after ?classic this tab stays plain Rowboat");
    assert.equal(run("/", "", true), null, "inside Harbor's own frame it never redirects");
  });
});

import { resolveRoute } from "../harbor-app/app.js";
describe("Harbor shell routes (638O)", () => {
  test("tabs map to Rowboat's own screens in this org", () => {
    assert.deepEqual(resolveRoute("", "lld-team"), { tab: "bridge", path: null });
    assert.deepEqual(resolveRoute("#/spaces", "lld-team"), { tab: "spaces", path: null }, "our own screens since 303");
    assert.deepEqual(resolveRoute("#/activity", "lld-team"), { tab: "activity", path: null });
    assert.deepEqual(resolveRoute("#/r/lld-team/activity", "lld-team"), { tab: "activity", path: "/lld-team/activity" });
    assert.deepEqual(resolveRoute("#/browse", "lld-team"), { tab: "browse", path: "/lld-team/browse" });
    assert.deepEqual(resolveRoute("#/agents", "lld-team"), { tab: "agents", path: null }, "our own screen since 302");
    assert.deepEqual(resolveRoute("#/r/lld-team/agents", "lld-team"), { tab: "agents", path: "/lld-team/agents" }, "Rowboat's page still opens");
  });
  test("a thread link opens inside Harbor under Spaces", () => {
    assert.deepEqual(resolveRoute("#/r/lld-team/s/sp/t/rt", "lld-team"), { tab: "spaces", path: "/lld-team/s/sp/t/rt" });
    assert.deepEqual(resolveRoute("#/r/lld-team/activity?x=1", "lld-team"), { tab: "activity", path: "/lld-team/activity?x=1" });
  });
  test("nothing outside the org is ever framed", () => {
    for (const h of ["#/r//evil.com/x", "#/r/other-org/s/x", "#/r/lld-teamX/s", "#/r/lld-team/\"x", "#/nope"]) assert.equal(resolveRoute(h, "lld-team").path, null, h);
  });
});

import { buildHref, buildMeta, newSince, tuckRailOnPhone, COLS } from "../harbor-app/app.js";
describe("Builds tab (638R)", () => {
  test("is native, sits second in the tab bar, and the phone keeps five tabs", () => {
    assert.deepEqual(resolveRoute("#/builds", "lld-team"), { tab: "builds", path: null });
    assert.deepEqual(resolveRoute("#/builds", ""), { tab: "builds", path: null });
    const html = readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8");
    const tabs = [...html.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(tabs, ["bridge", "builds", "spaces", "activity", "agents"]);
    assert.deepEqual(resolveRoute("#/browse", "lld-team"), { tab: "browse", path: "/lld-team/browse" }, "Browse still opens from the Spaces sidebar");
    for (const c of COLS) assert.match(html, new RegExp(`id="r-${c}"`));
  });
  test("a card opens its PR, else its issue, else its thread inside Harbor", () => {
    assert.equal(buildHref({ pull: { url: "https://github.com/o/r/pull/9" }, issue: "https://github.com/o/r/issues/8", link: "/lld-team/s/a/t/b" }), "https://github.com/o/r/pull/9");
    assert.equal(buildHref({ issue: "https://github.com/o/r/issues/8", link: "/lld-team/s/a/t/b" }), "https://github.com/o/r/issues/8");
    assert.equal(buildHref({ link: "/lld-team/s/a/t/b" }), "#/chat/a/b");
    assert.equal(buildHref({}), null);
  });
  test("the meta line says only what Harbor knows", () => {
    const x = { id: "H-ABC123", lane: "ui", repo: "o/nexus", pull: { pr: 4, checks: "failure" }, waiting: "lane" };
    assert.deepEqual(buildMeta(x, "review").filter(Boolean), ["H-ABC123", "ui lane", "nexus", "PR #4", "✗ checks"]);
    assert.deepEqual(buildMeta({ id: "H-1", waiting: "lane" }, "onDeck").filter(Boolean), ["H-1", "waiting for a lane"]);
  });
  test("the shipped streak only celebrates real gains", () => {
    assert.equal(newSince(3, null), "", "first visit: nothing to compare");
    assert.equal(newSince(3, 3), "");
    assert.equal(newSince(1, 4), "", "a new week resets; never negative");
    assert.equal(newSince(5, 3), "+2 since you last looked");
  });
});

describe("Phone fit (638P)", () => {
  const store = (v) => { const m = new Map(v == null ? [] : [["spaces:railOpen", v]]); return { getItem: (k) => m.get(k) ?? null, setItem: (k, x) => m.set(k, x), m }; };
  test("Rowboat's sidebar starts tucked on a phone, never overriding someone's own choice", () => {
    const s = store(null); assert.equal(tuckRailOnPhone(390, s), true); assert.equal(s.m.get("spaces:railOpen"), "0");
    const pinned = store("1"); assert.equal(tuckRailOnPhone(390, pinned), false); assert.equal(pinned.m.get("spaces:railOpen"), "1");
    const wide = store(null); assert.equal(tuckRailOnPhone(1200, wide), false); assert.equal(wide.m.size, 0);
    assert.equal(tuckRailOnPhone(390, { getItem: () => { throw new Error("blocked"); } }), false);
  });
  test("the space header wraps on a phone and its views get their own row", () => {
    const css = readFileSync(new URL("../web-theme/harbor-theme.css", import.meta.url), "utf8");
    const phone = css.slice(css.indexOf("@media (max-width: 640px)"));
    assert.match(phone, /\.spaces-header \{[^}]*flex-wrap: wrap/);
    assert.match(phone, /\.spaces-segmented \{[^}]*flex: 1 0 100%/);
    assert.match(phone, /\.spaces-header-button \{[^}]*min-width: 40px/);
  });
  test("the framed screen clears the notch", () => {
    assert.match(readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8"), /\.frame\{top:env\(safe-area-inset-top\)/);
  });
});

import { failLine } from "../harbor-app/app.js";
describe("Build failures in the app (638V)", () => {
  test("a fast error points at API credit; a slow one at the log", () => {
    assert.equal(failLine({ after: "0s" }), "builder errored after 0s · check API credit");
    assert.equal(failLine({ after: "58s" }), "builder errored after 58s · tap for the log");
    assert.equal(failLine({ after: null }), "builder errored · tap for the log");
    assert.equal(failLine(null), "");
  });
  test("a failed card on the board links to its job log and says why", () => {
    assert.deepEqual(buildMeta({ id: "H-1", lane: "engine", repo: "o/harbor-edge", failed: { after: "0s" } }, "building").filter(Boolean), ["H-1", "engine lane", "harbor-edge", "builder errored after 0s · check API credit"]);
  });
});

describe("Phone fit round 2 (638X)", () => {
  const css = readFileSync(new URL("../web-theme/harbor-theme.css", import.meta.url), "utf8");
  test("inside Harbor's frame on a phone, Rowboat's left dock and its gutter are gone", () => {
    assert.match(css, /html\.harbor-framed \.rowboat-dock \{ display: none/);
    assert.match(css, /html\.harbor-framed \[data-slot="sidebar-wrapper"\] \{ padding-left: 0/);
    const home = readFileSync(new URL("../web-theme/harbor-home.js", import.meta.url), "utf8");
    assert.match(home, /window\.top !== window\) \{[\s\S]*classList\.add\('harbor-framed'\)[\s\S]*return;/);
  });
  test("touch screens show a message's actions only for the message you tap", () => {
    const touch = css.slice(css.lastIndexOf("@media (pointer: coarse)"));
    assert.match(touch, /\.spaces-message \.spaces-message-actions \{ visibility: hidden/);
    assert.match(touch, /\.spaces-message:focus-within \.spaces-message-actions/);
  });
  test("the search shortcut hint can't spill off a phone screen", () => {
    assert.match(css, /\.spaces-header-search kbd \{ display: none/);
  });
});

describe("Builds board: stopped builds say so (8 Nov)", () => {
  test("a blocked build reads as waiting on a person, not as building", () => {
    assert.equal(blockedLine({ reason: "blocked" }), "builder stopped: blocked · tap for its note");
    assert.equal(blockedLine({ reason: "no_pr" }), "builder finished, no PR · tap for its note");
    assert.equal(blockedLine(null), "");
    const meta = buildMeta({ id: "H-7D6VKE", lane: "engine", repo: "o/harbor-edge", blocked: { reason: "blocked" } }, "building").filter(Boolean);
    assert.deepEqual(meta, ["H-7D6VKE", "engine lane", "harbor-edge", "builder stopped: blocked · tap for its note"]);
  });
});

test("Decide rows say how long they have waited (8 Nov)", () => {
  const now = Date.UTC(2026, 10, 8, 7);
  assert.equal(waitedLine(null, now), "");
  assert.equal(waitedLine(now - 20 * 60_000, now), "");
  assert.equal(waitedLine(now - 5 * 3_600_000, now), "waiting 5h");
  assert.equal(waitedLine(now - 3 * 86_400_000, now), "waiting 3d");
});

import { parseThreadLink, chatHref, parseChatHash, agentsOf, composeBody, withMention, visible, readable } from "../harbor-app/chat.js";
import { rowboatFetch } from "../harbor-app/session.js";

describe("Harbor chat pane (29d)", () => {
  test("a Bridge thread link opens the pane; anything else doesn't", () => {
    assert.deepEqual(parseThreadLink("/lld-team/s/sp1/t/m9"), { space: "sp1", root: "m9" });
    assert.equal(chatHref("/lld-team/s/sp1/t/m9"), "#/chat/sp1/m9");
    assert.equal(chatHref("/lld-team/activity"), null);
    assert.equal(chatHref(null), null);
    assert.equal(chatHref("/o/s/a%2F../t/b"), null);
    assert.deepEqual(parseChatHash("#/chat/sp1/m9"), { space: "sp1", root: "m9" });
    assert.equal(parseChatHash("#/chat/sp1/m9/x"), null);
  });
  test("compose, mention and read helpers", () => {
    assert.equal(composeBody("  \n "), null);
    assert.equal(composeBody(" hi "), "hi");
    assert.equal(withMention("", "LLD Agent"), "@LLD Agent ");
    assert.equal(withMention("hey", "LLD Agent"), "hey @LLD Agent ");
    assert.equal(withMention("@LLD Agent x", "LLD Agent"), "@LLD Agent x");
    assert.deepEqual(agentsOf([{ id: "1", displayName: "Kurt" }, { id: "2", displayName: "G", agentKind: "gemini" }]).map((m) => m.id), ["2"]);
    assert.deepEqual(visible({ root: { id: "r", body: "a" }, messages: [{ id: "x", body: "b", deletedAt: "t" }, { id: "y", body: "c" }] }).map((m) => m.id), ["r", "y"]);
  });
  test("rowboatFetch sends the cookie, and on 401 mints the session once and retries", async () => {
    const calls = [];
    const f = async (u, o) => { calls.push([u, o?.method, o?.credentials]); return new Response(null, { status: calls.length === 1 ? 401 : 200 }); };
    const storage = memStore({ issuer: "https://s.example.com", clientId: "c", tokens: { access: "a", refresh: "r", expiresAt: Date.now() + 3600e3 } });
    const res = await rowboatFetch({ api: "https://team.s.example.com", apex: "https://s.example.com" }, "/v1/members", {}, { f, storage });
    assert.equal(res.status, 200);
    assert.deepEqual(calls.map((c) => c[0]), ["https://team.s.example.com/v1/members", "https://s.example.com/v1/session", "https://team.s.example.com/v1/members"], "messages on the team host, sign-in on the apex");
    assert.equal(calls[0][2], "include");
  });
  test("a mention is sent as Rowboat's token, and read back as a name", () => {
    const agents = [{ id: "g1", displayName: "Gemini" }, { id: "g2", displayName: "Gemini Agent" }];
    const sent = composeBody("@Gemini Agent look, @Gemini too; me@Gemini.com and [@Gemini](#member:g1) stay", agents);
    assert.equal(sent, "[@Gemini Agent](#member:g2) look, [@Gemini](#member:g1) too; me@Gemini.com and [@Gemini](#member:g1) stay");
    assert.equal(readable(sent), "@Gemini Agent look, @Gemini too; me@Gemini.com and @Gemini stay");
  });
  test("the pane is hidden until a thread opens it", () => {
    assert.doesNotMatch(readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8"), /#chat\.screen\{/, "an id rule would beat .screen[hidden]");
  });
  // enforces: r-c6a7b0d2 (AGENTS.md: "never offer one in the app", no approve button)
  test("no innerHTML or inline script, no approve button, 44px targets, no new tab", () => {
    const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
    assert.doesNotMatch(read("../harbor-app/chat.js"), /innerHTML|insertAdjacentHTML|document\.write/);
    const html = read("../harbor-app/index.html");
    assert.doesNotMatch(html, /<script>(?!<\/script>)/);
    const chat = html.slice(html.indexOf('id="chat"'), html.indexOf('id="gate"'));
    assert.doesNotMatch(chat, /<button[^>]*>\s*(approve|✅)/i);
    assert.equal((html.match(/data-tab="/g) || []).length, 5);
    const css = read("../harbor-app/app.css");
    for (const sel of [".btn-ghost", ".chip", ".row-chat", ".chat-form textarea"]) assert.match(css, new RegExp(`${sel.replace(".", "\\.")}\\{[^}]*min-height:44px`), sel);
  });
});

import {
  attachmentMarkdown,
  blobApiUrl,
  blobWireUrl,
  filesHref,
  formatBytes,
  liveAssets,
  parseFilesHash,
  parseMessageParts,
  safeAssetPath,
  sha256Hex,
  spaceBadge,
  uploadBlob,
} from "../harbor-app/files.js";
import { composeMessage } from "../harbor-app/chat.js";

describe("Harbor files and chat attachments (29e)", () => {
  const SPACE = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const HOST = "lld-team.spaces.example.com";
  const HASH = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"; // sha256("hello")

  test("files routes accept valid Space IDs and reject traversal", () => {
    assert.deepEqual(parseFilesHash(`#/files/${SPACE}`), { space: SPACE });
    assert.equal(filesHref(SPACE), `#/files/${SPACE}`);
    assert.equal(parseFilesHash("#/files/a/b"), null);
    assert.equal(parseFilesHash("#/files/.."), null);
    assert.equal(filesHref("../x"), null);
  });

  test("sha256Hex handles Uint8Array and subarray views", async () => {
    const raw = new TextEncoder().encode("xxhelloxx");
    assert.equal(await sha256Hex(raw.subarray(2, 7)), HASH);
  });

  test("uploadBlob sends raw bytes with x-blob-sha256 and handles refusals", async () => {
    const seen = [];
    const bytes = new TextEncoder().encode("hello");
    const okApi = async (path, init) => {
      seen.push([path, init.method, init.headers, init.body]);
      return Response.json({ blob: { hash: HASH, size: 5, mime: "image/png", width: 10, height: 20 } });
    };
    const blob = await uploadBlob(okApi, SPACE, bytes, "image/png");
    assert.equal(blob.hash, HASH);
    assert.equal(seen[0][0], `/v1/spaces/${SPACE}/blobs`);
    assert.equal(seen[0][1], "PUT");
    assert.equal(seen[0][2]["x-blob-sha256"], HASH);
    assert.equal(seen[0][2]["content-type"], "image/png");
    assert.deepEqual(seen[0][3], bytes);

    await assert.rejects(() => uploadBlob(async () => new Response(null, { status: 403 }), SPACE, bytes, "image/png"), /permission/);
    await assert.rejects(() => uploadBlob(async () => new Response(null, { status: 413 }), SPACE, bytes, "image/png"), /too large/);
    await assert.rejects(() => uploadBlob(async () => null, SPACE, bytes, "image/png"), /Signed out/);
    await assert.rejects(() => uploadBlob(async () => Response.json({ blob: { hash: "bad" } }), SPACE, bytes, "image/png"), /Unexpected/);
  });

  test("wire links and composeMessage match Rowboat's blob grammar", () => {
    const imgBlob = { hash: HASH, size: 5, mime: "image/jpeg", width: 800, height: 600 };
    const docBlob = { hash: HASH, size: 1200, mime: "application/pdf" };
    assert.equal(
      blobWireUrl(HOST, SPACE, HASH, "my photo.jpg", { width: 800, height: 600 }),
      `https://${HOST}/s/${SPACE}/b/${HASH}?name=my%20photo.jpg&w=800&h=600`,
    );
    assert.equal(
      attachmentMarkdown(HOST, SPACE, imgBlob, "shot [1].jpg"),
      `![shot 1 .jpg](https://${HOST}/s/${SPACE}/b/${HASH}?name=shot%20%5B1%5D.jpg&w=800&h=600)`,
    );
    assert.equal(
      attachmentMarkdown(HOST, SPACE, docBlob, "spec.pdf"),
      `[spec.pdf](https://${HOST}/s/${SPACE}/b/${HASH}?name=spec.pdf)`,
    );
    assert.equal(
      blobApiUrl(`https://${HOST}`, SPACE, HASH, { name: "a b.pdf", download: true }),
      `https://${HOST}/v1/spaces/${SPACE}/blobs/${HASH}?name=a%20b.pdf&download=1`,
    );
    const body = composeMessage("", [], [
      { status: "uploading", name: "pending.png" },
      { status: "error", name: "bad.png" },
      { status: "done", name: "pic.jpg", blob: imgBlob },
    ], HOST, SPACE);
    assert.equal(body, `![pic.jpg](https://${HOST}/s/${SPACE}/b/${HASH}?name=pic.jpg&w=800&h=600)`);
  });

  test("parseMessageParts renders only this org's blob links outside code", () => {
    const msg = [
      "Look:",
      `![pic.jpg](https://${HOST}/s/${SPACE}/b/${HASH}?name=my%20pic.jpg&w=640&h=480)`,
      `[doc.pdf](https://${HOST}/s/${SPACE}/b/${HASH}?name=doc.pdf)`,
      `\`![code.png](https://${HOST}/s/${SPACE}/b/${HASH})\``,
      `![evil.png](https://evil.example/s/${SPACE}/b/${HASH})`,
    ].join("\n");
    const parts = parseMessageParts(msg, HOST);
    assert.deepEqual(
      parts.filter((p) => p.kind !== "text"),
      [
        { kind: "image", name: "my pic.jpg", spaceId: SPACE, hash: HASH, width: 640, height: 480 },
        { kind: "file", name: "doc.pdf", spaceId: SPACE, hash: HASH },
      ],
    );
    assert.ok(parts.some((p) => p.kind === "text" && p.text.includes("code.png")));
    assert.ok(parts.some((p) => p.kind === "text" && p.text.includes("evil.example")));
  });

  test("safeAssetPath, liveAssets, spaceBadge and formatBytes", () => {
    assert.equal(safeAssetPath("../a/b.png", "image/png", 1), "..-a-b.png");
    assert.equal(safeAssetPath("..", "image/png", 42), "upload-42.png");
    assert.equal(safeAssetPath("", "image/jpeg", 7), "upload-7.jpg");
    assert.deepEqual(
      liveAssets([
        { id: "2", path: "z.md" },
        { id: "3", path: "trash.md", state: "deleted" },
        { id: "1", path: "a/notes.md" },
      ]).map((a) => a.id),
      ["1", "2"],
    );
    assert.equal(spaceBadge({ visibility: "private", kind: "shared" }), "Private");
    assert.equal(spaceBadge({ kind: "direct" }), "DM");
    assert.equal(spaceBadge({ visibility: "open", kind: "shared" }), "");
    assert.equal(formatBytes(500), "500 B");
    assert.equal(formatBytes(2048), "2.0 KB");
  });

  test("files rules: no innerHTML, no inline script, hidden until opened, 44px targets, phone pickers, still 5 tabs", () => {
    const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
    for (const f of ["../harbor-app/files.js", "../harbor-app/chat.js"]) {
      assert.doesNotMatch(read(f), /innerHTML|insertAdjacentHTML|document\.write/, f);
    }
    assert.doesNotMatch(read("../harbor-app/app.js"), /\.innerHTML\s*=|insertAdjacentHTML|document\.write/);
    const html = read("../harbor-app/index.html");
    assert.doesNotMatch(html, /<script>(?!<\/script>)/);
    assert.equal((html.match(/data-tab="/g) || []).length, 5);
    assert.match(html, /id="chat-file-camera"[^>]*accept="image\/\*"[^>]*capture="environment"/);
    assert.match(html, /id="chat-file-photo"[^>]*accept="image\/\*"[^>]*multiple/);
    assert.match(html, /id="chat-file-any"[^>]*type="file"/);
    const pane = html.slice(html.indexOf('id="chat"'), html.indexOf('id="gate"'));
    assert.doesNotMatch(pane, /<button[^>]*>\s*(approve|✅)/i);
    const css = read("../harbor-app/app.css");
    assert.doesNotMatch(css, /#files\.screen\{/, "an id rule would beat .screen[hidden]");
    for (const sel of [".msg-img-link", ".msg-file", ".file-row"]) assert.match(css, new RegExp(`${sel.replace(".", "\\.")}\\{[^}]*min-height:44px`), sel);
  });

  test("a very long reply is cut, never the file link after it", () => {
    const blob = { hash: HASH, size: 5, mime: "application/pdf" };
    const body = composeMessage("x".repeat(70_000), [], [{ status: "done", name: "a.pdf", blob }], HOST, SPACE);
    assert.ok(body.length <= 65_536);
    assert.ok(body.endsWith(attachmentMarkdown(HOST, SPACE, blob, "a.pdf")));
  });
  test("a hidden image or Download button stays hidden", () => {
    assert.match(readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8"), /\.msg-img\[hidden\],\.btn-ghost\[hidden\]\{display:none\}/, "their display rules would beat [hidden]");
  });
});

import { engineOf, pullLinks, visible as visibleMsgs } from "../harbor-app/chat.js";

describe("Harbor project chat (runway 54)", () => {
  test("engine comes from the member record, never the text", () => {
    assert.equal(engineOf({ id: "a", displayName: "Gemini Agent", agentKind: "mcp" }), "gemini");
    assert.equal(engineOf({ id: "b", displayName: "Claude", ownerId: "u1" }), "claude");
    assert.equal(engineOf({ id: "c", displayName: "Grok Bot", agentKind: "http" }), "grok");
    assert.equal(engineOf({ id: "d", displayName: "Antigravity", agentKind: "x" }), "antigravity");
    assert.equal(engineOf({ id: "e", displayName: "LLD Agent", agentKind: "x" }), "agent");
    assert.equal(engineOf({ id: "h", displayName: "Chief of Staff - Grok", agentKind: "claude-code" }), "grok", "the seat's name wins over its connector");
    assert.equal(engineOf({ id: "i", displayName: "Helper", agentKind: "gemini-cli" }), "gemini");
    assert.equal(engineOf({ id: "f", displayName: "Claude fan" }), null, "a person named Claude is not an engine");
    assert.equal(engineOf(null), null);
  });
  test("pull request links are found once each, github.com only", () => {
    const t = "PR https://github.com/o/r/pull/12 and again https://github.com/o/r/pull/12 plus https://evil.com/o/r/pull/3 and https://github.com/a/b/pull/7.";
    assert.deepEqual(pullLinks(t).map((p) => `${p.repo}#${p.number}`), ["o/r#12", "a/b#7"]);
    assert.deepEqual(pullLinks(null), []);
  });
  test("three engines and one file preview render from the thread data", () => {
    const thread = { root: { id: "1", body: "plan", author: { memberId: "g" } }, messages: [
      { id: "2", body: "progress", author: { memberId: "c" } },
      { id: "3", body: "PR https://github.com/o/r/pull/9", author: { memberId: "k" } },
      { id: "4", body: "![shot.png](https://x/v1/spaces/s/blobs/h)", author: { memberId: "g" } },
    ] };
    const members = [{ id: "g", displayName: "Gemini", agentKind: "a" }, { id: "c", displayName: "Claude", agentKind: "a" }, { id: "k", displayName: "Grok", agentKind: "a" }];
    const engines = new Set(visibleMsgs(thread).map((m) => engineOf(members.find((x) => x.id === m.author.memberId))));
    assert.deepEqual([...engines].sort(), ["claude", "gemini", "grok"]);
    assert.equal(pullLinks(thread.messages[1].body).length, 1);
  });
});

import { STATION_STAGES, stationModel, stationLabel, renderStation } from "../harbor-app/station.js";

function fakeDom() {
  const make = (tag, ns = null) => ({
    tag, ns, attrs: {}, children: [], textContent: "", className: "", hidden: false, href: "", target: "", rel: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
  });
  const byId = new Map(["station-map", "station-state", "station-crew", "station-note"].map((id) => [id, make("div")]));
  return {
    byId,
    doc: {
      getElementById: (id) => byId.get(id) ?? null,
      createElement: (tag) => make(tag),
      createElementNS: (ns, tag) => make(tag, ns),
    },
  };
}

describe("Station-lite map (T14, runway 34)", () => {
  test("stage counts and lane totals match the Builds board at the same moment", () => {
    const bridge = {
      lanes: { engine: 2, ui: 0, limit: 2 },
      review: { open: 1, mergedToday: 1 },
      builds: {
        onDeck: [{ id: "H-1", lane: "ui" }],
        building: [
          { id: "H-2", lane: "engine", failed: { after: "0s" }, blocked: { reason: "blocked" } },
          { id: "H-3", lane: "engine", blocked: { reason: "no_pr" } },
        ],
        review: [{ id: "H-4", lane: "engine" }],
        shipped: [{ id: "H-5", lane: "engine" }, { id: "H-6", lane: null }],
      },
      seats: {
        line: "Gemini: not connected — no answer since 2026-12-23 14:00Z (asked about #168).",
        seats: [
          { id: "grok", ok: true, since: null, line: "Grok: last post 2026-12-24 14:00Z." },
          { id: "gemini", ok: false, since: "2026-12-23T14:00:00Z", line: "Gemini: not connected — no answer since 2026-12-23 14:00Z (asked about #168)." },
        ],
      },
      engines: [
        { id: "i1", glyph: "🛠", text: "Claude is building", link: "https://github.com/connordmcneely96/harbor-edge/issues/164" },
        { id: "i2", glyph: "⏸", text: "Claude waits for you: pick lane", link: "javascript:alert(1)" },
      ],
    };
    const m = stationModel(bridge);
    assert.deepEqual(m.stages.map((s) => s.key), COLS);
    assert.deepEqual(m.stages.map((s) => s.count), COLS.map((c) => bridge.builds[c].length));
    assert.equal(m.total, 6);
    assert.equal(m.stages[1].failed, 1);
    assert.equal(m.stages[1].blocked, 1);
    for (let i = 0; i < COLS.length; i++) {
      assert.equal(m.lanes.reduce((sum, l) => sum + l.cells[i].count, 0), bridge.builds[COLS[i]].length);
    }
    assert.deepEqual(m.lanes.map((l) => l.key), ["engine", "ui", "other"]);
    assert.deepEqual(m.lanes[0].cells[1].pips, ["fail", "blocked"]);
    assert.deepEqual(m.crew.map((c) => [c.id, c.state, c.status]), [
      ["grok", "online", "ONLINE"],
      ["gemini", "quiet", "QUIET"],
      ["claude", "waiting", "1 WAITING"],
    ]);
    assert.equal(m.note, bridge.seats.line);
    assert.equal(m.links.filter((x) => x.text?.includes("Gemini")).length, 0, "quiet seat line is not duplicated");
    assert.equal(m.links[0].link, "https://github.com/connordmcneely96/harbor-edge/issues/164");
    assert.equal(m.links[1].link, null, "non-https engine link is dropped");
    assert.match(stationLabel(m), /On deck 1, Building 2, Review 1, Shipped 2/);
  });

  test("empty lanes stay empty, missing builds stay unknown, and nothing is invented", () => {
    const empty = stationModel({
      lanes: { engine: 0, ui: 0, limit: 2 },
      review: { open: null, mergedToday: 0 },
      builds: { onDeck: [], building: [], review: [], shipped: [] },
    });
    assert.deepEqual(empty.lanes.map((l) => [l.key, l.empty, l.slotText]), [
      ["engine", true, "0/2 · empty"],
      ["ui", true, "0/2 · empty"],
    ]);
    assert.deepEqual(empty.stages.map((s) => s.count), [0, 0, 0, 0]);
    assert.equal(empty.stages[2].blind, true);
    assert.deepEqual(empty.crew, []);
    assert.match(empty.note, /Pull requests: Read/);

    const unknown = stationModel({});
    assert.deepEqual(unknown.stages.map((s) => s.count), [null, null, null, null]);
    assert.equal(unknown.total, null);
    assert.equal(unknown.hasBuilds, false);
    assert.match(unknown.note, /Update Harbor/);
  });

  test("renderStation writes crisp SVG via createElementNS with matching counts and honors paused/stale", () => {
    const { doc, byId } = fakeDom();
    const prev = globalThis.document;
    globalThis.document = doc;
    try {
      const m = renderStation({
        paused: { by: "Connor", at: "2026-12-24T12:00:00Z" },
        lanes: { engine: 1, ui: 0, limit: 2 },
        builds: { onDeck: [], building: [{ id: "H-9", lane: "engine" }], review: [], shipped: [{ id: "H-8", lane: "engine" }, { id: "H-7", lane: "engine" }] },
        seats: { seats: [{ id: "grok", ok: true, line: "Grok: nothing asked yet." }] },
      }, { stale: false });
      assert.equal(byId.get("station-state").textContent, "Paused");
      const svg = byId.get("station-map").children[0];
      assert.equal(svg.tag, "svg");
      assert.equal(svg.ns, "http://www.w3.org/2000/svg");
      assert.equal(svg.attrs.role, "img");
      assert.equal(svg.attrs["aria-label"], stationLabel(m));
      const nums = svg.children
        .filter((n) => n.tag === "g" && String(n.attrs.class).startsWith("st-col"))
        .slice(0, STATION_STAGES.length)
        .map((g) => g.children.find((c) => c.attrs?.class === "st-num")?.textContent);
      assert.deepEqual(nums, ["0", "1", "0", "2"]);
      assert.equal(byId.get("station-crew").hidden, true);
      assert.equal(byId.get("station-note").hidden, true);

      renderStation({ builds: { onDeck: [], building: [], review: [], shipped: [] } }, { stale: true });
      assert.equal(byId.get("station-state").textContent, "Offline");
    } finally {
      globalThis.document = prev;
    }
  });

  test("station rules: no innerHTML, no inline script, still 5 tabs, reduced motion stops live pulse", () => {
    const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
    assert.doesNotMatch(read("../harbor-app/station.js"), /innerHTML|insertAdjacentHTML|document\.write/);
    const html = read("../harbor-app/index.html");
    assert.doesNotMatch(html, /<script>(?!<\/script>)/);
    assert.equal((html.match(/data-tab="/g) || []).length, 5);
    assert.match(html, /id="station-map"/);
    const css = read("../harbor-app/app.css");
    const reduced = css.slice(css.lastIndexOf("@media (prefers-reduced-motion:reduce)"));
    assert.match(reduced, /\.station-live,\.talk\.rec svg\{animation:none\}/);
    assert.doesNotMatch(css, /#station[^{]*\{/);
  });
});

describe("Tool catalog screen (255)", () => {
  const e = (kind, name, extra = {}) => ({ kind, name, maker: "m", description: "d", can: "c", pays: "p", license: "l", state: { label: "Listed" }, ...extra });
  test("grouped by kind in a fixed order, and the search box narrows by name or maker", () => {
    const all = [e("agent", "Claude"), e("skill", "harbor-ship"), e("mcp", "grokbot", { maker: "Served from mcp.grokbot.dev" })];
    assert.deepEqual(groupEntries(all, "").map((g) => g.kind), ["mcp", "skill", "agent"]);
    assert.deepEqual(groupEntries(all, "GROKBOT").flatMap((g) => g.entries.map((x) => x.name)), ["grokbot"]);
    assert.deepEqual(groupEntries(all, "zzz"), []);
  });
  test("opens from the Agents tab: no new tab, a 44px link, a 44px search box", () => {
    const html = readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8");
    assert.equal((html.match(/data-tab="/g) || []).length, 5);
    assert.doesNotMatch(html, /data-tab="catalog"/);
    const css = readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8");
    assert.match(html, /<a class="app-link" href="#\/catalog">/); // a row on the Agents screen since 302
    assert.match(css, /\.app-link\{[^}]*min-height:60px/);
    assert.match(css, /\.catalog-search\{[^}]*min-height:44px/);
  });
  test("switches: big tap targets, a busy state, one send at a time, POST with JSON, MCP servers only", () => {
    const css = readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8");
    assert.match(css, /\.catalog-btn\{[^}]*min-height:48px/);
    assert.match(css, /\.catalog-btn:disabled/);
    const js = readFileSync(new URL("../harbor-app/catalog.js", import.meta.url), "utf8");
    assert.match(js, /if \(busy\) return/);
    assert.match(js, /aria-busy/);
    assert.match(js, /method: "POST"/);
    assert.match(js, /"content-type": "application\/json"/);
    assert.match(js, /e\.kind === "mcp" && e\.switch/);
    assert.match(js, /on\.hidden = !shown/);
    assert.match(js, /off\.hidden = !e\.on/);
  });
});

describe("DESIGN.md holds on every screen (295)", () => {
  const css = readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  test("no HTML text under 12px, and fields are 16px so the phone doesn't zoom", () => {
    const small = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel, body]) => !/^\s*\.st-/.test(sel) && [...body.matchAll(/(?<![\w-])(?:font|font-size):[^;]*?(\d*\.?\d+)rem/g)].some((m) => Number(m[1]) * 16 < 12)).map((m) => m[1].trim());
    assert.deepEqual(small, []);
    for (const sel of [".dock input", ".chat-form textarea", ".catalog-search"]) assert.match(css, new RegExp(`${sel.replace(".", "\\.")}\\{[^}]*(?:font|font-size):[^;}]*?(?<![.\\d])1rem`), sel);
  });
  test("text follows the phone's size setting (308): no text size in pixels, and nothing sets the root in pixels", () => {
    const px = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /(?<![\w-])font(?:-size)?:[^;]*\dpx/.test(body)).map((m) => m[1].trim());
    assert.deepEqual(px, []); assert.match(readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8"), /<meta name="text-scale" content="scale">/);
  });
  test("hover only where there is a mouse; no coloured bar down one side; blur on the tab bar alone", () => {
    const touch = css.replace(/@media \(hover:hover\) and \(pointer:fine\)\{(?:[^{}]*\{[^{}]*\})*\}/g, "");
    assert.doesNotMatch(touch, /:hover/);
    assert.doesNotMatch(css, /border-left(-color|-width)?:/);
    assert.deepEqual([...css.matchAll(/([^{}]+)\{[^{}]*[^-]backdrop-filter/g)].map((m) => m[1].trim()), [".tabs"]);
  });
});

// Runway 296: the installed app.
import { mkdirSync as mk296, writeFileSync as wf296, readdirSync as rd296 } from "node:fs";
import { serviceWorker } from "../web-theme/apply.mjs";
import { direction } from "../harbor-app/app.js";
import { closesOn } from "../harbor-app/sheet.js";
import { findAll } from "../harbor-app/find.js";
import { mayReload, mayReloadAway } from "../harbor-app/pwa.js";

describe("the installed app (runway 296)", () => {
  const read = (p) => readFileSync(new URL(`../harbor-app/${p}`, import.meta.url), "utf8");
  const files = (sw) => JSON.parse(sw.match(/const FILES = (\[.*\]);/)[1]);

  test("the offline set is every file the page needs, and each one is really there", () => {
    const dist = mkdtempSync(join(tmpdir(), "sw-"));
    installApp(dist, { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team" });
    const list = files(readFileSync(join(dist, "harbor", "sw.js"), "utf8"));
    for (const f of rd296(join(dist, "harbor")).filter((f) => /\.(js|css|woff2)$/.test(f) && f !== "sw.js")) assert.ok(list.includes(`/harbor/${f}`), f);
    for (const f of list.filter((f) => f.startsWith("/harbor/") && f !== "/harbor/")) assert.ok(existsSync(join(dist, f)), f);
    assert.ok(list.includes("/harbor/"));
  });
  test("the build name changes with the files and only then; a worker without its lines fails loudly", () => {
    const dir = mkdtempSync(join(tmpdir(), "sw-")); mk296(dir, { recursive: true });
    wf296(join(dir, "index.html"), "a"); wf296(join(dir, "app.js"), "1");
    const name = () => serviceWorker(dir, read("sw.js")).match(/BUILD = "(\w+)"/)[1];
    const one = name(); assert.equal(name(), one);
    wf296(join(dir, "app.js"), "2"); assert.notEqual(name(), one);
    assert.throws(() => serviceWorker(dir, "nothing here"), /build lines/);
  });
  test("team data never enters the worker's store: own origin and listed files only", () => {
    const sw = read("sw.js");
    assert.match(sw, /url\.origin !== self\.location\.origin\) return/);
    assert.match(sw, /if \(!FILES\.includes\(path\)\) return/);
    assert.doesNotMatch(sw, /\.put\(/, "nothing is stored outside install");
  });
  test("manifest: Android's icons exist, and each shortcut opens a screen the app has", () => {
    const m = JSON.parse(read("manifest.webmanifest"));
    assert.equal(m.id, "/harbor/");
    for (const want of ["192x192", "512x512"]) assert.ok(m.icons.some((i) => i.sizes === want && i.purpose === "any"), want);
    assert.ok(m.icons.some((i) => i.purpose === "maskable"));
    for (const i of [...m.icons, ...m.shortcuts.flatMap((s) => s.icons)].filter((i) => i.src.startsWith("/harbor/"))) assert.ok(existsSync(new URL(`../harbor-app/${i.src.slice(8)}`, import.meta.url)), i.src);
    const html = read("index.html");
    for (const s of m.shortcuts) assert.ok(s.url === "/harbor/?new=1" ? html.includes("data-new") : html.includes(`href="${s.url.replace("/harbor/", "")}"`), s.url);
  });
  test("no request to another company for fonts or code", () => {
    for (const t of [read("app.css"), read("index.html"), readFileSync(new URL("../web-theme/harbor-theme.css", import.meta.url), "utf8")]) assert.doesNotMatch(t, /googleapis|gstatic|cdn/);
    assert.match(read("fonts-license.txt"), /SIL Open Font License/i);
  });
  test("a new version never reloads under someone's hands", () => {
    const calm = { sinceOpen: 2000, sheetOpen: false, typed: false, touched: false };
    assert.equal(mayReload(calm), true);
    for (const x of [{ sinceOpen: 9000 }, { sheetOpen: true }, { typed: true }, { touched: true }]) assert.equal(mayReload({ ...calm, ...x }), false);
  });
  test("put away with nothing half done, the app takes the waiting new version", () => {
    assert.equal(mayReloadAway({ sheetOpen: false, typed: false }), true);
    for (const x of [{ sheetOpen: true }, { typed: true }]) assert.equal(mayReloadAway({ sheetOpen: false, typed: false, ...x }), false);
    assert.match(read("pwa.js"), /reg\.waiting && reg\.active && mayReloadAway\(/);
  });
  test("screens slide the way you go", () => {
    assert.equal(direction("#/bridge", "#/builds"), "forward");
    assert.equal(direction("#/sprints", "#/builds"), "back");
    assert.equal(direction("", "#/bridge"), null);
    assert.equal(direction("#/spaces", "#/r/lld-team/x"), "forward");
    assert.equal(direction("#/spaces", "#/space/a"), "forward"); assert.equal(direction("#/chat/a/b", "#/space/a"), "back"); assert.equal(direction("#/chat/a/b", "#/chat/a/c"), null);
  });
  test("the sheet closes on a long pull or a flick, not on a nudge", () => {
    assert.equal(closesOn(20, 30, 600), false); assert.equal(closesOn(60, 900, 600), false);
    assert.equal(closesOn(60, 60, 600), true); assert.equal(closesOn(170, 2000, 600), true); assert.equal(closesOn(-80, 40, 600), false);
  });
  test("find: a bare number is that sprint first, every word must match, and only safe links come out", () => {
    const sprints = { groups: [["harbor", "Harbor MVP"], ["master", "Master plan"]], sprints: [{ id: "129", group: "master", title: "x", section: "" }, { id: "29", group: "harbor", title: "Orbit map", section: "Go live" }] };
    const bridge = { apps: [{ name: "Orbit", url: "https://o.example" }, { name: "Orbit bad", url: "javascript:1" }], decide: [{ id: "H-1", title: "Orbit card", kind: "spec", link: "/lld-team/s/1" }] };
    assert.deepEqual(findAll("29", { sprints }).map((r) => [r.id, r.kind]), [["29", "Harbor MVP"], ["129", "Master plan"]]);
    assert.deepEqual(findAll("orbit", { bridge, sprints }).map((r) => r.title), ["Orbit", "Orbit card", "Orbit map"]);
    assert.equal(findAll("orbit nothing", { bridge, sprints }).length, 0);
    assert.ok(findAll("").every((r) => r.kind === "Screen"));
    assert.ok(findAll("e", { sprints: { groups: [], sprints: Array.from({ length: 900 }, (_, i) => ({ id: `${i}`, title: "e", section: "" })) } }).length <= 30);
  });
});

// Runway 297: the harbor picture says only what the numbers say.
import { dawn, heroWords, horizon, needsYou, sceneState, skyColour, tideView, waterline } from "../harbor-app/scene.js";

describe("the harbor at the top of the Bridge (runway 297)", () => {
  const d = (x = {}) => ({ queue: { cards: 0, specs: 0 }, builds: { failed: 0, blocked: 0 }, building: [], ...x });
  const words = (x) => { const w = heroWords(d(x)); return [w.head, w.sub, w.go?.to ?? null]; };

  test("the headline counts what waits on a person, and its button goes there", () => {
    assert.deepEqual(words({ queue: { cards: 7, specs: 1 }, builds: { failed: 0, blocked: 1 } }), ["9 need you", "1 build stopped, 1 spec to approve, 7 cards to decide.", "decide"]);
    assert.deepEqual(words({ builds: { failed: 1, blocked: 0 } }), ["1 needs you", "1 build failed.", "#/builds"]);
    assert.deepEqual(words({ building: [{}] }), ["All clear", "Nothing needs you. 1 build under way.", null]);
    assert.deepEqual(words({ paused: true }), ["Paused", "Nothing new starts until someone resumes Harbor.", null]);
    assert.match(words({ paused: true, queue: { cards: 2, specs: 0 } })[1], /Harbor is paused/);
  });
  test("unknown is never all clear", () => {
    assert.equal(heroWords(null).head, "Harbor");
    assert.equal(heroWords({ builds: {} }).head, "Can’t see the queue");
  });
  test("the beacon, the boats and the water follow the numbers", () => {
    const p = { groups: [{ key: "harbor", done: 3, built: 1, total: 8 }] };
    assert.deepEqual(sceneState(d({ queue: { cards: 1, specs: 0 }, building: [{}, { failed: {} }, { blocked: {} }] }), p), { tide: 0.5, lit: true, boats: 1 });
    assert.deepEqual(sceneState(d(), null), { tide: null, lit: false, boats: 0 });
    assert.equal(sceneState(d({ building: Array(9).fill({}) }), p).boats, 3);
    assert.equal(needsYou(null).total, 0);
    assert.ok(waterline(0) < waterline(0.5) && waterline(1) === waterline(2));
  });
  test("the horizon has a light for every minute of the day, with no jump at midnight", () => {
    for (let h = 0; h < 24; h += 0.25) for (const v of horizon(h)) assert.ok(v >= 0 && v <= 0.7, `${h}`);
    assert.deepEqual(horizon(0), horizon(23.999).map((v) => Math.round(v * 1e6) / 1e6));
  });
  test("the sky's colour follows progress, and an unknown progress claims nothing", () => {
    const far = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));
    for (let p = 0; p <= 1; p += 0.01) for (const v of dawn(p)) assert.ok(v >= 0 && v <= 1, `${p}`);
    for (let p = 0; p < 0.96; p += 0.05) assert.ok(far(dawn(p), dawn(p + 0.05)) > 0.03, `five per cent must show at ${p}`);
    assert.deepEqual(dawn(7), dawn(1)); assert.deepEqual(dawn(NaN), dawn(0));
    assert.ok(far(skyColour(0.5, 0), skyColour(0.5, 12)) < far(skyColour(0.25, 12), skyColour(0.75, 12)), "the clock must not hide the progress");
    assert.deepEqual(skyColour(null, 9), horizon(9));
  });
  test("it rests, stops off screen, and is hidden from screen readers because the words say it", () => {
    const js = readFileSync(new URL("../harbor-app/scene.js", import.meta.url), "utf8"), html = readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8");
    assert.match(js, /IntersectionObserver/); assert.match(js, /LIVE_MS/); assert.match(js, /if \(still\) return draw\(\)/);
    assert.match(html, /<canvas[^>]*aria-hidden="true"/);
  });
});

describe("Builds board stage labels and blocked questions (runway 90, part 2)", () => {
  test("review cards show the real stage label as text beside the colour, and broken stages say stage unknown", () => {
    const base = { id: "H-1", lane: "engine", repo: "o/harbor-edge", pull: { pr: 42, checks: "success" } };
    for (const label of ["Working", "Watching 1/3", "Watching 2/3", "Ready for review"]) {
      assert.ok(buildMeta({ ...base, stage: { kind: "watching", label } }, "review").includes(label));
    }
    const broken = buildMeta({ ...base, stage: { kind: "unknown", label: "stage unknown" } }, "review");
    assert.ok(broken.includes("stage unknown"));
    assert.ok(!broken.includes("Working"));
    const unlabeled = buildMeta({ ...base, stage: { kind: "working" } }, "review");
    assert.ok(unlabeled.includes("stage unknown"));
    assert.ok(!unlabeled.includes("Working"));
    const done = buildMeta({ ...base, stage: { kind: "done", label: "Done", mergedBy: "connor" } }, "shipped");
    assert.ok(done.includes("merged by connor"));
    // Missing stage falls back to what the board shows today.
    assert.deepEqual(buildMeta(base, "review").filter(Boolean), ["H-1", "engine lane", "harbor-edge", "PR #42", "✓ checks"]);
    const js = readFileSync(new URL("../harbor-app/app.js", import.meta.url), "utf8");
    assert.match(js, /tag:\s*f \? "Failed" : bk \? "Needs you" : st \? st\.label : x\.priority \|\| "Card"/);
    assert.match(js, /label: "stage unknown"/);
  });

  test("blocked cards show the builder's question (clipped to 200 chars), No question written, or private notice", () => {
    const base = { id: "H-2", lane: "engine", repo: "o/harbor-edge" };
    assert.ok(buildMeta({ ...base, blocked: { reason: "blocked", question: "Which repo?" } }, "building").includes("Which repo?"));
    const longQ = "q".repeat(250);
    const longMeta = buildMeta({ ...base, blocked: { reason: "blocked", question: longQ } }, "building").filter(Boolean);
    assert.ok(longMeta.includes("q".repeat(200)));
    assert.ok(!longMeta.some((p) => p.length > 200));
    assert.ok(buildMeta({ ...base, blocked: { reason: "blocked", question: null } }, "building").includes("No question written"));
    assert.ok(buildMeta({ ...base, blocked: { reason: "blocked", question: "   " } }, "building").includes("No question written"));
    const privMeta = buildMeta({ ...base, blocked: { reason: "blocked", private: true, question: "should not appear" } }, "building");
    assert.ok(privMeta.includes("builder stopped: blocked · open its Space"));
    assert.ok(!privMeta.some((p) => p.includes("should not appear")));
    const reviewBlocked = buildMeta({ ...base, pull: { pr: 7 }, stage: { kind: "blocked", label: "Blocked", question: null } }, "review");
    assert.ok(reviewBlocked.includes("Blocked"));
    assert.ok(reviewBlocked.includes("No question written"));
  });
});

test("signed out: what this browser kept is removed and nothing stays readable; the deck's Back and Next stop at the ends", () => {
  const js = readFileSync("harbor-app/app.js", "utf8"), css = readFileSync("harbor-app/app.css", "utf8"), deck = readFileSync("harbor-app/deck.js", "utf8");
  assert.match(js, /status === 401\) \{ await signedOut\(\);/);
  assert.match(js, /for \(const k of \[STORE, PROGRESS\]\) try \{ localStorage\.removeItem\(k\)/);
  assert.match(css, /\.signed-out :is\(\.screen,\.tabs\)\{visibility:hidden\}/);
  assert.match(deck, /prev\.disabled = i <= 0; next\.disabled = i >= items\.length - 1/);
});

describe("Bridge agentRows (#328)", () => {
  test("waiting (⏸) before working (🛠), thread link preferred over GitHub, no link stays plain text", () => {
    const rows = agentRows({
      engines: [
        { id: "w1", state: "working", glyph: "🛠", text: "Claude is building", link: "https://github.com/o/r/issues/1" },
        { id: "q1", state: "waiting", glyph: "⏸", text: "Grok waits for you: Approve?", thread: "/lld/s/team/t/root1", issueUrl: "https://github.com/o/r/issues/2" },
        { id: "q2", state: "waiting", glyph: "⏸", text: "Antigravity waits for you: No question written", link: "https://github.com/o/r/issues/3" },
        { id: "q3", state: "waiting", glyph: "⏸", text: "Claude waits for you: No question written", link: null },
        { id: "q4", state: "waiting", glyph: "⏸", text: "Bad link", link: "javascript:alert(1)" },
      ],
    });
    assert.deepEqual(rows.map((r) => [r.glyph, r.kind, r.href]), [
      ["⏸", "waiting", "#/chat/team/root1"],
      ["⏸", "waiting", "https://github.com/o/r/issues/3"],
      ["⏸", "waiting", null],
      ["⏸", "waiting", null],
      ["🛠", "working", "https://github.com/o/r/issues/1"],
    ]);
  });

  test("eleven jobs show ten and 'and 1 more'; empty record shows nothing; read failure says 'Agents: could not read'", () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ id: `j${i}`, state: "working", glyph: "🛠", text: `Claude is building`, link: null }));
    const withMore = agentRows({ engines: ten, enginesMore: 1 });
    assert.equal(withMore.length, 11);
    assert.equal(withMore[10].title, "and 1 more");
    assert.equal(withMore[10].href, null);

    assert.deepEqual(agentRows({ engines: [] }), []);
    assert.deepEqual(agentRows({}), []);

    const err = agentRows({ engines: [], enginesError: "Agents: could not read" });
    assert.deepEqual(err.map((r) => [r.kind, r.title, r.href]), [["error", "Agents: could not read", null]]);
    const nullErr = agentRows({ engines: null });
    assert.deepEqual(nullErr.map((r) => [r.kind, r.title, r.href]), [["error", "Agents: could not read", null]]);
  });
});

describe("tideView (runway 32)", () => {
  const ok = { title: "A", proof: "https://github.com/o/r/pull/1", at: 2 };
  test("newest flag, voyage line; no proof or non-https is not shown; not known shows nothing", () => {
    const v = tideView({ tide: { state: "known" }, lines: { voyage: "A: 1 of 2 live" }, flags: [{ title: "Old", proof: "https://x.io/1", at: 1 }, ok, { title: "B", proof: "javascript:alert(1)", at: 9 }, { title: "C", at: 9 }, { title: "D", proof: "http://x.io", at: 9 }] });
    assert.equal(v.flag.title, "A"); assert.equal(v.flags.length, 2); assert.equal(v.voyage, "A: 1 of 2 live"); assert.equal(v.calm, false);
    for (const bad of [null, undefined, 5, "x", { flags: "x" }, { flags: [null, 1] }]) assert.deepEqual(tideView(bad), { voyage: null, flag: null, calm: false, flags: [] });
    assert.deepEqual(tideView({ tide: { state: "not_known", value: null }, flags: null }), { voyage: null, flag: null, calm: false, flags: [] });
  });
  test("calm is said once, and not when a flag is shown", () => {
    assert.equal(tideView({ tide: { state: "calm", value: 0 }, flags: [] }).calm, true);
    assert.equal(tideView({ tide: { state: "calm" }, flags: [ok] }).calm, false);
  });
});

describe("One list of what waits (runway 181, part 2)", () => {
  const NOW = 1_000_000, line = (id, kind = "card") => ({ id, kind, what: id, why: "a choice about the product", yesDoes: "y", howToUndo: "u", placedBy: "age", sources: ["cards"] });
  test("the count is the number of lines, and 'at least' when a source could not be read", () => {
    const d = { waiting: { status: "ok", items: [line("H-1"), line("H-2", "spec")], unreadable: [], notOnRecord: [] } };
    assert.equal(waitingView(d, NOW).n, 2);
    assert.equal(waitingWord(waitingView(d, NOW)), "2");
    const part = { waiting: { ...d.waiting, unreadable: ["pull requests"] } };
    assert.equal(waitingWord(waitingView(part, NOW)), "at least 2");
    assert.equal(waitingView(part, NOW).lines.length, waitingView(part, NOW).n);
  });
  test("could not read is never zero; an old server (no list) stays on the old path", () => {
    const v = waitingView({ waiting: null }, NOW);
    assert.deepEqual([v.ok, v.legacy, v.n], [false, false, 0]);
    assert.equal(waitingWord(v), "could not read");
    assert.equal(waitingView({}, NOW).legacy, true);
    assert.equal(waitingView({ waiting: { items: "x" } }, NOW).ok, false);
  });
  test("a snoozed line stays out until it is due, and an odd id can't reach the object's own keys", () => {
    const d = { later: { "H-1": NOW + 1, constructor: NOW + 9 }, waiting: { items: [line("H-1"), line("H-2"), line("constructor")], unreadable: [] } };
    assert.deepEqual(waitingView(d, NOW).lines.map((x) => x.id), ["H-2"]);
    assert.deepEqual(waitingView(d, NOW + 1).lines.map((x) => x.id), ["H-1", "H-2"]);
  });
  test("the page never builds markup from the list", () => {
    const js = readFileSync(new URL("../harbor-app/app.js", import.meta.url), "utf8");
    assert.match(js, /waitingView\(d, Date\.now\(\)/);
    assert.doesNotMatch(js, /\.innerHTML\s*=/);
  });
});

test("review: quick buttons are drawn again once the people list is in, and a thread opened cold asks the Bridge once", () => {
  const js = readFileSync(new URL("../harbor-app/chat.js", import.meta.url), "utf8");
  assert.match(js, /await loadMembers\(\);\s*if \(mySeq === viewSeq && cur\) \{ heading\(\); drawChips\(\);/);
  assert.match(js, /lastBridge\(\) \?\? bridgeNow; if \(!b\) return void askBridge\(\)/);
  assert.match(js, /if \(bridgeAsked\) return;/);
});

test("loadout sheet words: not on record, could not read and a real set stay apart; grey parts say why; a costly one says a person decides", () => {
  assert.match(loadoutLines({ record: "not-on-record" })[0].text, /^Not on record/);
  assert.equal(loadoutLines({ record: "not-on-record" }).find((l) => l.label === "Who pays").text, "not on record");
  assert.match(loadoutLines({ record: "could-not-read" })[0].text, /could not read/);
  assert.match(loadoutLines(undefined)[0].text, /could not read/);
  const part = { name: "M", statusText: "Ready", payerText: "an API key" };
  const set = loadoutLines({ record: "on-record", model: part, harness: null, skills: [], tools: [part], pays: "an API key" });
  assert.deepEqual(set.map((l) => l.label), ["Model", "Runtime", "Skills", "Tools", "Who pays"]);
  assert.equal(set[1].text, "not on record");
  assert.equal(set[2].text, "none");
  const grey = partLine({ ...part, pickable: false, reason: "needs set-up first" });
  assert.ok(grey.grey && /Not available: needs set-up first/.test(grey.text));
  assert.match(partLine({ ...part, pickable: true, needsPerson: true }).text, /A person decides/);
  assert.equal(partLine({ ...part, pickable: true, needsPerson: false }).grey, false);
  assert.match(cardLines({ state: "refused", reasons: ["x"] }).join(" "), /Nothing changed/);
  assert.match(cardLines(null)[0], /Nothing changed/);
  const lines = cardLines({ state: "needs-person", reasons: ["a", "A person decides."], before: "Now: x", after: "After: y", pays: "Pays: a → b", undo: "To undo: z", note: "Nothing here changes anything yet." });
  assert.ok(lines.includes("Now: x") && lines.some((l) => /A person decides/.test(l)));
});

test("the crew tap opens the sheet but falls back to asking when the sheet throws", () => {
  const js = readFileSync(new URL("../harbor-app/agents.js", import.meta.url), "utf8");
  assert.match(js, /try \{ setupSheet\(id, name, then\); \} catch \{ then\(\); \}/);
  assert.doesNotMatch(js, /\.innerHTML\s*=/);
});

describe("pull screen: why a person must look (runway 153, part 2)", () => {
  const src = readFileSync(new URL("../harbor-app/pull.js", import.meta.url), "utf8");
  test("the line is one quiet hint, built with text, and a failure can't stop the screen", () => {
    assert.match(src, /try \{[^]*d\.needs[^]*catch/);
    assert.match(src, /Could not check whether this needs a person/);
    assert.match(src, /n === undefined \? null/); // an older server says nothing; "could not check" is its own answer
    assert.doesNotMatch(src, /needs[^\n]*innerHTML/);
  });
});

// Runway 310, part 2: the app's offline copy. The rules must be the same as src/offline-keep.ts, and the store must forget on sign-out.
{
const bare = (s) => s.replace(/\s+/g, "");
const T0 = Date.UTC(2027, 0, 10, 14, 5, 0);

/** A small stand-in for IndexedDB: same calls, same async shape, and a way to make it full or broken. */
function fakeIdb({ failWrites = false, failOpen = false } = {}) {
  const rows = new Map(), flags = { failWrites, failOpen };
  const later = (f) => queueMicrotask(f);
  const req = (f) => { const r = {}; later(() => { try { r.result = f(); r.onsuccess?.(); } catch (e) { r.error = e; r.onerror?.(); } }); return r; };
  const db = {
    transaction() {
      const tx = {}; let pending = 0, bad = null, closed = false;
      const settle = () => later(() => later(() => { if (closed || pending) return; closed = true; if (bad) { tx.error = bad; tx.onabort?.(); } else tx.oncomplete?.(); }));
      const op = (write, f) => { pending++; const r = {}; later(() => { try { if (write && flags.failWrites) throw new Error("QuotaExceededError"); r.result = f(); r.onsuccess?.(); } catch (e) { bad = e; } pending--; settle(); }); return r; };
      tx.objectStore = () => ({ get: (id) => op(false, () => rows.get(id)), getAll: () => op(false, () => [...rows.values()]), put: (row) => op(true, () => rows.set(row.id, structuredClone(row))), delete: (id) => op(true, () => rows.delete(id)), clear: () => op(true, () => rows.clear()) });
      settle(); return tx;
    },
    close() {},
  };
  return { rows, flags, open() { const r = {}; later(() => { if (flags.failOpen) { r.error = new Error("blocked"); r.onerror?.(); return; } r.result = db; r.onupgradeneeded?.(); r.onsuccess?.(); }); return r; } };
}
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const make = (idb, storage = store(), extra = {}) => ({ storage, o: offlineApp.createOffline({ idb, storage, now: () => T0, tz: () => "UTC", persist: async () => true, ...extra }) });
const entry = (id, over = {}) => ({ id, kind: "thread", owner: "me", private: false, data: { text: `words of ${id}` }, ...over });

describe("the copy of the rules", () => {
  test("proof: it is src/offline-keep.ts with its types taken out (spaces do not count)", () => {
    const ts = stripTypeScriptTypes(readFileSync(new URL("../src/offline-keep.ts", import.meta.url), "utf8"));
    const js = readFileSync(new URL("../harbor-app/offline.js", import.meta.url), "utf8");
    const a = js.indexOf("// ---- copy of src/offline-keep.ts ----") + "// ---- copy of src/offline-keep.ts ----".length, b = js.indexOf("// ---- end of the copy of src/offline-keep.ts ----");
    assert.ok(a > 40 && b > a, "markers found");
    assert.equal(bare(js.slice(a, b)), bare(ts));
  });
  test("it gives the same answers", () => {
    const item = (o = {}) => ({ id: "i", kind: "thread", owner: "me", private: false, size: 100, lastReadAt: T0 - 5e4, copiedAt: T0 - 6e4, ...o });
    const cases = [[], [item()], [item({ private: true, owner: "x" })], [item({ secret: true })], [item({ size: 9e9 })], [item({ copiedAt: T0 - 9 * 864e5 }), item({ id: "k", keepOffline: true, copiedAt: T0 - 9 * 864e5 })], [null, 3, item({ id: "" })], "nope"];
    for (const c of cases) for (const max of [0, 150, 1e6, NaN]) assert.deepEqual(offlineApp.plan("me", c, { maxBytes: max }, T0), offlineRules.plan("me", c, { maxBytes: max }, T0));
    for (const t of [T0, T0 - 6e4, T0 - 7.2e6, T0 - 9e7, T0 - 3e8, T0 + 1, null, NaN]) assert.equal(offlineApp.ageWords(t, T0, "UTC"), offlineRules.ageWords(t, T0, "UTC"));
    for (const k of ["read", "vote", "merge", "deploy", "spending", "sign-in", "settings", "", "fly", "toString"]) assert.deepEqual(offlineApp.mayAct(k), offlineRules.mayAct(k));
    const copies = [{ id: "a", keptFor: "me" }, { id: "b", keptFor: "you" }, { id: "c" }];
    assert.deepEqual(offlineApp.onSignOut(copies, "me"), offlineRules.onSignOut(copies, "me"));
    assert.equal(offlineApp.onSignOut(null, "me"), null);
  });
});

describe("the store", () => {
  test("keeps after a read, and reads back with its age", async () => {
    const { o } = make(fakeIdb());
    assert.equal(await o.enter("me"), true);
    assert.deepEqual(await o.keep([entry("thread:s/r")]), { kept: 1, dropped: 0 });
    const r = await o.read("thread:s/r");
    assert.equal(r.state, "saved"); assert.equal(r.age, "now"); assert.deepEqual(r.data, { text: "words of thread:s/r" });
  });
  test("three answers stay three: not saved, saved, could not read", async () => {
    const idb = fakeIdb(), { o } = make(idb); await o.enter("me");
    assert.equal((await o.read("nope")).state, "none");
    assert.equal((await o.list("thread")).rows.length, 0); // an empty list is saved-and-empty, not unreadable
    assert.equal((await o.list("thread")).state, "saved");
    idb.flags.failOpen = true;
    const broken = make(fakeIdb({ failOpen: true })).o; await broken.enter("me");
    assert.equal((await broken.read("x")).state, "unreadable");
    assert.equal((await broken.usage()).state, "unreadable");
    assert.equal(make(undefined).o.working, false);
  });
  test("another person's private card and a secret are never written", async () => {
    const { o, } = make(fakeIdb()); await o.enter("me");
    await o.keep([entry("a", { private: true, owner: "kurt" }), entry("b", { data: { text: "see https://x.example/mcp/k/abc123" } }), entry("c", { data: { text: "link ?key=zzz" } }), entry("d")]);
    assert.deepEqual((await o.list()).rows.map((r) => r.id), ["d"]);
  });
  test("20 MB at most: the rest waits, nothing is cut in half", async () => {
    const { o } = make(fakeIdb()); await o.enter("me");
    const big = (id) => entry(id, { data: { text: "x".repeat(9 * 1024 * 1024) } });
    await o.keep([big("a"), big("b"), big("c")]);
    assert.equal((await o.list()).rows.length, 2);
    const u = await o.usage(); assert.ok(u.bytes <= offlineApp.MAX_BYTES, String(u.bytes));
  });
  test("proof: sign-out leaves nothing of theirs in the database", async () => {
    const idb = fakeIdb(), { o, storage } = make(idb); await o.enter("me");
    await o.keep([entry("t1"), entry("t2", { kind: "map", private: false }), entry("w", { kind: "waiting" })]);
    await o.mark("t1", true);
    assert.ok(idb.rows.size === 3);
    idb.rows.set("stray", { id: "stray", keptFor: "other", kind: "thread", owner: "other", private: false, copiedAt: T0, size: 1, data: {} });
    idb.rows.set("nobody", { id: "nobody", kind: "thread", owner: "x", private: false, copiedAt: T0, size: 1, data: {} });
    assert.equal(await o.leave(), true);
    assert.equal(idb.rows.size, 0, "nothing is left");
    assert.equal(storage.getItem(offlineApp.WHO_KEY), null);
    assert.equal((await o.read("t1")).state, "unreadable"); // and nothing can be read until a person is known again
  });
  test("proof: a changed person's copies go before the new person can read anything", async () => {
    const idb = fakeIdb(), storage = store();
    const a = make(idb, storage).o; await a.enter("me"); await a.keep([entry("mine")]);
    const b = make(idb, storage).o; // the app restarts, and someone else is signed in
    assert.equal(await b.enter("you"), true);
    assert.equal(idb.rows.size, 0);
    assert.equal((await b.read("mine")).state, "none");
  });
  test("opened straight on a thread: what was read before the person was known is kept once they are, and dropped at sign-out (review)", async () => {
    const idb = fakeIdb(), { o } = make(idb);
    await o.keep([entry("early", { owner: null })]); assert.equal(idb.rows.size, 0, "nobody is known yet: nothing is written");
    await o.enter("me"); assert.equal((await o.read("early")).state, "saved");
    const other = fakeIdb(), p = make(other).o; await p.keep([entry("early", { owner: null })]); await p.leave(); await p.enter("you");
    assert.equal((await p.read("early")).state, "none"); assert.equal(other.rows.size, 0);
  });
  test("a copy that says nothing of whom it was for is not shown, and goes at the next start", async () => {
    const idb = fakeIdb(), storage = store(); storage.setItem(offlineApp.WHO_KEY, "me");
    idb.rows.set("old", { id: "old", kind: "thread", owner: "me", private: false, copiedAt: T0, size: 1, data: { text: "x" } });
    const { o } = make(idb, storage); await o.enter("me");
    assert.equal((await o.read("old")).state, "none");
  });
  test("two events at once run one after the other", async () => {
    const idb = fakeIdb(), { o } = make(idb); await o.enter("me");
    const all = await Promise.all([o.keep([entry("a")]), o.leave(), o.keep([entry("b")])]);
    assert.equal(all[1], true); assert.equal(all[2], null); // after sign-out, nothing is kept until a person enters again
    assert.equal(idb.rows.size, 0);
  });
  test("a full or broken database never throws", async () => {
    const idb = fakeIdb({ failWrites: true }), { o } = make(idb); await o.enter("me");
    assert.equal(await o.keep([entry("a")]), null);
    assert.equal(await o.mark("a"), false);
    assert.equal((await o.read("a")).state, "none");
    const bad = fakeIdb({ failWrites: true }), w = make(bad).o; await w.enter("me");
    bad.rows.set("x", { id: "x", keptFor: "me", kind: "thread", owner: "me", private: false, copiedAt: T0, size: 1, data: {} });
    assert.equal(await w.wipe(), false); // said out loud, not "done"
  });
  test("odd input: empty, no id, a name with odd characters", async () => {
    const { o } = make(fakeIdb()); await o.enter("me");
    assert.equal((await o.keep([])).kept, 0);
    assert.equal((await o.keep(null)).kept, 0);
    const id = "thread:s/é🌊 <b>\"'\\";
    await o.keep([entry(id), null, { id: "" }, { kind: "thread" }]);
    assert.equal((await o.read(id)).state, "saved");
    assert.equal(await o.enter(""), false); assert.equal(await o.enter(undefined), false);
  });
  test("asks the browser to keep the storage once, after the person marks something", async () => {
    let asked = 0; const { o } = make(fakeIdb(), store(), { persist: async () => { asked++; return false; } }); await o.enter("me");
    await o.keep([entry("a"), entry("b")]); assert.equal(asked, 0);
    await o.mark("a"); await o.mark("b"); assert.equal(asked, 1);
    const r = make(fakeIdb(), store(), { persist: async () => { throw new Error("no"); } }).o; await r.enter("me"); await r.keep([entry("a")]);
    assert.equal(await r.mark("a"), true); // refused is fine
  });
  test("a clock at the edge of the seven days", async () => {
    const idb = fakeIdb(), { o } = make(idb, store(), { now: () => T0 });
    await o.enter("me"); await o.keep([entry("a")]);
    idb.rows.get("a").copiedAt = T0 - 7 * 864e5; assert.equal((await o.keep([entry("z")])).dropped, 0);
    idb.rows.get("a").copiedAt = T0 - 7 * 864e5 - 1; assert.equal((await o.keep([entry("z")])).dropped, 1);
    assert.equal(idb.rows.has("a"), false);
  });
  test("greyOut: what mayAct refuses is disabled with its line, and comes back", () => {
    const mk = (act) => { const a = { dataset: { act }, disabled: false, cls: new Set(), attrs: {}, classList: { add: (c) => a.cls.add(c), remove: (c) => a.cls.delete(c) }, setAttribute: (k, v) => { a.attrs[k] = v; }, removeAttribute: (k) => { delete a.attrs[k]; } }; return a; };
    const merge = mk("merge"), vote = mk("vote"), root = { querySelectorAll: () => [merge, vote] };
    offlineApp.greyOut(root, true);
    assert.equal(merge.disabled, true); assert.equal(merge.title, "Merge needs a connection."); assert.equal(vote.disabled, false);
    offlineApp.greyOut(root, false);
    assert.equal(merge.disabled, false); assert.equal(merge.dataset.line, undefined);
  });
});

describe("the app's words", () => {
  test("no innerHTML, and the bottom bar stays at five", () => {
    for (const f of ["offline.js", "chat.js", "sprints.js", "settings.js", "app.js"]) assert.doesNotMatch(readFileSync(new URL(`../harbor-app/${f}`, import.meta.url), "utf8"), /\.innerHTML\s*=|insertAdjacentHTML/, f);
    const html = readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8");
    assert.equal((html.match(/<a [^>]*data-tab=/g) ?? []).length, 5);
    assert.match(html, /id="chat-keep"/); assert.doesNotMatch(html, /data-act="settings"/);
  });
});
}

// Hold to talk (runway 24): with a made-up microphone, a made-up route and a made-up button.
import { createTalk, addWords as addTalkWords, whyNot, lineFor, SAYS, MAX_BYTES as TALK_MAX } from "../harbor-app/talk.js";

function world({ reply, size = 10, media, clock = { t: 0 } } = {}) {
  const said = [], on = {}, calls = [], stopped = [];
  const btn = { classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, addEventListener(t, f) { on[t] = f; }, getBoundingClientRect: () => ({ left: 100, right: 144, top: 100, bottom: 144 }), setPointerCapture() {}, set innerHTML(_) {}, disabled: false, type: "" };
  globalThis.document = { createElement: () => btn };
  Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: { getUserMedia() {} } }, configurable: true });
  const area = { value: "", seen: [], focus() {}, dispatchEvent(e) { this.seen.push(e.type); } };
  class Rec { static isTypeSupported() { return true; } constructor() { this.state = "inactive"; this.mimeType = "audio/webm"; } start() { this.state = "recording"; } stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob([new Uint8Array(size)]) }); this.onstop?.(); } }
  const t = createTalk({ api: "https://api.test", area, say: (s) => said.push(s), env: { media: media ?? (async () => ({ getTracks: () => [{ stop: () => stopped.push(1) }] })), Recorder: Rec, now: () => clock.t,
    fetch: async (u, i) => { calls.push({ u, i }); if (reply === "offline") throw new TypeError("Failed to fetch"); return reply ?? { ok: true, status: 200, json: async () => ({ kind: "words", text: "approve H-123" }) }; } } });
  const down = async () => on.pointerdown({ button: 0, preventDefault() {}, pointerId: 1 }), up = () => on.pointerup({});
  const settle = () => new Promise((r) => setTimeout(r, 5));
  return { t, area, said, calls, stopped, on, clock, down, up, settle };
}

test("talk: hold, speak, let go: the words stand in the box after what was there, and nothing is sent", async () => {
  const w = world(); w.area.value = "Idea:";
  await w.down(); w.clock.t = 1000; w.up(); await w.settle();
  assert.equal(w.area.value, "Idea: approve H-123");
  assert.equal(w.calls.length, 1); assert.equal(w.calls[0].u, "https://api.test/api/v1/talk"); // only the talk route; no message, no approval
  assert.equal(w.stopped.length, 1); // the microphone is let go
});
test("talk: a tap starts, a second tap stops", async () => {
  const w = world();
  await w.down(); w.clock.t = 100; w.up(); assert.equal(w.calls.length, 0); // still listening
  w.clock.t = 2000; await w.down(); w.up(); await w.settle();
  assert.equal(w.calls.length, 1); assert.equal(w.area.value, "approve H-123");
});
test("talk: sliding away while holding cancels and sends nothing", async () => {
  const w = world();
  await w.down(); w.on.pointermove({ clientX: 400, clientY: 400 }); w.clock.t = 1000; w.up(); await w.settle();
  assert.equal(w.calls.length, 0); assert.equal(w.area.value === "", true); assert.equal(w.stopped.length, 1);
});
test("talk: permission refused, no microphone and no recorder are three lines, and typing still works", async () => {
  const a = world({ media: async () => { throw Object.assign(new Error("x"), { name: "NotAllowedError" }); } });
  await a.down(); assert.equal(a.said.at(-1), SAYS.refused); assert.equal(a.calls.length, 0);
  const b = world({ media: async () => { throw Object.assign(new Error("x"), { name: "NotFoundError" }); } });
  await b.down(); assert.equal(b.said.at(-1), SAYS.nomic);
  assert.equal(whyNot(new Error("other")), SAYS.none);
  assert.equal(new Set([SAYS.refused, SAYS.nomic, SAYS.none]).size, 3);
});
test("talk: a lost connection, silence and a refusal each have their own line; words already typed stay", async () => {
  const off = world({ reply: "offline" }); off.area.value = "keep"; await off.down(); off.clock.t = 1000; off.up(); await off.settle();
  assert.equal(off.said.at(-1), SAYS.offline); assert.equal(off.area.value, "keep");
  const quiet = world({ reply: { ok: true, status: 200, json: async () => ({ kind: "silence", text: "x" }) } });
  await quiet.down(); quiet.clock.t = 1000; quiet.up(); await quiet.settle(); assert.equal(quiet.said.at(-1), SAYS.silence); assert.equal(quiet.area.value, "");
  const lim = world({ reply: { ok: false, status: 429, json: async () => ({ text: "limit line" }) } });
  await lim.down(); lim.clock.t = 1000; lim.up(); await lim.settle(); assert.equal(lim.said.at(-1), "limit line");
});
test("talk: too big a recording is stopped here, before it is sent", async () => {
  const w = world({ size: TALK_MAX + 1 });
  await w.down(); w.clock.t = 1000; w.up(); await w.settle();
  assert.equal(w.calls.length, 0); assert.equal(w.said.at(-1), SAYS.long);
});
test("talk: closed while the phone was still asking, the microphone is let go and nothing listens (review)", async () => {
  let give; const w = world({ media: () => new Promise((r) => { give = r; }) }), freed = [];
  const d = w.down(); w.t.cancel(); give({ getTracks: () => [{ stop: () => freed.push(1) }] }); await d;
  assert.equal(w.t.recording(), false); assert.equal(freed.length, 1); w.up(); await w.settle(); assert.equal(w.calls.length, 0);
});
test("talk: words that come back after the conversation was left go nowhere (review)", async () => {
  let answer; const w = world({ reply: new Promise((r) => { answer = r; }) });
  await w.down(); w.clock.t = 1000; w.up(); await w.settle(); w.t.cancel();
  answer({ ok: true, status: 200, json: async () => ({ kind: "words", text: "for someone else" }) }); await w.settle();
  assert.equal(w.area.value, "");
});
test("talk: the sound and the words pass the gateway without being kept there (review)", () => {
  const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"), at = src.indexOf('task: "voice.talk"');
  assert.match(src.slice(at - 120, at), /collectLog: false/);
});
test("talk: helpers", () => {
  assert.equal(addTalkWords("a", "b"), "a b"); assert.equal(addTalkWords("a", " "), "a");
  assert.equal(lineFor(401, null), SAYS.signedOut); assert.equal(lineFor(413, null), SAYS.long); assert.equal(lineFor(502, null), SAYS.failed);
});

// Runway 172, part 2: read it to me.
describe("Read it to me (172)", async () => {
  const { createListener, createPlayer, pieces } = await import("../harbor-app/listen.js");
  const { speechRules } = await import("../web-theme/apply.mjs");
  const src = await import("../src/speech-text.ts");
  const copy = await import(`data:text/javascript;base64,${Buffer.from(speechRules()).toString("base64")}`);
  const FENCE = "`".repeat(3);
  const MESSAGE = `**Result**\n\n| Job | State |\n|---|---|\n| build | passed |\n\nSee [the run](https://example.com/run/1) and https://example.com/x. Card #668 is in, commit 3f2a9c1d7e. [pause] Do not deploy yet.\n${FENCE}\nrm -rf /\n${FENCE}\nDone 😀`;
  const MARKS = /[|`*#\[\]]|https?:|\/\/|\[pause\]|3f2a9c1d7e/;
  // A made-up voice: it remembers what it was handed and ends a piece only when the test says so.
  function voice(voices = [{ name: "Made-up" }]) {
    const v = { spoken: [], live: [], cancelled: 0, paused: 0, resumed: 0, getVoices: () => voices, speak(u) { v.spoken.push(u.text); v.live.push(u); }, cancel() { v.cancelled++; const old = v.live; v.live = []; for (const u of old) u.onerror?.({ error: "canceled" }); }, pause() { v.paused++; }, resume() { v.resumed++; }, addEventListener() {}, removeEventListener() {} };
    v.end = () => { const u = v.live.shift(); u?.onend?.(); };
    return v;
  }
  class U { constructor(t) { this.text = t; } }
  const made = (v, onChange) => createListener({ synth: v, Utterance: U, rules: copy, onChange });

  test("the app's copy of the rules says what the source says", () => {
    for (const t of [MESSAGE, "", "   ", "[pause] [whispers]", "Warning: do not deploy #12 at 14:05, 2/3 passed", "a".repeat(900), "Dr. Smith said 3.14. Then left.", "\u0000 odd ‮ name \uD83D", null, 5])
      for (const f of ["forSpeech", "leftOver"]) assert.deepEqual(copy[f](t), src[f](t), `${f} of ${String(t).slice(0, 20)}`);
    assert.deepEqual(copy.chunks(MESSAGE, 40), src.chunks(MESSAGE, 40));
    assert.deepEqual(copy.STAGE_DIRECTIONS, src.STAGE_DIRECTIONS);
  });
  test("install writes that copy, made from the source (a changed rule can't go unnoticed)", () => {
    const dist = mkdtempSync(join(tmpdir(), "speech-"));
    installApp(dist, { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team" });
    assert.equal(readFileSync(join(dist, "harbor", "speech-rules.js"), "utf8"), speechRules());
    assert.match(readFileSync(join(dist, "harbor", "sw.js"), "utf8"), /speech-rules\.js/); // kept for no signal, too
    assert.throws(() => speechRules(join(dist, "harbor", "config.js")), /no longer exports/);
  });
  test("proof: a table, a link, a card number, a commit and [pause]: no mark reaches the voice", () => {
    const list = pieces(MESSAGE, copy);
    assert.ok(list.length > 0);
    for (const p of list) { assert.doesNotMatch(p, MARKS, p); assert.deepEqual(copy.leftOver(p), []); }
    const all = list.join(" ");
    assert.match(all, /number 668/); assert.match(all, /do not deploy yet/i); assert.match(all, /passed/);
    const v = voice(), l = made(v); assert.ok(l.play("m1", MESSAGE));
    for (let i = 0; i < 30 && v.live.length; i++) v.end();
    assert.deepEqual(v.spoken, list);
  });
  test("a piece that still has something in it is left out, not spoken", () => {
    const rules = { ...copy, leftOver: (p) => (/BAD/.test(p) ? ["bad"] : []), chunks: () => ["fine one.", "BAD piece.", "fine two."] };
    assert.deepEqual(pieces("x", rules), ["fine one.", "fine two."]);
    assert.deepEqual(pieces("x", null), []); // no rules: nothing is spoken on a guess
  });
  test("nothing to say: empty, blank, only marks, not text", () => {
    const l = made(voice());
    for (const t of ["", "   ", "[pause]", "😀", null, undefined, 7, {}]) assert.equal(l.play("x", t), false, String(t));
    assert.equal(l.state, "idle");
  });
  test("no voice, no button; a voice that arrives late gets one", async () => {
    assert.equal(made(voice([])).available(), false);
    assert.equal(createListener({ synth: null, Utterance: null, rules: copy }).available(), false);
    assert.equal(createListener({ synth: voice(), Utterance: U, rules: null }).available(), false);
    assert.equal(made(voice([])).play("x", "Hello there."), false);
    const v = voice([]); let fire; v.addEventListener = (_, f) => { fire = f; };
    const l = made(v), p = l.whenVoices(5000); v.getVoices = () => [{ name: "late" }]; fire(); assert.equal(await p, true);
    assert.equal(await made(voice([])).whenVoices(5), false); // says no, and does not hang
  });
  test("play, pause, resume, stop; it ends by itself and says so", () => {
    const v = voice(), seen = [], l = made(v, (s, id) => seen.push(`${s}:${id}`));
    assert.equal(l.state, "idle"); // never starts by itself
    assert.deepEqual(v.spoken, []);
    l.play("m1", "One. Two."); const first = v.spoken.at(-1); l.pause(); assert.equal(l.state, "paused"); assert.equal(v.live.length, 0);
    l.pause(); assert.equal(v.spoken.length, 1); // twice is once
    l.resume(); assert.equal(l.state, "playing"); assert.equal(v.spoken.at(-1), first); assert.equal(v.spoken.length, 2); // the piece is said again: on Android synth.resume() stays silent
    l.resume(); assert.equal(v.spoken.length, 2); assert.equal(v.paused + v.resumed, 0);
    v.end(); assert.equal(l.state, "idle"); assert.deepEqual(seen, ["playing:m1", "paused:m1", "playing:m1", "idle:null"]);
    l.pause(); l.resume(); assert.equal(v.spoken.length, 2); // nothing is playing
  });
  test("another Listen stops the first, and the first one's late events change nothing", () => {
    const v = voice(), l = made(v), first = "A".repeat(150) + ". " + "B".repeat(150) + ".";
    l.play("a", first); const old = v.live[0]; l.play("b", "Second message."); assert.equal(l.id, "b");
    old.onend(); old.onerror({ error: "interrupted" }); // the first piece's late end and error
    assert.equal(l.id, "b"); assert.equal(l.state, "playing"); assert.deepEqual(v.spoken, ["A".repeat(150) + ".", "Second message."]);
    v.end(); assert.equal(l.state, "idle");
  });
  test("a voice that errors stops cleanly; a voice that throws does too", () => {
    const v = voice(), l = made(v); l.play("a", "One."); v.live[0].onerror({ error: "synthesis-failed" }); assert.equal(l.state, "idle");
    const bad = voice(); bad.speak = () => { throw new Error("no"); }; const l2 = made(bad); assert.doesNotThrow(() => l2.play("a", "One.")); assert.equal(l2.state, "idle");
    const l3 = made(voice(), () => { throw new Error("screen"); }); assert.doesNotThrow(() => l3.play("a", "One."));
  });
  test("the player: opens the sheet, Stop and closing the sheet stop it, leaving the screen stops it", async () => {
    const el = (tag, cls, text) => { const n = { tag, cls, text, kids: [], on: {}, append(...k) { this.kids.push(...k); }, addEventListener(e, f) { this.on[e] = f; }, setAttribute() {} }; Object.defineProperty(n, "textContent", { get: () => n.text, set: (v) => { n.text = v; } }); return n; };
    const v = voice(); let closed = null, open = false; const sheet = { get isOpen() { return open; }, open(t, b, o) { open = true; closed = o.closed; this.box = b; }, close() { if (open) { open = false; closed?.(); } } };
    const p = createPlayer({ sheet, el, synth: v, Utterance: U, load: async () => copy });
    assert.equal(p.ok("Hello."), false); // before it is ready: no button
    assert.ok(await p.ready()); assert.equal(p.ok("Hello."), true); assert.equal(p.ok("[pause]"), false);
    assert.equal(await p.open("m1", "Sam", "[pause]"), false); assert.equal(open, false);
    assert.equal(await p.open("m1", "Sam", "Hello there."), true); assert.equal(open, true); assert.equal(v.spoken.length, 1);
    await p.open("m2", "Kit", "Second."); assert.deepEqual(v.spoken, ["Hello there.", "Second."]);
    p.stop(); assert.equal(open, false); assert.equal(v.live.length, 0);
    await p.open("m3", "Sam", "Third."); const [, row] = sheet.box.kids; row.kids[1].on.click(); assert.equal(open, false); assert.equal(v.live.length, 0);
    await p.open("m4", "Sam", "Fourth."); sheet.close(); assert.equal(v.live.length, 0); // Back, Escape or a drag down
    const none = createPlayer({ sheet, el, synth: voice([]), Utterance: U, load: async () => copy }); assert.equal(await none.ready(), null);
    const lost = createPlayer({ sheet, el, synth: v, Utterance: U, load: async () => null }); assert.equal(await lost.ready(), null); // rules file missing: no button
  });
  test("the app wires it: no new tab, leaving stops it, a voice is needed for the buttons", () => {
    const app = readFileSync(new URL("../harbor-app/app.js", import.meta.url), "utf8"), html = readFileSync(new URL("../harbor-app/index.html", import.meta.url), "utf8");
    assert.match(app, /function route\(\) \{\n  player\?\.stop\(\)/);
    assert.match(app, /addEventListener\("pagehide", \(\) => player\.stop\(\)\)/);
    assert.match(readFileSync(new URL("../harbor-app/chat.js", import.meta.url), "utf8"), /close\(\) \{\n      talk\?\.cancel\(\); listen\?\.stop\(\);/);
    assert.match(html, /id="catchup-listen"[^>]*hidden/);
    assert.equal((html.match(/<nav class="tabs"[\s\S]*?<\/nav>/)?.[0].match(/<a /g) ?? []).length, 5);
    assert.doesNotMatch(readFileSync(new URL("../harbor-app/listen.js", import.meta.url), "utf8"), /speak\(.*\)\s*;?\s*\n.*DOMContentLoaded|\.click\(\)/);
  });
});

test("the four jobs in words (runway 138, part 2): not sent, unreadable and nobody stay different", async () => {
  const { jobLines } = await import("../harbor-app/agents.js");
  assert.equal(jobLines(undefined), null);
  assert.match(jobLines(null)[0].name, /Could not read/);
  assert.match(jobLines("x")[0].name, /Could not read/);
  const l = jobLines([{ id: "a", title: "Bug reproducer", charter: "docs/charters/bug-reproducer.md", who: null }, { title: "PR builder", charter: "https://evil.example/x", who: "The engine on the order" }, null]);
  assert.equal(l.length, 2);
  assert.deepEqual(l[0].meta, ["nobody yet", "charter"]);
  assert.equal(l[0].href, "docs/charters/bug-reproducer.md");
  assert.equal(l[1].href, null); // only a charter path is a link
  assert.deepEqual(jobLines([]), []);
});

// Runway 311, part 2: what is written with no signal waits on the phone and arrives once.
{
const bare = (s) => s.replace(/\s+/g, "");
const wait = await import("../harbor-app/waiting.js");
const T = Date.UTC(2027, 0, 10, 14, 0, 0);
const memStore = (m = new Map()) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m });
/** Harbor's side, as the Worker and the intake keep it: one answer per key, a card version, and a way to lose the answer on the way back. */
function fakeServer() {
  const keys = new Map(), posted = [], s = { keys, posted, version: "card:p1", loseNext: 0, down: false };
  s.fetch = async (url, init) => {
    if (s.down) throw new TypeError("no signal");
    const b = JSON.parse(init.body), reply = (status, j) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (keys.has(b.key)) { if (s.loseNext) { s.loseNext--; throw new TypeError("answer lost"); } return reply(200, { ...keys.get(b.key), repeated: true }); }
    const answer = b.kind === "vote" && b.cardVersion !== s.version ? { outcome: "card changed", reason: "This card changed. Look again." } : { outcome: "sent" };
    keys.set(b.key, answer); if (answer.outcome === "sent") posted.push({ kind: b.kind, key: b.key, text: b.text, card: b.card });
    if (s.loseNext) { s.loseNext--; throw new TypeError("answer lost"); }
    return reply(200, answer);
  };
  return s;
}
/** One lock shared by every window on the phone, with the same "ifAvailable" answer the browser gives. */
const lockSet = () => { const l = { busy: false, async request(_name, _opts, f) { if (l.busy) return f(null); l.busy = true; try { return await f({}); } finally { l.busy = false; } } }; return l; };
const make = (server, m = new Map(), extra = {}) => { let t = T; const clock = { now: () => t, set: (x) => { t = x; } }; const w = wait.createWaiting({ api: "https://api.example", apex: "https://apex.example", storage: memStore(m), now: clock.now, locks: null, f: server.fetch, ...extra }); w.enter("u1"); return { w, clock, m }; };
const idea = (key, text) => ({ key, kind: "idea", thread: "inbox", text });

describe("waiting.js (311)", () => {
  test("proof: it is src/phone-outbox.ts with its types taken out (spaces do not count)", () => {
    const ts = stripTypeScriptTypes(readFileSync(new URL("../src/phone-outbox.ts", import.meta.url), "utf8"));
    const js = readFileSync(new URL("../harbor-app/waiting.js", import.meta.url), "utf8");
    const a = js.indexOf("// ---- copy of src/phone-outbox.ts ----") + "// ---- copy of src/phone-outbox.ts ----".length, b = js.indexOf("// ---- end of the copy of src/phone-outbox.ts ----");
    assert.ok(a > 40 && b > a);
    assert.equal(bare(js.slice(a, b)), bare(ts));
  });
  test("two ideas and a vote with no signal arrive once each when the signal returns", async () => {
    const srv = fakeServer(); let on = false; const { w } = make(srv, new Map(), { online: () => on });
    assert.equal(w.add(idea("a", "First idea")).ok, true); assert.equal(w.add(idea("b", "Second idea")).ok, true);
    assert.equal(w.add({ key: "c", kind: "vote", thread: "sp1/p1", card: "H-ABCDEF:1", cardVersion: "card:p1" }).ok, true);
    assert.equal(w.summary(), "3 waiting to send");
    assert.equal(await w.flush(), "offline"); assert.equal(srv.posted.length, 0);
    on = true; assert.equal(await w.flush(), "done");
    assert.deepEqual(srv.posted.map((p) => p.key), ["a", "b", "c"]); assert.equal(w.summary(), "Nothing waiting"); assert.equal(w.count(), 0);
    assert.equal(await w.flush(), "done"); assert.equal(srv.posted.length, 3);
  });
  test("the answer to the first is lost: it is asked again with the same key and arrives once", async () => {
    const srv = fakeServer(); srv.loseNext = 1; const { w, clock } = make(srv);
    w.add(idea("a", "First idea")); w.add(idea("b", "Second idea"));
    assert.equal(await w.flush(), "waiting"); assert.equal(srv.posted.length, 1); assert.equal(w.count(), 2); // the second waits behind it: same thread
    await w.flush(); assert.equal(srv.posted.length, 1); // not due yet: nothing is sent
    clock.set(T + 6000); await w.flush();
    assert.deepEqual(srv.posted.map((p) => p.key), ["a", "b"]); assert.equal(w.count(), 0);
    assert.equal(w.result("a").repeated, true);
  });
  test("a vote on a changed card is not counted and comes back as 'This card changed. Look again'", async () => {
    const srv = fakeServer(); srv.version = "card:p2"; const { w } = make(srv);
    w.add({ key: "v", kind: "vote", thread: "sp1/p1", card: "H-ABCDEF:1", cardVersion: "card:p1" });
    await w.flush(); assert.equal(srv.posted.length, 0);
    const it = w.list().list[0]; assert.equal(it.state, "refused"); assert.match(it.reason, /^This card changed\. Look again/);
    assert.equal(w.summary(), "1 needs you");
    const seen = []; w.listen((e) => seen.push(e.outcome)); assert.equal(w.remove("v").ok, true); assert.equal(w.count(), 0); assert.deepEqual(seen, []);
  });
  test("two windows on one phone never send the same thing twice", async () => {
    for (const locks of [null, lockSet()]) {
      const srv = fakeServer(), m = new Map(), one = make(srv, m, { locks }), two = make(srv, m, { locks });
      one.w.add(idea("a", "Only once")); one.w.add({ key: "c", kind: "vote", thread: "sp1/p1", card: "H-ABCDEF:1", cardVersion: "card:p1" });
      await Promise.all([one.w.flush(), two.w.flush(), one.w.flush(), two.w.flush()]);
      one.clock.set(T + 999_000); two.clock.set(T + 999_000); await Promise.all([one.w.flush(), two.w.flush()]);
      assert.deepEqual(srv.posted.map((p) => p.key).sort(), ["a", "c"]);
    }
  });
  test("a restart in the middle of a send keeps the key; the server answers with what it did", async () => {
    const srv = fakeServer(), m = new Map(), locks = lockSet(); const a = make(srv, m, { locks });
    a.w.add(idea("a", "Half sent")); srv.keys.set("a", { outcome: "sent" }); srv.posted.push({ key: "a" }); // it arrived, and the app closed before it heard
    const s = JSON.parse(m.get("harbor-waiting")); s.list = JSON.stringify(JSON.parse(s.list).map((x) => ({ ...x, state: "sending", sendingAt: T - 1000 }))); m.set("harbor-waiting", JSON.stringify(s));
    const b = make(srv, m, { locks }); b.clock.set(T + 6000); await b.w.flush();
    assert.equal(b.w.count(), 1); b.clock.set(T + 12_000); await b.w.flush(); // the left-over send counts as no answer, retried after 5 seconds
    assert.equal(srv.posted.length, 1); assert.equal(b.w.count(), 0);
  });
  test("could not read, nothing waiting and not kept are three answers; a broken list is never replaced or counted as 0", () => {
    const srv = fakeServer(), m = new Map([["harbor-waiting", "{broken"]]), w = make(srv, m).w;
    assert.equal(w.count(), null); assert.equal(w.summary(), "Could not read the list."); assert.equal(w.list().ok, false);
    assert.equal(w.add(idea("a", "x")).ok, false);
    const fine = make(fakeServer()).w; assert.equal(fine.count(), 0); assert.equal(fine.summary(), "Nothing waiting");
    const full = make(fakeServer(), new Map(), { storage: { getItem: () => JSON.stringify({ who: "u1", list: "[]" }), setItem() { throw new Error("QuotaExceededError"); }, removeItem() {} } });
    assert.equal(full.w.add(idea("a", "x")).ok, false); assert.match(full.w.add(idea("a", "x")).error, /Could not keep/);
  });
  test("empty input, odd names and a merge are refused; words are kept exactly", () => {
    const w = make(fakeServer()).w, odd = "  Tide ‮\u0000 \"quoted\" ünïcödé ☃ 潮 <b>x</b>\n";
    assert.equal(w.add(idea("e", "")).ok, false); assert.equal(w.add(idea("e", "   \n")).ok, false);
    assert.equal(w.add({ key: "m", kind: "merge", thread: "t" }).ok, false); assert.equal(w.add({ key: "d", kind: "deploy", thread: "t", text: "x" }).ok, false);
    assert.equal(w.add(idea("o", odd)).ok, true); assert.equal(w.list().list[0].text, odd); assert.equal(w.count(), 1);
  });
  test("a different person signing in finds nothing of the last person's; sign-out can delete what waits", () => {
    const m = new Map(), a = make(fakeServer(), m).w; a.add(idea("a", "mine")); a.add(idea("b", "mine too"));
    const w = wait.createWaiting({ storage: memStore(m), now: () => T, locks: null });
    assert.equal(w.enter("u1"), 0); assert.equal(w.count(), 2); // the same person: kept
    assert.equal(w.enter("u2"), 2); assert.equal(w.count(), 0); assert.equal(w.person, "u2");
    w.add(idea("c", "x")); assert.equal(w.clear(), true); assert.equal(w.count(), 0);
  });
  test("sendOnce: sent, waiting, refused (taken out, words handed back) and not kept", async () => {
    const srv = fakeServer(), { w } = make(srv);
    assert.equal((await wait.sendOnce(w, { kind: "message", thread: "sp1/r1", text: "hello" })).state, "sent");
    srv.down = true; assert.equal((await wait.sendOnce(w, { kind: "message", thread: "sp1/r1", text: "later" })).state, "waiting"); assert.equal(w.count(), 1);
    srv.down = false; srv.version = "card:p2";
    const r = await wait.sendOnce(w, { kind: "vote", thread: "sp1/p1", card: "H-ABCDEF:1", cardVersion: "card:p1" }); assert.equal(r.state, "refused"); assert.equal(r.changed, true); assert.equal(w.has(w.list().list.find((x) => x.kind === "vote")?.key ?? "none"), false);
    assert.equal((await wait.sendOnce(make(fakeServer()).w, { kind: "merge", thread: "t" })).state, "error");
  });
  test("another send holding the lock is not 'no signal': two quick votes are both sent (review)", async () => {
    const srv = fakeServer(), slow = srv.fetch; srv.fetch = async (...x) => { await new Promise((r) => setTimeout(r, 120)); return slow(...x); };
    const { w } = make(srv, new Map(), { locks: lockSet(), f: (...x) => srv.fetch(...x) }), v = (c) => wait.sendOnce(w, { kind: "vote", thread: "sp1/p1", card: `${c}:1`, cardVersion: "card:p1" });
    assert.deepEqual((await Promise.all([v("H-AAAAAA"), v("H-BBBBBB")])).map((r) => r.state), ["sent", "sent"]); assert.equal(srv.posted.length, 2);
  });
  test("the screens use the outbox, say so on iPhone, and never put words in as markup", () => {
    const src = (f) => readFileSync(new URL(`../harbor-app/${f}`, import.meta.url), "utf8");
    for (const f of ["compose.js", "chat.js", "deck.js"]) assert.match(src(f), /sendOnce/, f);
    assert.doesNotMatch(src("waiting.js"), /\.innerHTML\s*=|insertAdjacentHTML/);
    assert.match(src("index.html"), /id="waiting-line"/);
    assert.equal(wait.onIphone({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" }), true); assert.equal(wait.onIphone({ userAgent: "Android", platform: "Linux armv8l" }), false);
    assert.match(wait.IPHONE_LINE, /nothing is sent in the background/);
  });
});
}

// Runway 320, part 1: the Builders part of the Agents tab.
test("builders part: rows in order, not on record is not 0, could not read is not nothing, no HTML from the server", async () => {
  const { builderRows, ordersFor, givenList } = await import("../harbor-app/builders.js");
  const b = (id, kind, state, count, x = {}) => ({ id, name: id, kind, state, stateText: state, cost: "Free", count, ...x });
  const rows = builderRows({ builders: [b("a", "free", "proven", { text: "2 built, 1 merged", tone: "" }), b("m", "browser", "untried", { text: "not on record", tone: "" }, { page: "https://x.example" }), b("f", "free", "trial", { text: "could not read", tone: "blocked" }), b("j", "browser", "untried", undefined, { page: "javascript:alert(1)" }), null] });
  assert.equal(rows.length, 4);
  assert.match(rows[0].meta.join(), /2 built, 1 merged/); assert.match(rows[1].meta.join(), /not on record/); assert.equal(rows[2].warn, true); assert.match(rows[3].meta.join(), /Orders: not on record/); assert.equal(rows[3].page, null);
  assert.equal(builderRows(undefined), null); assert.equal(builderRows({}), null);
  const view = { orders: [{ number: 1, title: "<b>x</b>", free: true, browser: true }, { number: 2, title: "y", free: false, browser: true }], given: [2, "x", 3.5] };
  assert.deepEqual(ordersFor(view, "free"), [{ number: 1, title: "<b>x</b>" }]); assert.equal(ordersFor(view, "browser").length, 2);
  assert.equal(ordersFor({ orders: "could not read" }, "free"), null); assert.deepEqual(ordersFor({ orders: [] }, "free"), []); assert.deepEqual(givenList(view), [2]);
  const src = readFileSync(new URL("../harbor-app/builders.js", import.meta.url), "utf8"); assert.ok(!/innerHTML|insertAdjacentHTML/.test(src));
});
