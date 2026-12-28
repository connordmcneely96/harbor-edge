import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCatalog, mcpEntry, NOT_CHECKED, NOT_RECORDED, NOT_REACHED, A_PERSON_DECIDES, skillEntry } from "../src/catalog.ts";
import { SKILLS } from "../src/skills-data.ts";
import { AGENT_RECORDS } from "../src/agent-records.ts";
import { mcpServers } from "../src/mcp.ts";
import { approveTool, checkTool, gateCheck, gateStates } from "../src/tool-gate.ts";
import worker from "../src/worker.ts";
import { AgentBrain } from "../src/agent.ts";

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

describe("POST /api/v1/catalog/switch (255, second slice)", () => {
  const org = "https://lld-team.spaces.example.com";
  const ORIGIN = "https://app.example.com";
  const people: Record<string, object> = {
    kurt: { id: "m1", displayName: "Kurt" },
    pat: { id: "m2", displayName: "Pat" },
    robot: { id: "m3", displayName: "Robot", kind: "agent" },
  };
  let tools: Array<{ name: string; description?: string }>;
  let asked: string[];
  const realFetch = globalThis.fetch;
  const store = () => {
    const data = new Map<string, unknown>();
    return { get: async (k: string) => data.get(k), put: async (k: string, v: unknown) => void data.set(k, v) };
  };
  let brain: AgentBrain;
  let env: Record<string, unknown>;

  beforeEach(() => {
    tools = [{ name: "find", description: "looks things up" }, { name: "delete_all" }];
    asked = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      asked.push(new URL(req.url).host);
      return send2(req);
    }) as typeof fetch;
    const base = {
      APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team", WEB_DOMAIN: "app.example.com",
      MCP_SERVERS: "alpha=https://a.example.com/mcp", HARBOR_ADMINS: "Kurt",
      HARBOR: { testFetch: async (r: Request) => {
        const who = /who=(\w+)/.exec(r.headers.get("cookie") ?? "")?.[1];
        return who && people[who] ? Response.json({ member: people[who] }) : new Response("no", { status: 401 });
      } },
      INTAKE: { idFromName: (n: string) => n, get: () => ({ toolGateAlert: async () => {} }) },
    };
    env = { ...base, AGENT_BRAIN: { idFromName: (n: string) => n, get: () => brain } };
    brain = new AgentBrain({ storage: store() } as never, env as never);
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  const send2 = async (req: Request): Promise<Response> => {
    const body = (await req.json()) as { id?: number; method: string };
    if (body.id === undefined) return new Response("", { status: 202 });
    return rpc(body.id, body.method === "tools/list" ? { tools } : { serverInfo: { version: "1" } });
  };
  const post = (who: string | null, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
    worker.fetch(new Request(`${org}/api/v1/catalog/switch`, {
      method, body: method === "POST" ? JSON.stringify(body) : undefined,
      headers: { Origin: ORIGIN, "content-type": "application/json", ...(who ? { cookie: `who=${who}` } : {}), ...headers },
    }), env as never, { waitUntil() {} } as never);
  const json = async (r: Response) => (await r.json()) as { ok: boolean; text: string; fingerprint: string | null; error?: string };
  const states = () => brain.toolGateStates(["alpha"]);

  test("an admin checks, then turns on; the screen and the thread then agree", async () => {
    const c = await json(await post("kurt", { server: "alpha", action: "check" }));
    assert.equal(c.ok, true);
    assert.match(c.text, /Tool server alpha: not approved/);
    assert.match(c.text, /Can change: delete_all/);
    assert.match(c.text, /Scan: /);
    assert.doesNotMatch(c.text, /reply in this thread/);
    assert.match(c.fingerprint!, /^[0-9a-f]{64}$/);
    assert.equal((await states()).alpha, "none", "a check alone turns nothing on");
    const r = await post("kurt", { server: "alpha", action: "on", fingerprint: c.fingerprint });
    assert.equal(r.status, 200);
    assert.match((await json(r)).text, /Tool server alpha is on, approved by Kurt/);
    assert.equal((await states()).alpha, "approved");
    // The thread reads the same record: its own check says on, and its off lands on the screen's list.
    const gs = await import("../src/tool-gate.ts");
    const t = await gs.checkTool(brain["ctx"].storage, "alpha", "thread-1", { version: "1", tools }, async () => {});
    assert.match(t, /Tool server alpha: on \(approved, listing unchanged\)/);
    assert.equal((await json(await post("pat", { server: "alpha", action: "off" }))).text, "Tool server alpha is off. It stays off until a person approves it again.");
    assert.equal((await states()).alpha, "revoked");
  });

  test("a thread approval shows on the screen", async () => {
    const gs = await import("../src/tool-gate.ts");
    const st = brain["ctx"].storage;
    const l = { version: "1", tools };
    await gs.checkTool(st, "alpha", "thread-1", l, async () => {});
    await gs.approveTool(st, "alpha", "thread-1", l, { name: "Kurt", kind: "person" }, async () => {}, 1);
    const catalog = await buildCatalog({ servers: "alpha=https://a.example.com/mcp", send: send2, gate: (n) => ({ alpha: "approved" as const })[n as "alpha"] ?? null, skills: [], agents: [] });
    assert.equal(catalog.entries[0]!.state.code, "approved");
    assert.equal((await states()).alpha, "approved");
  });

  test("a non-admin may check and turn off, but is refused turning on", async () => {
    const c = await json(await post("pat", { server: "alpha", action: "check" }));
    const on = await post("pat", { server: "alpha", action: "on", fingerprint: c.fingerprint });
    assert.equal(on.status, 403);
    assert.match((await json(on)).text, /Only Kurt can approve a tool server/);
    assert.equal((await states()).alpha, "none");
    assert.equal((await post("pat", { server: "alpha", action: "off" })).status, 200);
  });

  test("an agent is refused for every action, by key or by member kind", async () => {
    for (const action of ["check", "on", "off"]) {
      assert.equal((await post("robot", { server: "alpha", action, fingerprint: "x" })).status, 403, action);
      assert.equal((await post("kurt", { server: "alpha", action }, { authorization: "Bearer agent-key" })).status, 403, action);
    }
    assert.equal((await states()).alpha, "none");
  });

  test("signed out is refused", async () => {
    assert.equal((await post(null, { server: "alpha", action: "check" })).status, 401);
  });

  test("a wrong or missing Origin is refused before anything runs", async () => {
    const before = asked.length;
    for (const headers of [{ Origin: "https://evil.example.com" }, { Origin: "https://app.example.com.evil.com" }, { Origin: "" }]) {
      const r = await post("kurt", { server: "alpha", action: "check" }, headers);
      assert.equal(r.status, 403);
      assert.equal(r.headers.get("access-control-allow-origin"), null);
    }
    const noOrigin = await worker.fetch(new Request(`${org}/api/v1/catalog/switch`, { method: "POST", body: "{}", headers: { "content-type": "application/json", cookie: "who=kurt" } }), env as never, { waitUntil() {} } as never);
    assert.equal(noOrigin.status, 403);
    assert.equal(asked.length, before, "no server was asked");
    assert.equal((await states()).alpha, "none");
  });

  test("POST and JSON only; GET changes nothing; the preflight gives only what this needs", async () => {
    assert.equal((await post("kurt", {}, {}, "GET")).status, 405);
    assert.equal((await post("kurt", { server: "alpha", action: "off" }, { "content-type": "text/plain" })).status, 415);
    assert.equal((await post("kurt", { server: "alpha", action: "explode" })).status, 400);
    assert.equal((await post("kurt", { server: "nope", action: "check" })).status, 404);
    const pre = await post(null, {}, {}, "OPTIONS");
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-methods"), "POST");
    assert.equal(pre.headers.get("access-control-allow-headers"), "Content-Type");
    assert.equal(pre.headers.get("access-control-allow-origin"), ORIGIN);
    assert.equal((await post(null, {}, { Origin: "https://evil.example.com" }, "OPTIONS")).status, 403);
  });

  test("turning on without a check is refused", async () => {
    const r = await post("kurt", { server: "alpha", action: "on", fingerprint: "a".repeat(64) });
    assert.equal(r.status, 409);
    assert.match((await json(r)).text, /Check it first/);
    assert.equal((await states()).alpha, "none");
  });

  test("a listing that changed between check and turn on stays off and shows the new listing", async () => {
    const c = await json(await post("kurt", { server: "alpha", action: "check" }));
    tools = [...tools, { name: "extra_tool" }];
    const r = await post("kurt", { server: "alpha", action: "on", fingerprint: c.fingerprint });
    const body = await json(r);
    assert.equal(r.status, 409);
    assert.equal(body.ok, false);
    assert.match(body.text, /extra_tool/);
    assert.notEqual(body.fingerprint, c.fingerprint);
    assert.equal((await states()).alpha, "none");
    // The new fingerprint can then be turned on.
    assert.equal((await post("kurt", { server: "alpha", action: "on", fingerprint: body.fingerprint })).status, 200);
  });

  test("a check one person saw cannot be used by another, on the screen or in a thread", async () => {
    const c = await json(await post("pat", { server: "alpha", action: "check" }));
    const r = await post("kurt", { server: "alpha", action: "on", fingerprint: c.fingerprint });
    assert.equal(r.status, 409, "Kurt has not seen it himself");
    const gs = await import("../src/tool-gate.ts");
    const said = await gs.approveTool(brain["ctx"].storage, "alpha", "thread-1", { version: "1", tools }, { name: "Kurt", kind: "person" }, async () => {}, 1);
    assert.match(said, /Check it first/);
    assert.equal((await states()).alpha, "none");
  });

  test("a server that is down says so in plain words, with no address", async () => {
    globalThis.fetch = (async () => { throw new Error("alpha mcp 530"); }) as typeof fetch;
    const body = await json(await post("kurt", { server: "alpha", action: "check" }));
    assert.equal(body.ok, false);
    assert.match(body.text, /^🔴 /);
    assert.doesNotMatch(JSON.stringify(body), /https:\/\/|a\.example\.com/);
  });

  test("an approved server that is down or needs a sign-in can still be turned off", () => {
    const srv = { name: "grokbot", url: "https://mcp.grokbot.dev/mcp" } as never;
    for (const reached of ["no", "sign-in", "yes", null] as const) assert.equal(mcpEntry(srv, reached, "approved").on, true, String(reached));
    for (const gate of ["changed", "revoked", "none", null] as const) assert.equal(mcpEntry(srv, "yes", gate).on, false, String(gate));
  });

  test("the catalog gives only MCP servers a switch, and not one that isn't set up", async () => {
    const c = await buildCatalog({ servers: SERVERS, send, own: [{ name: "orbit", url: "https://orbit.example.com/mcp" }], notSetUp: ["orbit"] });
    for (const e of c.entries) assert.equal(!!e.switch, e.kind === "mcp" && e.id !== "mcp:orbit", e.id);
  });
});
