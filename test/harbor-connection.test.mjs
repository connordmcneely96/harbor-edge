// 639G · apps/open-webui/harbor_connection.py: which saved Open WebUI settings Harbor changes at start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const NEW = "http://models.harbor.internal/v1";
const REST = "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1";
const OLD = "https://gateway.ai.cloudflare.com/v1/acct/default/workers-ai/v1";
const CONFIGS = { 0: { enable: true, model_ids: ["m"] } };
const plan = (rows) => JSON.parse(execFileSync("python3", ["-c",
  "import json,sys; from harbor_connection import plan; print(json.dumps(plan(*json.load(sys.stdin))))"],
  { cwd: "apps/open-webui", input: JSON.stringify([rows, NEW, "k2", CONFIGS]), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } }));

test("an old Harbor connection moves to the new address, key and header; a person's own connection stays", () => {
  const out = plan({
    "openai.api_base_urls": ["https://mine.example/v1", OLD],
    "openai.api_keys": ["mine", "k1"],
    "openai.api_configs": { 0: { enable: false }, 1: { enable: true, model_ids: ["picked"], headers: { "cf-aig-authorization": "Bearer x", "x-mine": "1" } } },
  });
  assert.deepEqual(out["openai.api_base_urls"], ["https://mine.example/v1", NEW]);
  assert.deepEqual(out["openai.api_keys"], ["mine", "k2"]);
  assert.deepEqual(out["openai.api_configs"], {
    0: { enable: false },
    1: { enable: true, model_ids: ["picked"], headers: { "x-mine": "1" } },
  });
});
test("nothing changes when it is current, or when Harbor's connection was removed", () => {
  assert.deepEqual(plan({ "openai.api_base_urls": [NEW], "openai.api_keys": ["k2"], "openai.api_configs": { 0: { ...CONFIGS[0], headers: {} } } }), {});
  assert.deepEqual(plan({ "openai.api_base_urls": ["https://mine.example/v1"], "openai.api_keys": ["mine"], "openai.api_configs": {} }), {});
});
test("yesterday's address and its document-search copy both move inside", () => {
  const out = plan({ "openai.api_base_urls": [REST], "openai.api_keys": ["k1"], "openai.api_configs": { 0: { enable: true, model_ids: ["m"], headers: { "cf-aig-gateway-id": "default" } } }, "rag.embedding_engine": "openai", "rag.openai.api_base_url": REST, "rag.openai.api_key": "k1" });
  assert.deepEqual(out["openai.api_base_urls"], [NEW]);
  assert.deepEqual(out["openai.api_configs"][0].headers, {});
  assert.equal(out["rag.openai.api_base_url"], NEW);
});
test("document search moves off OpenAI only when no key was set there", () => {
  const rag = (key) => plan({ "rag.embedding_engine": "openai", "rag.openai.api_base_url": "https://api.openai.com/v1", "rag.openai.api_key": key });
  assert.deepEqual(rag(""), { "rag.openai.api_base_url": NEW, "rag.openai.api_key": "k2" });
  assert.deepEqual(rag("sk-mine"), {});
});
