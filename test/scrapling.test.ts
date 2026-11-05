import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { runCraft, scrapeRoute } from "../src/craft-anything.ts";
import { SCRAPLING_CONFIG_VERSION, scraplingConfig } from "../src/scrapling/config.ts";

const never = (() => { throw new Error("must not fetch"); }) as unknown as typeof fetch;

describe("Scrapling setup + scrape placeholder (GOAL #55)", () => {
  test("scrape <url> answers as a placeholder and never fetches", async () => {
    const r = await runCraft("scrape https://demo.example.com/page", never);
    assert.equal(r.ok, true);
    assert.equal(r.command, "scrape");
    assert.equal(r.scrape?.url, "https://demo.example.com/page");
    assert.equal(r.scrape?.placeholder, true);
    assert.equal(r.scrape?.engine, "scrapling");
    assert.equal(r.scrape?.config.enabled, false);
    assert.match(r.scrape?.note ?? "", /not set up/);
  });

  test("scrape refuses non-public or non-https targets", async () => {
    for (const u of ["", "http://example.com", "https://localhost/", "https://10.0.0.1/", "nope"]) {
      const r = await runCraft(`scrape ${u}`, never);
      assert.equal(r.ok, false, u);
      assert.match(r.error ?? "", /public https URL/);
    }
  });

  test("help lists scrape", async () => {
    assert.match((await runCraft("help")).output ?? "", /scrape <url>/);
  });

  test("config: only an https SCRAPLING_MCP_URL enables it", async () => {
    assert.deepEqual(scraplingConfig(), {
      version: SCRAPLING_CONFIG_VERSION, mcpUrl: null, fetcher: "http", timeoutMs: 15000, maxBytes: 524288, enabled: false,
    });
    assert.equal(scraplingConfig({ SCRAPLING_MCP_URL: "http://scrapling.example.com/mcp" }).enabled, false);
    assert.equal(scraplingConfig({ SCRAPLING_MCP_URL: "https://u:p@scrapling.example.com/mcp" }).enabled, false);
    const on = scraplingConfig({ SCRAPLING_MCP_URL: "https://scrapling.example.com/mcp" });
    assert.equal(on.enabled, true);
    assert.equal(on.mcpUrl, "https://scrapling.example.com/mcp");
    const r = await runCraft("scrape https://a.example.com", never, { SCRAPLING_MCP_URL: "https://scrapling.example.com/mcp" });
    assert.equal(r.scrape?.config.enabled, true);
    assert.match(r.scrape?.note ?? "", /configured/);
  });

  test("route /_intake/scrape: 200 status, 200 placeholder, 400 bad url", async () => {
    const status = await scrapeRoute(new URL("https://x.dev/_intake/scrape"));
    assert.equal(status.status, 200);
    assert.equal(((await status.json()) as { config: { enabled: boolean } }).config.enabled, false);
    const ok = await scrapeRoute(new URL("https://x.dev/_intake/scrape?url=https%3A%2F%2Fdemo.example.com"));
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { scrape: { placeholder: boolean } }).scrape.placeholder, true);
    const bad = await scrapeRoute(new URL("https://x.dev/_intake/scrape?url=http%3A%2F%2Fexample.com"));
    assert.equal(bad.status, 400);
  });
});
