import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchGrokbotFeed, formatGrokbotFeed, grokbotFeedRoute, parseGrokbotFeed } from "../src/fetch-grokbot-templates.ts";

// Shape of grokbot.dev/api/v1/feed.json as described in the GOAL (fixture, not live data).
const SAMPLE = {
  count: 3,
  newest_added_at: "2026-11-04T12:00:00Z",
  items: [
    {
      type: "template",
      slug: "standup-digest",
      url: "https://grokbot.dev/t/standup-digest",
      detail_url: "https://grokbot.dev/api/v1/templates/standup-digest.json",
      headline: "  Daily standup   digest ",
      summary: "Collects updates and posts a digest.",
      categories: ["collaboration", "automation", "collaboration"],
      includes: ["instructions", "schedule"],
      prompt: "ignored: prompts come from detail_url",
    },
    {
      type: "setup",
      slug: "health-check",
      headline: "Health check-in",
      share_url: "https://grokbot.dev/s/abc",
      url: "javascript:alert(1)",
      categories: [{ name: "health" }],
    },
    { type: "template", headline: "no slug, skipped" },
    { type: "template", slug: "standup-digest", headline: "duplicate, skipped" },
  ],
  next: "cursor-ignored",
};

describe("Grok Bot templates feed (GOAL #67)", () => {
  test("parses templates; keeps https links only; dedupes slugs and categories", () => {
    const r = parseGrokbotFeed(SAMPLE);
    assert.ok(r.ok);
    assert.equal(r.feed.count, 3);
    assert.equal(r.feed.newest_added_at, "2026-11-04T12:00:00Z");
    assert.equal(r.feed.templates.length, 2);
    assert.deepEqual(r.feed.templates[0], {
      type: "template",
      slug: "standup-digest",
      headline: "Daily standup digest",
      summary: "Collects updates and posts a digest.",
      url: "https://grokbot.dev/t/standup-digest",
      detail_url: "https://grokbot.dev/api/v1/templates/standup-digest.json",
      share_url: "",
      categories: ["collaboration", "automation"],
      includes: ["instructions", "schedule"],
    });
    assert.equal(r.feed.templates[1].url, "");
    assert.equal(r.feed.templates[1].share_url, "https://grokbot.dev/s/abc");
    assert.deepEqual(r.feed.templates[1].categories, ["health"]);
  });

  test("logs the total and the first template's slug and headline", () => {
    const r = parseGrokbotFeed(SAMPLE);
    assert.ok(r.ok);
    assert.deepEqual(formatGrokbotFeed(r.feed), [
      "Grok Bot templates fetched: 2 (feed reports 3)",
      "First template slug: standup-digest",
      "First template headline: Daily standup digest",
    ]);
    const bare = parseGrokbotFeed([{ slug: "a", headline: "A" }]);
    assert.ok(bare.ok);
    assert.deepEqual(formatGrokbotFeed(bare.feed), ["Grok Bot templates fetched: 1", "First template slug: a", "First template headline: A"]);
  });

  test("rejects bad input", () => {
    assert.equal(parseGrokbotFeed(null).ok, false);
    assert.equal(parseGrokbotFeed("x").ok, false);
    assert.equal(parseGrokbotFeed({ count: 1 }).ok, false);
  });

  test("fetch: HTTP errors, bad JSON and success", async () => {
    const fake = (body, status = 200) => async () => new Response(body, { status });
    assert.deepEqual(await fetchGrokbotFeed("https://x.test/f.json", fake("nope", 503)), { ok: false, error: "HTTP 503 from https://x.test/f.json" });
    assert.equal((await fetchGrokbotFeed("https://x.test/f.json", fake("{bad"))).ok, false);
    const thrower = async () => { throw new Error("offline"); };
    assert.deepEqual(await fetchGrokbotFeed("https://x.test/f.json", thrower), { ok: false, error: "fetch failed: offline" });
    const ok = await fetchGrokbotFeed("https://x.test/f.json", fake(JSON.stringify(SAMPLE)));
    assert.ok(ok.ok);
    assert.equal(ok.feed.templates[0].slug, "standup-digest");
  });

  test("GET /_intake/grokbot route: parsed JSON with ?limit, 502 on upstream failure", async () => {
    const fake = async () => new Response(JSON.stringify(SAMPLE));
    const res = await grokbotFeedRoute(new URL("https://h.test/_intake/grokbot?limit=1"), fake);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 3);
    assert.equal(body.parsed, 2);
    assert.equal(body.returned, 1);
    assert.equal(body.templates[0].slug, "standup-digest");
    assert.equal(body.templates[0].headline, "Daily standup digest");
    const all = await (await grokbotFeedRoute(new URL("https://h.test/_intake/grokbot?limit=junk"), fake)).json();
    assert.equal(all.returned, 2);
    const down = await grokbotFeedRoute(new URL("https://h.test/_intake/grokbot"), async () => new Response("x", { status: 500 }));
    assert.equal(down.status, 502);
    assert.equal((await down.json()).ok, false);
  });

  test("node src/fetch-grokbot-templates.ts <file> prints the count, slug and headline", () => {
    const dir = mkdtempSync(join(tmpdir(), "grokbot-feed-"));
    const file = join(dir, "feed.json");
    writeFileSync(file, JSON.stringify(SAMPLE));
    const out = execFileSync(process.execPath, ["src/fetch-grokbot-templates.ts", file], { encoding: "utf8" });
    assert.equal(out, "Grok Bot templates fetched: 2 (feed reports 3)\nFirst template slug: standup-digest\nFirst template headline: Daily standup digest\n");
  });
});
