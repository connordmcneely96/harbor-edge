import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchGrokStatus, formatGrokStatus, parseGrokStatus } from "../src/fetch-grok-status.ts";

const SAMPLE = {
  version: "1.4.0",
  stability: "stable",
  new_features: ["shareable bots", { name: "news endpoint" }, "feed.json entry point"],
  notices: [{ text: "ignored" }],
  templates: ["ignored"],
  next: "cursor-ignored",
  unknown_field: { x: 1 },
};

describe("Grok Bot API status (GOAL #64)", () => {
  test("parses version, stability and features; logs the three lines", () => {
    const r = parseGrokStatus(SAMPLE);
    assert.ok(r.ok);
    assert.deepEqual(r.status, { version: "1.4.0", stable: true, features: ["shareable bots", "news endpoint", "feed.json entry point"] });
    assert.deepEqual(formatGrokStatus(r.status), [
      "Grok Bot API version: 1.4.0",
      "Stability: stable",
      "New features: [shareable bots, news endpoint, feed.json entry point]",
    ]);
  });

  test("unstable unless the response says stable; no features line when none", () => {
    for (const s of [{ stability: "beta" }, { stable: false }, {}, { stability: { level: "experimental" } }]) {
      const r = parseGrokStatus({ version: "2.0.0", ...s });
      assert.ok(r.ok);
      assert.equal(r.status.stable, false, JSON.stringify(s));
      assert.deepEqual(formatGrokStatus(r.status), ["Grok Bot API version: 2.0.0", "Stability: unstable"]);
    }
    const nested = parseGrokStatus({ api_version: "3.1.2", stability: { level: "Stable" }, changes: { added: ["x"] } });
    assert.ok(nested.ok);
    assert.deepEqual(nested.status, { version: "3.1.2", stable: true, features: ["x"] });
  });

  test("rejects bad input and caps text", () => {
    assert.equal(parseGrokStatus(null).ok, false);
    assert.equal(parseGrokStatus([1]).ok, false);
    assert.equal(parseGrokStatus({ stability: "stable" }).ok, false);
    const r = parseGrokStatus({ version: "1.0.0", features: ["a".repeat(500), ...Array.from({ length: 40 }, (_, i) => `f${i}`)] });
    assert.ok(r.ok);
    assert.equal(r.status.features[0].length, 120);
    assert.equal(r.status.features.length, 20);
  });

  test("fetch: HTTP errors, bad JSON and success", async () => {
    const fake = (body, status = 200) => async () => new Response(body, { status });
    assert.deepEqual(await fetchGrokStatus("https://x.test/s.json", fake("nope", 503)), { ok: false, error: "HTTP 503 from https://x.test/s.json" });
    assert.equal((await fetchGrokStatus("https://x.test/s.json", fake("{bad"))).ok, false);
    const thrower = async () => { throw new Error("offline"); };
    assert.deepEqual(await fetchGrokStatus("https://x.test/s.json", thrower), { ok: false, error: "fetch failed: offline" });
    const ok = await fetchGrokStatus("https://x.test/s.json", fake(JSON.stringify(SAMPLE)));
    assert.ok(ok.ok);
    assert.equal(ok.status.version, "1.4.0");
  });

  test("node src/fetch-grok-status.ts <file> prints the log lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "grok-status-"));
    const file = join(dir, "status.json");
    writeFileSync(file, JSON.stringify(SAMPLE));
    const out = execFileSync(process.execPath, ["src/fetch-grok-status.ts", file], { encoding: "utf8" });
    assert.match(out, /^Grok Bot API version: 1\.4\.0\nStability: stable\nNew features: \[shareable bots, news endpoint, feed\.json entry point\]\n$/);
  });
});
