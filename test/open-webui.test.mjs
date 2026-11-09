import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.ts";
import { OPEN_WEBUI_IMAGE, openWebUIUrl } from "../src/open-webui.ts";

const base = { APEX_DOMAIN: "harbor.example.com" };
const URL_ = "https://harbor.example.com/open-webui";
const call = (env, init) => worker.fetch(new Request(URL_, init), env, { waitUntil() {} });

describe("GET /open-webui (Open WebUI entry point)", () => {
  test("not configured: 503 JSON with the image and env var names, no secret values", async () => {
    const res = await call({ ...base, OPENAI_API_KEY: "sk-should-not-leak" });
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes("sk-should-not-leak"));
    const body = JSON.parse(text);
    assert.equal(body.configured, false);
    assert.equal(body.image, "ghcr.io/open-webui/open-webui:main");
    assert.deepEqual(body.env.map((e) => e.name), ["OLLAMA_BASE_URL", "OPENAI_API_KEY"]);
  });

  test("configured: 302 to OPEN_WEBUI_URL", async () => {
    const res = await call({ ...base, OPEN_WEBUI_URL: "https://webui.example.com/" });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://webui.example.com/");
  });

  test("only https without credentials counts as configured", () => {
    assert.equal(openWebUIUrl({ OPEN_WEBUI_URL: "http://webui.example.com" }), null);
    assert.equal(openWebUIUrl({ OPEN_WEBUI_URL: "https://u:p@webui.example.com" }), null);
    assert.equal(openWebUIUrl({ OPEN_WEBUI_URL: "javascript:alert(1)" }), null);
    assert.equal(openWebUIUrl({ OPEN_WEBUI_URL: " " }), null);
  });

  test("other methods: 405 with Allow", async () => {
    const res = await call(base, { method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  });

  test("setup.sh references the image (via the embedded module)", () => {
    assert.ok(readFileSync("setup.sh", "utf8").includes(OPEN_WEBUI_IMAGE));
  });

  test("harbor.config.env documents the variables and holds no OpenAI key value", () => {
    const cfg = readFileSync("harbor.config.env", "utf8");
    assert.match(cfg, /^OLLAMA_BASE_URL=/m);
    assert.match(cfg, /OPENAI_API_KEY/);
    assert.doesNotMatch(cfg, /^OPENAI_API_KEY=/m);
  });
});
