// 634D: the Harbor app (Bridge home) — install into the web build, its config, schedule and the data route's CORS.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appConfig, installApp } from "../web-theme/apply.mjs";
import { nextEvents } from "../harbor-app/app.js";
import { bridgeCors } from "../src/worker.ts";

describe("Harbor app install", () => {
  test("lands at /harbor/ with its config", () => {
    const dist = mkdtempSync(join(tmpdir(), "dist-"));
    const msg = installApp(dist, { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team" });
    assert.match(msg, /installed at \/harbor\//);
    for (const f of ["index.html", "app.js", "app.css", "manifest.webmanifest", "config.js"]) assert.ok(existsSync(join(dist, "harbor", f)), f);
    assert.equal(readFileSync(join(dist, "harbor", "config.js"), "utf8"), 'window.HARBOR = {"api":"https://lld-team.spaces.example.com","org":"lld-team"};\n');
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
