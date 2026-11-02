import { test, describe } from "node:test";
import assert from "node:assert/strict";
import worker, { TEMPLATES } from "../src/worker.ts";

const env = { APEX_DOMAIN: "harbor.example.com" };
const call = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });

describe("GET /_templates (AI template library)", () => {
  test("returns 200 with a templates array holding at least one named template", async () => {
    const res = await call("https://harbor.example.com/_templates");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    const body = await res.json();
    assert.ok(Array.isArray(body.templates));
    assert.ok(body.templates.length >= 1);
    for (const t of body.templates) {
      assert.equal(typeof t.id, "string");
      assert.equal(typeof t.name, "string");
      assert.ok(t.name.length > 0);
    }
    assert.deepEqual(body.templates, TEMPLATES);
  });

  test("template ids are unique", () => {
    assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  });

  test("non-GET methods get 405", async () => {
    const res = await call("https://harbor.example.com/_templates", { method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  });
});
