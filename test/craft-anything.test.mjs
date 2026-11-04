import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { CRAFT_VERSION, craftRoute, parseCommand, publicUrl, runCraft } from "../src/craft-anything.ts";

const PAGE = `<!doctype html><html><head><title> Demo  App </title>
<meta name="description" content="A demo"><meta name="generator" content="Astro v4">
<link rel="stylesheet" href="/a.css"><script src="/_next/static/main.js"></script></head>
<body><a href="/x">x</a><a href="/y">y</a><form></form><script>navigator.serviceWorker.register('/sw.js')</script></body></html>`;

const fakeFetch = (seen) => async (url, init) => {
  seen?.push({ url, init });
  return new Response(PAGE, { status: 200, headers: { "content-type": "text/html", server: "cloudflare", "x-powered-by": "Next.js" } });
};

describe("Craft Anything CLI (GOAL #45)", () => {
  test("help lists the commands", async () => {
    const r = await runCraft("help");
    assert.equal(r.ok, true);
    assert.equal(r.version, CRAFT_VERSION);
    assert.match(r.output, /study <url>/);
    assert.equal((await runCraft("")).command, "help");
  });

  test("study reports the visible structure of a page (offline fetch)", async () => {
    const seen = [];
    const r = await runCraft("study https://demo.example.com/", fakeFetch(seen));
    assert.equal(r.ok, true);
    assert.equal(seen[0].url, "https://demo.example.com/");
    assert.equal(r.study.title, "Demo App");
    assert.equal(r.study.description, "A demo");
    assert.equal(r.study.generator, "Astro v4");
    assert.deepEqual([r.study.scripts, r.study.stylesheets, r.study.links, r.study.forms], [2, 1, 2, 1]);
    assert.ok(r.study.hints.includes("next.js"));
    assert.ok(r.study.hints.includes("service-worker"));
    assert.ok(r.study.hints.includes("x-powered-by: Next.js"));
  });

  test("study refuses non-public or non-https targets without fetching", async () => {
    const never = () => { throw new Error("must not fetch"); };
    for (const u of ["http://example.com", "https://localhost/", "https://10.0.0.1/", "https://[::1]/", "https://intranet/", "https://a.internal/", "https://u:p@example.com/", "nope"]) {
      assert.equal(publicUrl(u), null, u);
      assert.equal((await runCraft(`study ${u}`, never)).ok, false, u);
    }
    assert.equal((await runCraft("study", never)).ok, false);
  });

  test("unknown commands fail clearly; quotes keep spaces", async () => {
    const r = await runCraft("build it");
    assert.equal(r.ok, false);
    assert.match(r.error, /unknown command "build"/);
    assert.deepEqual(parseCommand('study "a b" c'), ["study", "a b", "c"]);
  });

  test("route: GET ?cmd= and POST {command} (MCP) both run the CLI", async () => {
    const get = await craftRoute(new Request("https://x.dev/_intake/craft?cmd=help"), new URL("https://x.dev/_intake/craft?cmd=help"));
    assert.equal(get.status, 200);
    assert.equal((await get.json()).command, "help");
    const u = new URL("https://x.dev/_intake/craft");
    const post = await craftRoute(new Request(u, { method: "POST", body: JSON.stringify({ command: "study https://demo.example.com" }) }), u, fakeFetch());
    assert.equal(post.status, 200);
    assert.equal((await post.json()).study.title, "Demo App");
    const bad = await craftRoute(new Request(u, { method: "POST", body: "{}" }), u);
    assert.equal(bad.status, 400);
  });
});
