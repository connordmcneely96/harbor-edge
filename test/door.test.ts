// 640C · the agent-key door (src/door.ts) and its wiring in the Worker.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { doorKey, doorRequest, doorResponse, isDoorDiscovery } from "../src/door.ts";
import worker from "../src/worker.ts";

const KEY = "rbk_" + "A".repeat(20) + "b-_" + "9".repeat(20); // 43 chars after the prefix
const env = { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team" } as never;
const org = "https://lld-team.spaces.example.com";
const call = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), env, { waitUntil() {} } as never);

describe("door address", () => {
  test("only an exact rbk_ key shape opens it", () => {
    assert.equal(KEY.length, 47);
    assert.equal(doorKey(`/mcp/k/${KEY}`), KEY);
    assert.equal(doorKey("/mcp"), null);
    assert.equal(doorKey(`/mcp/k/${KEY}/extra`), null);
    assert.equal(doorKey(`/mcp/k/${KEY.slice(0, -1)}`), null, "too short");
    assert.equal(doorKey(`/mcp/k/sk-${KEY.slice(4)}`), null, "not an agent key");
    assert.equal(doorKey(`/mcp/k/${KEY.slice(0, -1)}%`), null);
  });
  test("its sign-in discovery addresses are recognised (and answered 404)", () => {
    assert.equal(isDoorDiscovery(`/.well-known/oauth-protected-resource/mcp/k/${KEY}`), true);
    assert.equal(isDoorDiscovery(`/.well-known/oauth-authorization-server/mcp/k/${KEY}`), true);
    assert.equal(isDoorDiscovery("/.well-known/oauth-protected-resource"), false, "people's own sign-in stays");
    assert.equal(isDoorDiscovery("/.well-known/oauth-protected-resource/mcp"), false);
  });
});

describe("door request and response", () => {
  test("becomes /mcp with the key as bearer, no cookie, same method and body", async () => {
    const r = doorRequest(new Request(`${org}/mcp/k/${KEY}?x=1`, { method: "POST", headers: { cookie: "s=admin", authorization: "Bearer other", accept: "application/json, text/event-stream" }, body: '{"jsonrpc":"2.0"}' }), KEY);
    const u = new URL(r.url);
    assert.equal(u.pathname, "/mcp");
    assert.equal(u.host, "lld-team.spaces.example.com");
    assert.ok(!r.url.includes(KEY), "the key is not in the address that goes on");
    assert.equal(r.headers.get("authorization"), `Bearer ${KEY}`);
    assert.equal(r.headers.get("cookie"), null);
    assert.equal(r.headers.get("accept"), "application/json, text/event-stream");
    assert.equal(r.method, "POST");
    assert.equal(await r.text(), '{"jsonrpc":"2.0"}');
    const g = doorRequest(new Request(`${org}/mcp/k/${KEY}`, { method: "GET" }), KEY);
    assert.equal(g.method, "GET");
  });
  test("a 401 loses its sign-in pointer; other responses pass untouched", async () => {
    const r401 = doorResponse(new Response('{"error":"unauthorized"}', { status: 401, headers: { "WWW-Authenticate": 'Bearer resource_metadata="x"', "content-type": "application/json" } }));
    assert.equal(r401.status, 401);
    assert.equal(r401.headers.get("www-authenticate"), null);
    assert.equal(r401.headers.get("content-type"), "application/json");
    assert.equal(await r401.text(), '{"error":"unauthorized"}');
    const ok = new Response("data: x\n\n", { headers: { "content-type": "text/event-stream" } });
    assert.equal(doorResponse(ok), ok, "an SSE stream is the same object, never rebuilt");
  });
});

describe("door in the Worker", () => {
  test("a bad key, the apex host, or no org: 404 and no sign-in pointer", async () => {
    for (const url of [`${org}/mcp/k/nope`, `https://spaces.example.com/mcp/k/${KEY}`, `${org}/.well-known/oauth-protected-resource/mcp/k/${KEY}`]) {
      const res = await call(url, { method: "POST", body: "{}" });
      assert.equal(res.status, 404, url);
      assert.equal(res.headers.get("www-authenticate"), null);
    }
    const noOrg = await worker.fetch(new Request(`${org}/mcp/k/${KEY}`, { method: "POST", body: "{}" }), { APEX_DOMAIN: "spaces.example.com" } as never, { waitUntil() {} } as never);
    assert.equal(noOrg.status, 404);
  });
  test("a good key on the org host goes on to Harbor as /mcp (the test stub has no container, so 503)", async () => {
    const res = await call(`${org}/mcp/k/${KEY}`, { method: "POST", body: "{}" });
    assert.equal(res.status, 503);
    assert.match(await res.text(), /Harbor is starting or unavailable/);
  });
});
