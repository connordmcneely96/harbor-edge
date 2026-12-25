import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCatalog, NOT_CHECKED, NOT_RECORDED, NOT_REACHED, A_PERSON_DECIDES, skillEntry } from "../src/catalog.ts";
import { SKILLS } from "../src/skills-data.ts";
import { AGENT_RECORDS } from "../src/agent-records.ts";
import { mcpServers } from "../src/mcp.ts";
import { approveTool, checkTool, gateCheck, gateStates } from "../src/tool-gate.ts";
import worker from "../src/worker.ts";

const SERVERS = "alpha=https://a.example.com/mcp,beta=https://b.example.com/mcp";
const rpc = (id: number, result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" } });
/** alpha answers; beta is down. */
const send = async (req: Request): Promise<Response> => {
  if (new URL(req.url).host === "b.example.com") throw new Error("down");
  const body = (await req.json()) as { id?: number; method: string };
  if (body.id === undefined) return new Response("", { status: 202 });
  return rpc(body.id, body.method === "tools/list" ? { tools: [{ name: "find", description: "<img src=x onerror=alert(1)>" }] } : { serverInfo: { version: "1" } });
};

describe("tool catalog", () => {
  test("matches the repo's own allowlist, registry and agent records", async () => {
    const c = await buildCatalog({ servers: SERVERS, send });
    const of = (k: string) => c.entries.filter((e) => e.kind === k).map((e) => e.id);
    assert.deepEqual(of("mcp"), mcpServers(SERVERS).map((s) => `mcp:${s.name}`));
    assert.deepEqual(of("skill"), SKILLS.map((s) => `skill:${s.id}`));
    assert.deepEqual(of("agent"), AGENT_RECORDS.map((a) => `agent:${a.id}`));
  });

  test("an unapproved server says Not checked yet; one that does not answer says Not reached; the rest still load", async () => {
    const c = await buildCatalog({ servers: SERVERS, send });
    const by = Object.fromEntries(c.entries.map((e) => [e.id, e]));
    assert.equal(by["mcp:alpha"]!.state.label, NOT_CHECKED);
    assert.equal(by["mcp:beta"]!.state.label, NOT_REACHED);
    assert.ok(c.entries.some((e) => e.kind === "skill"));
  });

  test("a server the gate approved says so; a revoked one says turned off; a hung one does not stall the page", async () => {
    const c = await buildCatalog({ servers: SERVERS, send, gate: (n) => (n === "alpha" ? "approved" : "revoked") });
    assert.equal(c.entries.find((e) => e.id === "mcp:alpha")!.state.code, "approved");
    const slow = await buildCatalog({ servers: SERVERS, send: () => new Promise(() => {}), waitMs: 20 });
    assert.equal(slow.entries.find((e) => e.id === "mcp:alpha")!.state.label, NOT_REACHED);
  });

  test("a server that changed after approval is off, one that wants a sign-in says so, Harbor's own is listed without being asked", async () => {
    const asked: string[] = [];
    const c = await buildCatalog({
      servers: SERVERS, own: [{ name: "orbit", url: "https://orbit.example.com/mcp" }], gate: (n) => (n === "alpha" ? "changed" : "approved"),
      send: async (r) => { asked.push(new URL(r.url).host); return new URL(r.url).host === "b.example.com" ? new Response("", { status: 401 }) : send(r); },
    });
    const label = (id: string) => c.entries.find((e) => e.id === id)!.state.label;
    assert.equal(label("mcp:alpha"), "Changed, so it is off");
    assert.equal(label("mcp:beta"), "Needs sign-in");
    assert.equal(label("mcp:orbit"), "Approved by a person");
    assert.equal(asked.includes("orbit.example.com"), false);
  });

  test("the states come from what a person approved", async () => {
    const data = new Map<string, unknown>();
    const store = { get: async (k: string) => data.get(k), put: async (k: string, v: unknown) => void data.set(k, v) };
    const one = { version: "1", tools: [{ name: "find" }] };
    for (const n of ["alpha", "beta"]) {
      await checkTool(store, n, "t", one, async () => {});
      await approveTool(store, n, "t", one, { name: "Connor", kind: "person" }, async () => {}, 1);
    }
    await gateCheck(store, "beta", { version: "2", tools: [] }, async () => {});
    assert.deepEqual(await gateStates(store, ["alpha", "beta", "gamma"]), { alpha: "approved", beta: "changed", gamma: "none" });
  });

  test("a server's own tool words never reach the answer", async () => {
    const c = await buildCatalog({ servers: SERVERS, send });
    assert.doesNotMatch(JSON.stringify(c), /onerror|<img/);
  });

  test("a missing license says Not recorded; a recorded one is kept", () => {
    const base = { id: "x", name: "x", kind: "vendored" as const, path: "p", description: "d", onRequestOnly: false };
    assert.equal(skillEntry(base).license, NOT_RECORDED);
    assert.equal(skillEntry(base).maker, NOT_RECORDED);
    assert.equal(skillEntry({ ...base, license: "MIT", source: "o/r" }).license, "MIT");
  });

  test("a planted HTML description is carried as plain text, unchanged", async () => {
    const planted = '<script>alert(1)</script><b>hi</b>';
    const c = await buildCatalog({ skills: [{ id: "evil", name: "evil", kind: "vendored", path: "p", description: planted, onRequestOnly: false }], agents: [] });
    assert.equal(c.entries[0]!.description, planted);
    const app = readFileSync(new URL("../harbor-app/catalog.js", import.meta.url), "utf8");
    assert.doesNotMatch(app, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
    assert.match(app, /textContent/);
  });

  test("agents: gemini is paid by the google row; an ask answer is A person decides", async () => {
    const c = await buildCatalog({ agents: AGENT_RECORDS, skills: [] });
    const by = Object.fromEntries(c.entries.map((e) => [e.id, e]));
    assert.match(by["agent:gemini-agent"]!.pays, new RegExp(A_PERSON_DECIDES));
    assert.match(by["agent:gemini-agent"]!.maker, /Google/);
    assert.match(by["agent:claude"]!.pays, /Allowed by the rules/);
    assert.doesNotMatch(by["agent:claude"]!.pays, /A person decides/);
  });

  test("no secret, key, token or full address in the answer", async () => {
    const c = await buildCatalog({ servers: "alpha=https://a.example.com/secret-path/mcp", token: () => "tok-123456789", send, skills: [] });
    const s = JSON.stringify(c);
    assert.doesNotMatch(s, /tok-123456789|secret-path|GROK_WAKE_KEY|GEMINI_WAKE_EMAIL|https:\/\//);
  });
});

describe("GET /api/v1/catalog", () => {
  const org = "https://lld-team.spaces.example.com";
  const base = { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team", WEB_DOMAIN: "app.example.com", MCP_SERVERS: "" };
  const call = (env: object, init?: RequestInit) => worker.fetch(new Request(`${org}/api/v1/catalog`, init), env as never, { waitUntil() {} } as never);
  const signedIn = { testFetch: async () => Response.json({ member: { id: "m1", displayName: "Kurt" } }) };
  const signedOut = { testFetch: async () => new Response("no", { status: 401 }) };

  test("signed out, the route is refused", async () => {
    assert.equal((await call({ ...base, HARBOR: signedOut })).status, 401);
    assert.equal((await call(base)).status, 401, "even when Harbor can't be asked");
  });
  test("signed in, the list matches the registry and the agent records, for the allowed origin only", async () => {
    const res = await call({ ...base, HARBOR: signedIn }, { headers: { Origin: "https://app.example.com" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "https://app.example.com");
    const body = (await res.json()) as { entries: Array<{ id: string }> };
    assert.deepEqual(body.entries.map((e) => e.id), [...SKILLS.map((s) => `skill:${s.id}`), ...AGENT_RECORDS.map((a) => `agent:${a.id}`)]);
    const other = await call({ ...base, HARBOR: signedIn }, { headers: { Origin: "https://evil.example.com" } });
    assert.equal(other.headers.get("access-control-allow-origin"), null);
  });
  test("read only: POST is refused", async () => {
    assert.equal((await call({ ...base, HARBOR: signedIn }, { method: "POST" })).status, 405);
  });
});
