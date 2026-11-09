import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { listOrbitTools, orbitEndpoint, orbitRoute } from "../src/orbit-mcp.ts";

const EP = "https://orbit.example.dev/mcp";

/** A fake Orbit MCP server that records every JSON-RPC method it was sent. */
function fakeOrbit(opts: { sse?: boolean; status?: number } = {}) {
  const methods: string[] = [];
  const send = async (req: Request) => {
    const body = (await req.json()) as { id?: number; method: string };
    methods.push(body.method);
    if (opts.status) return new Response("no", { status: opts.status });
    if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: 1, result: {} }, { headers: { "mcp-session-id": "s1" } });
    if (body.method === "tools/list") {
      const reply = { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "list_tasks", description: "List tasks", inputSchema: {} }, { description: "nameless" }] } };
      return opts.sse
        ? new Response(`event: message\ndata: ${JSON.stringify(reply)}\n\n`, { headers: { "content-type": "text/event-stream" } })
        : Response.json(reply);
    }
    return new Response(null, { status: 202 });
  };
  return { methods, send };
}

describe("Orbit MCP (H-NV1HH6)", () => {
  test("endpoint needs https and no credentials", () => {
    assert.equal(orbitEndpoint({}), null);
    assert.equal(orbitEndpoint({ ORBIT_MCP_URL: " " }), null);
    assert.equal(orbitEndpoint({ ORBIT_MCP_URL: "http://orbit.example.dev/mcp" }), null);
    assert.equal(orbitEndpoint({ ORBIT_MCP_URL: "https://u:p@orbit.example.dev/mcp" }), null);
    assert.equal(orbitEndpoint({ ORBIT_MCP_URL: "https://orbit.example.dev/mcp?token=x" }), null);
    assert.equal(orbitEndpoint({ ORBIT_MCP_URL: "https://orbit.example.dev/mcp/" }), EP);
  });

  test("lists tools only and never calls one (JSON and SSE)", async () => {
    for (const sse of [false, true]) {
      const o = fakeOrbit({ sse });
      const tools = await listOrbitTools(EP, o.send);
      assert.deepEqual(tools, [{ name: "list_tasks", description: "List tasks" }]);
      assert.deepEqual(o.methods, ["initialize", "notifications/initialized", "tools/list"]);
      assert.ok(!o.methods.includes("tools/call"));
    }
  });

  test("route: off when unset, tools when set, 502 on failure, 405 on POST", async () => {
    const url = "https://x/_intake/orbit";
    const off = await (await orbitRoute(new Request(url), {})).json();
    assert.equal(off.configured, false);
    assert.equal(off.readOnly, true);
    assert.equal(off.dataClass, "team");

    const on = await orbitRoute(new Request(url), { ORBIT_MCP_URL: EP }, fakeOrbit().send);
    assert.equal(on.status, 200);
    const body = await on.json();
    assert.equal(body.host, "orbit.example.dev");
    assert.equal(body.tools.length, 1);

    const down = await orbitRoute(new Request(url), { ORBIT_MCP_URL: EP }, fakeOrbit({ status: 500 }).send);
    assert.equal(down.status, 502);
    assert.equal((await down.json()).ok, false);

    assert.equal((await orbitRoute(new Request(url, { method: "POST" }), {})).status, 405);
  });
});
