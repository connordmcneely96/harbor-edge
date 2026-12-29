// Circuit breaker in use: models and tool servers (runway 261, second slice).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { AgentBrain } from "../src/agent.ts";
import { BudgetError } from "../src/models.ts";
import {
  SPRINTS, ask as askOne, report as reportOne, breakerStatusLine, countsAsFailure, guarded, loadBreakers, mcpName, modelName, verdictOf,
} from "../src/breaker-use.ts";
import { createBreakers } from "../src/breaker.ts";
import { approveTool, checkTool } from "../src/tool-gate.ts";

function intakeWith(env: Record<string, unknown> = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", NTFY_TOPIC: "t", ...env } as never);
  return { brain, kv };
}

/** Phone alerts sent through notify (ntfy). */
function captureAlerts() {
  const alerts: string[] = [];
  globalThis.fetch = (async (r: Request) => {
    alerts.push(r.headers.get("title") ?? "");
    return new Response("ok");
  }) as typeof fetch;
  return alerts;
}

type Mcp = { mcpAnswer(mi: { kind: "list" } | { kind: "ask"; server: string; question: string }, servers: { name: string; url: string }[]): Promise<string> };

/** The LLD Agent wired to a real IntakeBrain, with a planted set of MCP servers and a model. */
function agentWith(intake: IntakeBrain, opts: { dead: Set<string>; modelError?: () => Error | null; calls: Record<string, number> }) {
  const env = {
    AGENT_ORG: "lld-team",
    MCP_SERVERS: "dead=https://dead.example.com/mcp,live=https://live.example.com/mcp",
    AI: {
      run: async () => {
        const e = opts.modelError?.();
        if (e) throw e;
        return { response: '{"tool": "search_templates", "arguments": {"query": "x"}}', usage: { prompt_tokens: 1, completion_tokens: 1 } };
      },
    },
    INTAKE: { idFromName: (n: string) => n, get: () => intake },
  };
  const kept = new Map<string, unknown>(); // the agent's own storage: the tool gate keeps its approvals here
  const store = { get: async (k: string) => kept.get(k), put: async (k: string, v: unknown) => void kept.set(k, v) };
  const ctx = { storage: { ...store, getAlarm: async () => null, setAlarm: async () => {} } };
  const agent = new AgentBrain(ctx as never, env as never) as unknown as Mcp & { complete(s: string, h: unknown[]): Promise<string> };
  const alertFetch = globalThis.fetch;
  globalThis.fetch = (async (req: Request) => {
    if (!new URL(req.url).host.endsWith("example.com")) return alertFetch(req); // phone alerts go to the capture
    const host = new URL(req.url).host;
    const name = host.split(".")[0]!;
    const msg = JSON.parse(await req.text()) as { id?: number; method: string };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    opts.calls[name] = (opts.calls[name] ?? 0) + (msg.method === "tools/list" || msg.method === "tools/call" ? 1 : 0);
    if (opts.dead.has(name) && msg.method !== "initialize") return new Response("down", { status: 503 });
    let result: unknown = {};
    if (msg.method === "tools/list") result = { tools: [TOOL] };
    if (msg.method === "tools/call") result = { content: [{ type: "text", text: "found 2 templates" }] };
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (msg.method === "initialize") headers["mcp-session-id"] = "s";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), { status: 200, headers });
  }) as typeof fetch;
  const approveAll = async () => {
    const listing = { version: "", tools: [TOOL] };
    for (const name of ["dead", "live"]) {
      await checkTool(store, name, "t", listing, async () => {});
      await approveTool(store, name, "t", listing, { name: "Connor", kind: "person" }, async () => {}, 1);
    }
  };
  return { agent, approveAll, restore: () => { globalThis.fetch = realFetch; } };
}

const TOOL = { name: "search_templates", description: "Search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, annotations: { readOnlyHint: true } };
const servers = [{ name: "dead", url: "https://dead.example.com/mcp" }, { name: "live", url: "https://live.example.com/mcp" }];

describe("what counts as a failure", () => {
  test("no answer, a timeout, a 5xx and a 429 from the provider count", () => {
    assert.equal(countsAsFailure({ value: "" }), true);
    assert.equal(countsAsFailure({ value: { text: "  ", usd: 0 } }), true);
    assert.equal(countsAsFailure({ value: null }), true);
    assert.equal(countsAsFailure({ error: new Error("Sprints seed_knowledge: no reply") }), true);
    assert.equal(countsAsFailure({ error: Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" }) }), true);
    assert.equal(countsAsFailure({ error: new Error("dead tools/list 503") }), true);
    assert.equal(countsAsFailure({ error: Object.assign(new Error("Gemini 500: oops"), { status: 500 }) }), true);
    assert.equal(countsAsFailure({ error: Object.assign(new Error("Gemini 429: quota"), { status: 429 }) }), true);
    assert.equal(countsAsFailure({ error: new TypeError("fetch failed") }), true);
  });

  test("spending limit, missing sign-in, data rule, bad question and a tool's own error do not", () => {
    assert.equal(countsAsFailure({ error: new BudgetError("AI Gateway refused lld.answer: 429 spend limit") }), false);
    assert.equal(countsAsFailure({ error: new Error("grokbot needs sign-in (401): set the Worker secret MCP_TOKEN_GROKBOT") }), false);
    assert.equal(countsAsFailure({ error: new Error("x tools/list 403") }), false);
    assert.equal(countsAsFailure({ error: new Error("data rule: intake.read would send team data to gemini") }), false);
    assert.equal(countsAsFailure({ error: Object.assign(new Error("Gemini 400: bad request"), { status: 400 }) }), false);
    assert.equal(countsAsFailure({ value: { text: "unknown argument", isError: true } }), false);
    assert.equal(verdictOf({ error: new BudgetError("x") }), "neutral");
  });

  test("Cloudflare's own words for a model being down count; a number or a word in someone's text does not", () => {
    for (const t of ["3040: Capacity temporarily exceeded, please try again.", "AiError: 3007: Request timeout", "InferenceUpstreamError: internal server error"]) assert.equal(countsAsFailure({ error: new Error(t) }), true, t);
    for (const t of ["grokbot tools/call: only 500 items allowed", "grokbot tools/call: timed out waiting for your repo", "Sprints seed_knowledge: network name is required", "AiError: 5006: bad input, must be under 500 characters"]) assert.equal(countsAsFailure({ error: new Error(t) }), false, t);
    assert.equal(countsAsFailure({ error: new Error("budget-tool tools/list 503") }), true, "a server called budget-tool can still be down");
    assert.equal(countsAsFailure({ value: { text: "", isError: false } }), false, "a tool that found nothing answered");
  });

  test("a late answer from before it opened does not end the trial", () => {
    let b = createBreakers();
    for (let i = 0; i < 3; i++) b = reportOne(b, "mcp:x", "failure", false, i).breakers;
    const trial = askOne(b, "mcp:x", 61_000);
    assert.equal(trial.trial, true);
    assert.equal(reportOne(trial.breakers, "mcp:x", "ok", false, 61_001).alert, null);
    assert.equal(reportOne(trial.breakers, "mcp:x", "failure", false, 61_001).breakers, trial.breakers);
    assert.equal(reportOne(trial.breakers, "mcp:x", "ok", true, 61_002).alert, "closed");
  });

  test("a stored record that cannot be read starts fresh", () => {
    assert.deepEqual(loadBreakers("{not json").records, {});
    assert.deepEqual(loadBreakers({ records: { a: { failures: "x" } } }).records, {});
    assert.deepEqual(loadBreakers(42).records, {});
    assert.deepEqual(loadBreakers(undefined), createBreakers());
    const good = JSON.stringify({ config: {}, records: { "mcp:dead": { failures: 2, openedAt: null, waitMs: 60000, failedTrials: 0, trialStartedAt: null } } });
    assert.equal(loadBreakers(good).records["mcp:dead"]!.failures, 2);
  });
});

describe("proof: a planted dead tool server", () => {
  test("refused after three failures with one alert; another server still works; after the wait it is tried once and comes back", async () => {
    const { brain, kv } = intakeWith();
    const alerts = captureAlerts();
    const calls: Record<string, number> = {};
    const dead = new Set(["dead"]);
    const { agent, approveAll } = agentWith(brain, { dead, calls });
    assert.match(await agent.mcpAnswer({ kind: "ask", server: "live", question: "find x" }, servers), /not approved/, "the tool gate comes first");
    assert.deepEqual(calls, {}, "nothing was contacted");
    await approveAll();

    for (let i = 0; i < 3; i++) {
      const reply = await agent.mcpAnswer({ kind: "ask", server: "dead", question: "find x" }, servers);
      assert.match(reply, /503/);
    }
    const deadCalls = calls.dead;
    assert.equal(alerts.filter((t) => /Breaker open/.test(t)).length, 1, alerts.join(" | "));

    // The fourth question is refused without calling the dead server, in plain words with when it is tried again.
    const refused = await agent.mcpAnswer({ kind: "ask", server: "dead", question: "find x" }, servers);
    assert.match(refused, /tool server dead is off for now/);
    assert.match(refused, /tried again at \d\d:\d\d UTC/);
    assert.equal(calls.dead, deadCalls);
    assert.equal(alerts.filter((t) => /Breaker open/.test(t)).length, 1);

    // Another server still works.
    const other = await agent.mcpAnswer({ kind: "ask", server: "live", question: "find x" }, servers);
    assert.match(other, /live/);
    assert.doesNotMatch(other, /off for now/);

    const status = await brain.statusLine();
    assert.match(status, /Breaker: off: the tool server dead since /);

    // After the wait, the first one is tried once and comes back.
    dead.delete("dead");
    const stored = JSON.parse(String(kv.get("breaker"))) as { records: Record<string, { openedAt: number }> };
    stored.records["mcp:dead"]!.openedAt -= 61_000;
    kv.set("breaker", JSON.stringify(stored));
    const before = calls.dead ?? 0;
    const [a, b] = await Promise.all([
      agent.mcpAnswer({ kind: "ask", server: "dead", question: "find x" }, servers),
      agent.mcpAnswer({ kind: "ask", server: "dead", question: "find x" }, servers),
    ]);
    const replies = [a, b];
    assert.equal(replies.filter((r) => /off for now/.test(r)).length, 1, replies.join(" | "));
    assert.equal((calls.dead ?? 0) - before, 3, "one trial: tools/list, then tools/list and tools/call");
    assert.equal(alerts.filter((t) => /Breaker closed/.test(t)).length, 1, alerts.join(" | "));
    assert.match(await brain.statusLine(), /Breaker: all closed/);
  });

  test("a spending-limit error three times in a row opens nothing", async () => {
    const { brain } = intakeWith();
    const alerts = captureAlerts();
    const { agent } = agentWith(brain, { dead: new Set(), calls: {}, modelError: () => new BudgetError("AI Gateway refused lld.answer: 429 spend limit") });
    for (let i = 0; i < 3; i++) {
      assert.match(await agent.complete("s", []), /spend limit/);
    }
    assert.equal(alerts.filter((t) => /Breaker/.test(t)).length, 0);
    assert.match(await brain.statusLine(), /Breaker: all closed/);
  });
});

describe("breaker plumbing", () => {
  test("a model that keeps failing opens model:<id>, and the reply says so in plain words", async () => {
    const { brain } = intakeWith();
    const alerts = captureAlerts();
    const { agent } = agentWith(brain, { dead: new Set(), calls: {}, modelError: () => new Error("internal error 500") });
    for (let i = 0; i < 3; i++) await assert.rejects(agent.complete("s", []));
    const reply = await agent.complete("s", []);
    assert.match(reply, /model .* is off for now/);
    assert.equal(alerts.filter((t) => /Breaker open/.test(t)).length, 1);
  });

  test("a neutral outcome during a trial hands the trial back", async () => {
    const { brain, kv } = intakeWith();
    captureAlerts();
    const name = mcpName("dead");
    for (let i = 0; i < 3; i++) await guarded(brain, name, async () => { throw new Error("dead tools/list 503"); }).catch(() => {});
    const stored = JSON.parse(String(kv.get("breaker"))) as { records: Record<string, { openedAt: number }> };
    stored.records[name]!.openedAt -= 61_000;
    kv.set("breaker", JSON.stringify(stored));
    await guarded(brain, name, async () => { throw new BudgetError("spend limit"); }).catch(() => {});
    let called = 0;
    await guarded(brain, name, async () => { called++; return { text: "ok", isError: false }; });
    assert.equal(called, 1, "the trial slot was free again");
  });

  test("a failure in the breaker itself never stops the call", async () => {
    const host = {
      breakerAsk: async () => { throw new Error("storage down"); },
      breakerReport: async () => { throw new Error("storage down"); },
    };
    assert.equal(await guarded(host, SPRINTS, async () => "fine"), "fine");
    assert.equal(await guarded(null, modelName("m"), async () => "fine"), "fine");
  });

  test("an unreadable stored record starts fresh and the call goes", async () => {
    const { brain, kv } = intakeWith();
    kv.set("breaker", "{broken");
    assert.equal(await guarded(brain, SPRINTS, async () => "fine"), "fine");
    assert.equal(breakerStatusLine(loadBreakers(kv.get("breaker")), Date.now()), "Breaker: all closed");
  });
});
