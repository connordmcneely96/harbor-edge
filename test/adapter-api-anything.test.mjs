import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { apiAnythingAdapter, toMcpTool, buildRequest, toolName } from "../src/adapter/api-anything.ts";

const op = {
  id: "example.com/items/get",
  site: "https://example.com",
  description: "Get an item",
  method: "GET",
  path: "/items/{id}",
  params: [
    { name: "id", in: "path", required: true, description: "Item id" },
    { name: "lang", in: "query", required: false },
  ],
  transport: "http",
};

describe("api-anything adapter", () => {
  test("registry entry: MCP adapter, metadata only, no secrets", () => {
    assert.equal(apiAnythingAdapter.name, "api-anything");
    assert.equal(apiAnythingAdapter.type, "adapter");
    assert.equal(apiAnythingAdapter.protocol, "mcp");
    assert.equal(apiAnythingAdapter.status, "metadata");
    assert.deepEqual(apiAnythingAdapter.perms.secrets, []);
  });

  test("toMcpTool: sanitized name, schema with required params", () => {
    const t = toMcpTool(op);
    assert.equal(t.name, "example_com_items_get");
    assert.deepEqual(t.inputSchema.required, ["id"]);
    assert.deepEqual(Object.keys(t.inputSchema.properties), ["id", "lang"]);
    assert.equal(toolName({ id: "///" }), "operation");
  });

  test("buildRequest: fills path and query, encodes values", () => {
    assert.deepEqual(buildRequest(op, { id: "a b", lang: "en" }), { url: "https://example.com/items/a%20b?lang=en", method: "GET" });
  });

  test("buildRequest: body params become JSON", () => {
    const post = { ...op, method: "POST", path: "/items", params: [{ name: "title", in: "body", required: true }] };
    assert.deepEqual(buildRequest(post, { title: "x" }), { url: "https://example.com/items", method: "POST", body: '{"title":"x"}' });
  });

  test("buildRequest: refuses missing params, http sites and off-site paths", () => {
    assert.throws(() => buildRequest(op, {}), /missing required/);
    assert.throws(() => buildRequest({ ...op, site: "http://example.com" }, { id: "1" }), /https/);
    assert.throws(() => buildRequest({ ...op, path: "//evil.test/x", params: [] }, {}), /leaves/);
  });
});
