import { test, describe } from "node:test";
import assert from "node:assert/strict";
import worker, { GROKBOT_TEMPLATES } from "../src/worker.ts";

const KEY = "test-internal-key";
const env = { APEX_DOMAIN: "harbor.example.com", HARBOR_INTERNAL_KEY: KEY };
const URL_ = "https://harbor.example.com/api/grokbot/templates";
const call = (init, e = env, url = URL_) => worker.fetch(new Request(url, init), e, { waitUntil() {} });
const auth = { headers: { Authorization: `Bearer ${KEY}` } };

describe("GET /api/grokbot/templates (Grok Bot template registry)", () => {
  test("with the key: 200 JSON list, every entry has id, name, description, type", async () => {
    const res = await call(auth);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    const body = await res.json();
    assert.ok(Array.isArray(body.templates) && body.templates.length >= 1);
    for (const t of body.templates) {
      for (const k of ["id", "name", "description", "type"]) {
        assert.equal(typeof t[k], "string", `${k} on ${t.id}`);
        assert.ok(t[k].length > 0);
      }
    }
    assert.equal(body.count, body.templates.length);
    assert.deepEqual(body.templates, GROKBOT_TEMPLATES);
  });

  test("includes the Grok Bot sample template", async () => {
    const body = await (await call(auth)).json();
    const sample = body.templates.find((t) => t.id === "1");
    assert.deepEqual(
      { id: sample.id, name: sample.name, description: sample.description, type: sample.type },
      { id: "1", name: "Marketing Prompt", description: "For social media content generation", type: "prompt" },
    );
  });

  test("ids are unique", () => {
    assert.equal(new Set(GROKBOT_TEMPLATES.map((t) => t.id)).size, GROKBOT_TEMPLATES.length);
  });

  test("no key, wrong key, or key in the wrong scheme: 401", async () => {
    assert.equal((await call()).status, 401);
    assert.equal((await call({ headers: { Authorization: "Bearer nope" } })).status, 401);
    assert.equal((await call({ headers: { Authorization: KEY } })).status, 401);
  });

  test("HARBOR_INTERNAL_KEY unset: 503, never open", async () => {
    const res = await call(auth, { APEX_DOMAIN: "harbor.example.com" });
    assert.equal(res.status, 503);
  });

  test("non-GET methods get 405", async () => {
    const res = await call({ method: "POST", ...auth });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  });
});
