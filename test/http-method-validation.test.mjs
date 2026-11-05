import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { allowedMethods, validateMethod } from "../src/http-method-validation.ts";
import worker from "../src/worker.ts";

const env = { APEX_DOMAIN: "harbor.example.com" };
const call = async (url, init) => {
  try {
    return await worker.fetch(new Request(url, init), env, { waitUntil() {} });
  } catch (err) {
    // Allowed methods fall through to the container, which only exists inside workerd (test/hooks.mjs stub).
    return { passedThrough: true, err };
  }
};

describe("validateMethod (unit)", () => {
  test("POST /api/bots → 405 with Allow header", async () => {
    const res = validateMethod("/api/bots", "POST");
    assert.equal(res?.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD, OPTIONS");
    assert.deepEqual(await res.json(), { error: "method_not_allowed", method: "POST", allow: ["GET", "HEAD", "OPTIONS"] });
  });
  test("DELETE /api/bots/:id → 405", () => {
    assert.equal(validateMethod("/api/bots/123", "DELETE")?.status, 405);
    assert.equal(validateMethod("/api/bots/123/", "put")?.status, 405);
  });
  test("GET and HEAD are allowed on both routes (null = carry on)", () => {
    for (const p of ["/api/bots", "/api/bots/", "/api/bots/123"]) {
      assert.equal(validateMethod(p, "GET"), null);
      assert.equal(validateMethod(p, "HEAD"), null);
      assert.equal(validateMethod(p, "OPTIONS"), null);
    }
  });
  test("unknown paths are not covered", () => {
    assert.equal(allowedMethods("/api/bots/1/runs"), null);
    assert.equal(allowedMethods("/v1/orgs"), null);
    assert.equal(validateMethod("/mcp", "POST"), null);
  });
});

describe("worker wiring (apex host)", () => {
  test("POST https://<apex>/api/bots → 405", async () => {
    const res = await call("https://harbor.example.com/api/bots", { method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD, OPTIONS");
  });
  test("DELETE https://<apex>/api/bots/123 → 405", async () => {
    const res = await call("https://harbor.example.com/api/bots/123", { method: "DELETE" });
    assert.equal(res.status, 405);
  });
  test("GET is not blocked: it passes through to the container", async () => {
    for (const u of ["https://harbor.example.com/api/bots", "https://harbor.example.com/api/bots/123"]) {
      const res = await call(u);
      assert.notEqual(res.status, 405);
    }
  });
  test("org subdomains are left to Harbor", async () => {
    const res = await call("https://acme.harbor.example.com/api/bots", { method: "POST" });
    assert.notEqual(res.status, 405);
  });
});
