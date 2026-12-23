// 640C · the agent-key door (src/door.ts) and its wiring in the Worker.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { doorKey, doorReplies, doorRequest, doorResponse, finishAnswered, isDoorDiscovery } from "../src/door.ts";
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

describe("an answer through the door finishes the job", () => {
  const post = (args: object, name = "post_message") => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const job = (id: string, state: string, root = "r1") => ({ id, agentId: "gem", state, createdAt: "2026-12-23T19:34:00Z", conversation: { spaceId: "s1", threadRootId: root } });
  const harbor = (invocations: unknown[], messages: unknown[]) => {
    const log: string[] = [];
    const ask = async (method: string, path: string, body?: { state?: string }) => {
      if (method === "POST") { log.push(`${path.split("/").slice(4).join("/")}${body?.state ? `:${body.state}` : ""}`); return Response.json({}); }
      return Response.json(path.includes("/threads/") ? { messages } : { invocations });
    };
    return { log, ask: ask as never };
  };
  const mine = { author: { memberId: "gem" }, postedAt: "2026-12-23T19:40:00Z" };
  test("only a reply in a thread counts", () => {
    assert.deepEqual(doorReplies(post({ spaceId: "s1", threadRoot: "r1", body: "x" })), [{ spaceId: "s1", threadRoot: "r1" }]);
    for (const b of [post({ spaceId: "s1", body: "x" }), post({ spaceId: "s1", threadRoot: "r1" }, "read_thread"), "junk"]) assert.deepEqual(doorReplies(b), []);
  });
  test("the job in that thread is taken and finished; others are left alone", async () => {
    const h = harbor([job("a", "pending"), job("b", "pending", "r2"), job("c", "waiting")], [mine]);
    assert.equal(await finishAnswered([{ spaceId: "s1", threadRoot: "r1" }], h.ask), 1);
    assert.deepEqual(h.log, ["a/ack", "a/update:done"]);
  });
  test("no message of its own after the ask, no finish", async () => {
    for (const messages of [[], [{ ...mine, author: { memberId: "connor" } }], [{ ...mine, postedAt: "2026-12-23T19:00:00Z" }]]) {
      const h = harbor([job("a", "pending")], messages);
      assert.equal(await finishAnswered([{ spaceId: "s1", threadRoot: "r1" }], h.ask), 0);
      assert.deepEqual(h.log, []);
    }
  });
  test("in the Worker: the reply goes through untouched, then the job is closed with the agent's own key", async () => {
    const seen: string[] = [], waits: Promise<unknown>[] = [];
    const HARBOR = { testFetch: async (r: Request) => {
      const path = new URL(r.url).pathname;
      seen.push(`${r.method} ${path} ${r.headers.get("authorization") === `Bearer ${KEY}`}`);
      if (path === "/mcp") return new Response("data: ok\n\n", { headers: { "content-type": "text/event-stream" } });
      return Response.json(path.includes("/threads/") ? { messages: [mine] } : { invocations: [job("a", "pending")] });
    } };
    const res = await worker.fetch(new Request(`${org}/mcp/k/${KEY}`, { method: "POST", body: post({ spaceId: "s1", threadRoot: "r1", body: "hi" }) }), { ...(env as object), HARBOR } as never, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never);
    assert.equal(await res.text(), "data: ok\n\n");
    await Promise.all(waits);
    assert.deepEqual(seen, ["POST /mcp true", "GET /v1/agent/invocations true", "GET /v1/spaces/s1/threads/r1 true", "POST /v1/agent/invocations/a/ack true", "POST /v1/agent/invocations/a/update true"]);
  });
});
