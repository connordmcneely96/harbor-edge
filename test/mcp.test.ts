// 639E · MCP allowlist and read-only tool calls (src/mcp.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mcpServers, isReadOnly, listTools, callTool, checkPlan, mcpIntent, tokenVar, safeUrl } from "../src/mcp.ts";

/** A stand-in Streamable HTTP MCP server: one read-only search tool, one tool that writes. */
function stubServer(opts: { sse?: boolean; status?: number } = {}) {
  const seen: Array<{ method: string; params: unknown; auth: string | null; session: string | null }> = [];
  const tools = [
    { name: "search_templates", description: "Search Grok Bot templates", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, annotations: { readOnlyHint: true } },
    { name: "create_bot", description: "Create a bot", inputSchema: { type: "object" } },
  ];
  const send = async (req: Request) => {
    if (opts.status) return new Response("no", { status: opts.status });
    const msg = JSON.parse(await req.text()) as { id?: number; method: string; params?: Record<string, unknown> };
    seen.push({ method: msg.method, params: msg.params, auth: req.headers.get("authorization"), session: req.headers.get("mcp-session-id") });
    if (msg.id === undefined) return new Response(null, { status: 202 });
    let result: unknown = {};
    if (msg.method === "tools/list") result = { tools };
    if (msg.method === "tools/call") result = { content: [{ type: "text", text: `3 templates for "${(msg.params?.arguments as { query?: string })?.query}": Daily digest, Research bot, Inbox triage` }] };
    const body = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result });
    const headers: Record<string, string> = { "content-type": opts.sse ? "text/event-stream" : "application/json" };
    if (msg.method === "initialize") headers["mcp-session-id"] = "s-1";
    return new Response(opts.sse ? `event: message\ndata: ${body}\n\n` : body, { status: 200, headers });
  };
  return { send, seen };
}

const grok = { name: "grokbot", url: "https://mcp.grokbot.dev/mcp" };

describe("MCP allowlist (639E)", () => {
  test("MCP_SERVERS parses the allowlist and drops anything unsafe", () => {
    assert.deepEqual(mcpServers("grokbot=https://mcp.grokbot.dev/mcp, orbit=https://orbit.example.com/mcp/"), [grok, { name: "orbit", url: "https://orbit.example.com/mcp" }]);
    assert.deepEqual(mcpServers("bad=http://x.com/mcp,creds=https://u:p@x.com/mcp,q=https://x.com/mcp?token=1,Up Per=https://x.com,ok=https://ok.com/mcp,ok=https://dup.com"), [{ name: "ok", url: "https://ok.com/mcp" }]);
    assert.deepEqual(mcpServers(""), []);
    assert.equal(safeUrl("https://x.com/mcp#a"), null);
    assert.equal(tokenVar("grok-bot"), "MCP_TOKEN_GROK_BOT");
  });

  test("the read-only rule: annotations first, then the tool's name", () => {
    assert.equal(isReadOnly({ name: "search_templates" }), true);
    assert.equal(isReadOnly({ name: "create_bot" }), false);
    assert.equal(isReadOnly({ name: "delete-page" }), false);
    assert.equal(isReadOnly({ name: "get_guide", annotations: { readOnlyHint: false } }), false);
    assert.equal(isReadOnly({ name: "send_digest", annotations: { readOnlyHint: true } }), true, "the server's own read-only mark wins");
    assert.equal(isReadOnly({ name: "list_bots", annotations: { destructiveHint: true } }), false);
  });

  for (const sse of [false, true]) {
    test(`lists tools and calls a read-only one over ${sse ? "SSE" : "JSON"}, keeping the session and the token`, async () => {
      const s = stubServer({ sse });
      const tools = await listTools(grok, "tok", s.send);
      assert.deepEqual(tools.map((t) => [t.name, t.readOnly]), [["search_templates", true], ["create_bot", false]]);
      const r = await callTool(grok, "search_templates", { query: "inbox" }, "tok", s.send);
      assert.match(r.text, /3 templates for "inbox"/);
      assert.equal(r.isError, false);
      assert.ok(s.seen.every((x) => x.auth === "Bearer tok"));
      assert.ok(s.seen.filter((x) => x.method !== "initialize").every((x) => x.session === "s-1"));
    });
  }

  test("a write tool is refused before it is called", async () => {
    const s = stubServer();
    await assert.rejects(callTool(grok, "create_bot", { name: "x" }, undefined, s.send), /only runs read-only tools/);
    assert.ok(!s.seen.some((x) => x.method === "tools/call"), "tools/call never sent");
    await assert.rejects(callTool(grok, "nope", {}, undefined, s.send), /has no tool "nope"/);
  });

  test("a server that wants sign-in names the Worker secret to set", async () => {
    await assert.rejects(listTools(grok, undefined, stubServer({ status: 401 }).send), /MCP_TOKEN_GROKBOT/);
  });

  test("the model's pick is checked against the list: known, read-only, required arguments present", async () => {
    const tools = await listTools(grok, undefined, stubServer().send);
    assert.deepEqual(checkPlan({ tool: "search_templates", arguments: { query: "x" } }, tools), { tool: "search_templates", args: { query: "x" } });
    assert.equal(checkPlan({ tool: "search_templates", arguments: {} }, tools), null, "missing required query");
    assert.equal(checkPlan({ tool: "create_bot", arguments: {} }, tools), null, "write tool");
    assert.equal(checkPlan({ tool: "made_up", arguments: {} }, tools), null);
    assert.equal(checkPlan("search_templates", tools), null);
  });

  test("plain words: 'tools', 'ask grokbot: …', 'grokbot: …'", () => {
    assert.deepEqual(mcpIntent("tools", ["grokbot"]), { kind: "list" });
    assert.deepEqual(mcpIntent("list mcp tools", ["grokbot"]), { kind: "list" });
    assert.deepEqual(mcpIntent("ask grokbot: find a template for inbox triage", ["grokbot"]), { kind: "ask", server: "grokbot", question: "find a template for inbox triage" });
    assert.deepEqual(mcpIntent("grokbot, what guides cover routines?", ["grokbot"]), { kind: "ask", server: "grokbot", question: "what guides cover routines?" });
    assert.equal(mcpIntent("build this in harbor-edge", ["grokbot"]), null);
    assert.equal(mcpIntent("ask the notebook: x", ["grokbot"]), null);
  });
});
