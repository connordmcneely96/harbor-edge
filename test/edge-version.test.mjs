import { test, describe } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { edgeVersion } from "../src/_edge/version.ts";

const base = { APEX_DOMAIN: "harbor.example.com" };
const call = (env, init) => worker.fetch(new Request("https://harbor.example.com/_edge/version", init), env, { waitUntil() {} });
const meta = { id: "a1b2c3d4-0000-4000-8000-000000000000", tag: "", timestamp: "2026-11-09T04:00:00.000Z" };

describe("GET /_edge/version (H-512WNB)", () => {
  test("returns version and commit_hash as JSON", async () => {
    const res = await call({ ...base, CF_VERSION_METADATA: meta, GIT_COMMIT: "ebd677f0123" });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /application\/json/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { version: meta.id, commit_hash: "ebd677f0123", deployed_at: meta.timestamp });
  });

  test("answers before Cloudflare Access, like /_edge/health (no container, no login)", async () => {
    const res = await call({ ...base, ACCESS_PROTECT_APEX: "true", ACCESS_TEAM_DOMAIN: "t.cloudflareaccess.com", ACCESS_AUD: "x" });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(await res.json()), ["version", "commit_hash", "deployed_at"]);
  });

  test("falls back: version tag as commit, then null; unknown version without metadata", () => {
    assert.equal(edgeVersion({ CF_VERSION_METADATA: { ...meta, tag: "abc123" } }).commit_hash, "abc123");
    assert.deepEqual(edgeVersion({}), { version: "unknown", commit_hash: null, deployed_at: null });
  });

  test("GET only", async () => {
    const res = await call(base, { method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  });
});
