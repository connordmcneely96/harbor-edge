// 630U: one tracker, one ID — the pure parts (IDs, OAuth forms, MCP replies, the Sprints item).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { authorizeUrl, callTool, exchangeCode, parseTrackerId, readRpc, refreshTokens, sprintItem, sprintsBase, trackerId, SprintsAuthError } from "../src/sprints.ts";
import { repoCommand } from "../src/agent.ts";

describe("tracker IDs", () => {
  test("short, stable and readable", () => {
    const id = "url:https://x.ai/bot/guides|harbor-edge";
    assert.match(trackerId(id), /^H-[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.equal(trackerId(id), trackerId(id));
    assert.notEqual(trackerId(id), trackerId("url:https://x.ai/bot/guides|Nexus-Prime-AI-OS"));
  });
  test("few collisions across a thousand items", () => {
    const ids = new Set(Array.from({ length: 1000 }, (_, i) => trackerId(`url:https://example.com/${i}|harbor-edge`)));
    assert.ok(ids.size >= 999);
  });
  test("typed forms parse back, ambiguous letters fold", () => {
    const tid = trackerId("x:123");
    assert.equal(parseTrackerId(tid), tid);
    assert.equal(parseTrackerId(tid.toLowerCase()), tid);
    assert.equal(parseTrackerId(tid.slice(2)), tid);
    assert.equal(parseTrackerId("H-0OIL11"), "H-001111");
    assert.equal(parseTrackerId("H-ABCDEFG"), null);
    assert.equal(parseTrackerId("url:https://x"), null);
  });
  test("trace and connect are commands", () => {
    assert.deepEqual(repoCommand("@LLD Agent trace H-7K2Q9F", "LLD Agent"), { kind: "trace", id: "H-7K2Q9F" });
    assert.deepEqual(repoCommand("where is h-7k2q9f?"), { kind: "trace", id: "h-7k2q9f" });
    assert.deepEqual(repoCommand("connect sprints"), { kind: "connect" });
    assert.deepEqual(repoCommand("connect nexus sprints please"), { kind: "connect" });
  });
});

describe("Sprints connection", () => {
  test("only an https base without credentials", () => {
    assert.equal(sprintsBase({ KNOWLEDGE_MCP_URL: "https://knowledge-mcp.example.workers.dev/" }), "https://knowledge-mcp.example.workers.dev");
    assert.equal(sprintsBase({ KNOWLEDGE_MCP_URL: "http://k.example.dev" }), null);
    assert.equal(sprintsBase({ KNOWLEDGE_MCP_URL: "https://u:p@k.example.dev" }), null);
    assert.equal(sprintsBase({}), null);
  });
  test("authorize URL is a PKCE public-client request", async () => {
    const u = new URL(await authorizeUrl("https://k.example.dev", "https://spaces.example.com/_intake/sprints/callback", "st", "verifier-verifier-verifier-verifier-verifier"));
    assert.equal(u.pathname, "/authorize");
    assert.equal(u.searchParams.get("client_id"), "harbor-edge");
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.match(u.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(u.searchParams.get("state"), "st");
  });
  test("code exchange and refresh send the right forms and keep the old refresh token if none comes back", async () => {
    const seen = [];
    const send = async (r) => (seen.push(Object.fromEntries(new URLSearchParams(await r.text()))), Response.json({ access_token: "a1", expires_in: 3600, ...(seen.length === 1 ? { refresh_token: "r1" } : {}) }));
    const t1 = await exchangeCode("https://k.example.dev", "c0de", "ver", "https://cb", send);
    assert.deepEqual(seen[0], { client_id: "harbor-edge", grant_type: "authorization_code", code: "c0de", code_verifier: "ver", redirect_uri: "https://cb" });
    assert.equal(t1.refresh, "r1");
    const t2 = await refreshTokens("https://k.example.dev", "r1", send);
    assert.equal(seen[1].grant_type, "refresh_token");
    assert.equal(t2.refresh, "r1");
    await assert.rejects(refreshTokens("https://k", "r", async () => Response.json({ error: "invalid_grant" }, { status: 400 })), /Sprints sign-in 400: invalid_grant/);
  });
});

describe("MCP calls", () => {
  test("replies parse from JSON and from server-sent events", () => {
    assert.equal(readRpc("application/json", JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [] } }), 2).id, 2);
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\\"ok\\":true}"}]}}\n\n';
    assert.equal(readRpc("text/event-stream", sse, 2).result.content[0].text, '{"ok":true}');
    assert.equal(readRpc("text/event-stream", sse, 9), null);
  });
  test("initialize, initialized, tools/call with the session id and bearer token", async () => {
    const calls = [];
    const send = async (r) => {
      const body = JSON.parse(await r.text());
      calls.push({ method: body.method, session: r.headers.get("mcp-session-id"), auth: r.headers.get("authorization") });
      if (body.method === "initialize") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      assert.equal(body.params.name, "seed_knowledge");
      return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, id: "uuid-1" }) }] } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
    };
    const out = await callTool("https://k.example.dev", "tok", "seed_knowledge", { title: "t", description: "d" }, send);
    assert.equal(out.id, "uuid-1");
    assert.deepEqual(calls.map((c) => c.method), ["initialize", "notifications/initialized", "tools/call"]);
    assert.equal(calls[2].session, "s-1");
    assert.ok(calls.every((c) => c.auth === "Bearer tok"));
  });
  test("a 401 is an auth error; a refused tool is an error", async () => {
    await assert.rejects(callTool("https://k", "tok", "x", {}, async () => new Response("", { status: 401 })), SprintsAuthError);
    const refuse = async (r) => {
      const body = JSON.parse(await r.text());
      if (body.method !== "tools/call") return new Response(body.id ? JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }) : null, { status: body.id ? 200 : 202, headers: { "content-type": "application/json" } });
      return Response.json({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "not_found" }) }] } });
    };
    await assert.rejects(callTool("https://k", "tok", "update_sprint_status", { id: "nope", status: "done" }, refuse), /not_found/);
  });
});

describe("the Sprints item", () => {
  test("ID leads the title; Harbor-loop sprint; links in the description", () => {
    const tid = trackerId("url:https://every.app|Nexus-Prime-AI-OS");
    const it = sprintItem(tid, { title: "Integrate EveryApp CLI", priority: "P0", lane: "engine", session: "S6", harborId: "url:https://every.app|Nexus-Prime-AI-OS", issueUrl: "https://github.com/o/r/issues/47", cardUrl: "https://lld.example.com/s/1/m/2", summary: "A CLI." });
    assert.equal(it.title, `${tid} · Integrate EveryApp CLI`);
    assert.equal(it.sprint_number, 630);
    assert.equal(it.status, "in_progress");
    assert.equal(it.priority, 1);
    assert.equal(it.category, "harbor-card");
    assert.match(it.description, /Issue: https:\/\/github\.com\/o\/r\/issues\/47/);
    assert.match(it.description, new RegExp(`Tracker ID: ${tid}`));
    assert.ok(it.tags.includes(tid));
  });
});
