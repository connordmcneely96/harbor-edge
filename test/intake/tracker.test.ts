// 630U: one tracker, one ID inside IntakeBrain — trace, Sprints record and notes, status line.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";
import { trackerId } from "../../src/sprints.ts";

function brainWith(env: Record<string, string>) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_REPO: "o/harbor-edge", ...env } as never) as unknown as IntakeBrain & Record<string, (...a: unknown[]) => Promise<unknown>>;
  return { brain, db, kv };
}

const ID = "url:https://github.com/every-app/every-app|harbor-edge";
function seed(db: DatabaseSync, extra: Record<string, unknown> = {}) {
  db.prepare("INSERT INTO items (id, title, status, space_id, root_id, issue, issue_repo, card, sprints_id) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(ID, "Integrate EveryApp CLI", "promoted", "sp1", "rt1", 71, "o/harbor-edge", JSON.stringify({ summary: "A CLI." }), (extra.sprints_id as string) ?? null);
  db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)").run("o/harbor-edge", 72, ID, "https://github.com/o/harbor-edge/pull/72", "merged", "", "", 0);
}

/** A fake knowledge-mcp: records tool calls, answers seed_knowledge with an id. */
function fakeMcp() {
  const tools: { name: string; args: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (r: Request) => {
    const body = JSON.parse(await r.text());
    if (body.method === "initialize") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    tools.push({ name: body.params.name, args: body.params.arguments });
    const out = body.params.name === "seed_knowledge" ? { ok: true, id: "sprint-uuid-1" } : { ok: true };
    return Response.json({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: JSON.stringify(out) }] } });
  }) as typeof fetch;
  return tools;
}

describe("one tracker, one ID (630U)", () => {
  test("trace walks card → Sprints → issue → PR from the short ID", async () => {
    const { brain, db } = brainWith({});
    seed(db, { sprints_id: "sprint-uuid-1" });
    const out = String(await brain.trace(trackerId(ID).toLowerCase()));
    assert.match(out, new RegExp(trackerId(ID)));
    assert.match(out, /Nexus Sprints: `sprint-uuid-1`/);
    assert.match(out, /\[#71\]\(https:\/\/github\.com\/o\/harbor-edge\/issues\/71\)/);
    assert.match(out, /\[#72\]\(https:\/\/github\.com\/o\/harbor-edge\/pull\/72\) merged/);
    assert.match(String(await brain.trace("H-ZZZZZZ")), /can't find/);
  });

  test("a dispatched card is filed in Sprints once, under its tracker ID", async () => {
    const { brain, db, kv } = brainWith({ KNOWLEDGE_MCP_URL: "https://k.example.dev" });
    seed(db);
    kv.set("sprints:tokens", { access: "a", refresh: "r", expiresAt: Date.now() + 600_000 });
    const tools = fakeMcp();
    const spec = { title: "Integrate EveryApp CLI", priority: "P0", lane: "engine", session: "S6" };
    const row = db.prepare("SELECT * FROM items WHERE id = ?").get(ID) as Record<string, unknown>;
    assert.equal(await brain.sprintsRecord(ID, spec, "https://github.com/o/harbor-edge/issues/71", row), "recorded");
    assert.equal(tools[0]!.name, "seed_knowledge");
    assert.equal(tools[0]!.args.title, `${trackerId(ID)} · Integrate EveryApp CLI`);
    assert.equal(tools[0]!.args.sprint_number, 630);
    assert.equal((db.prepare("SELECT sprints_id FROM items WHERE id = ?").get(ID) as { sprints_id: string }).sprints_id, "sprint-uuid-1");
  });

  test("PR events move the Sprints item; Sprints being down never throws", async () => {
    const { brain, db, kv } = brainWith({ KNOWLEDGE_MCP_URL: "https://k.example.dev" });
    seed(db, { sprints_id: "sprint-uuid-1" });
    kv.set("sprints:tokens", { access: "a", refresh: "r", expiresAt: Date.now() + 600_000 });
    const tools = fakeMcp();
    const item = db.prepare("SELECT * FROM items WHERE id = ?").get(ID) as Record<string, unknown>;
    await brain.sprintsNote(item, "done", "PR #72 merged by connordmcneely96");
    assert.deepEqual(tools[0], { name: "update_sprint_status", args: { id: "sprint-uuid-1", status: "done", notes: "PR #72 merged by connordmcneely96" } });
    globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
    await brain.sprintsNote(item, "done", "x");
    assert.equal((kv.get("sprints:last") as { ok: boolean }).ok, false);
  });

  test("an expired access token is refreshed and the new refresh token saved first", async () => {
    const { brain, kv } = brainWith({ KNOWLEDGE_MCP_URL: "https://k.example.dev" });
    kv.set("sprints:tokens", { access: "old", refresh: "r0", expiresAt: 0 });
    const tools = fakeMcp();
    const mcp = globalThis.fetch;
    globalThis.fetch = (async (r: Request) => new URL(r.url).pathname === "/token" ? Response.json({ access_token: "new", refresh_token: "r1", expires_in: 3600 }) : mcp(r)) as typeof fetch;
    await brain.sprintsCall("update_sprint_status", { id: "x", status: "in_progress" });
    assert.equal((kv.get("sprints:tokens") as { refresh: string }).refresh, "r1");
    assert.equal(tools.length, 1);
  });

  test("status says whether Sprints is off, unconnected or connected", async () => {
    assert.match(String(await brainWith({}).brain.sprintsLine()), /off \(KNOWLEDGE_MCP_URL not set\)/);
    const { brain, kv } = brainWith({ KNOWLEDGE_MCP_URL: "https://k.example.dev" });
    assert.match(String(await brain.sprintsLine()), /not connected\. Say `@LLD Agent connect sprints`/);
    kv.set("sprints:tokens", { access: "a", refresh: "r", expiresAt: 1 });
    assert.match(String(await brain.sprintsLine()), /^🧭 Nexus Sprints: connected/);
  });

  test("the connect link is one-use and the callback checks state", async () => {
    const { brain, kv } = brainWith({ KNOWLEDGE_MCP_URL: "https://k.example.dev", HARBOR_INTERNAL_KEY: "ik" });
    const line = String(await brain.sprintsConnectLink("Connor"));
    const link = new URL(line.match(/https:\/\/\S+/)![0]);
    const first = await brain.fetch(new Request(link));
    assert.equal(first.status, 302);
    const auth = new URL(first.headers.get("location")!);
    assert.equal(auth.origin + auth.pathname, "https://k.example.dev/authorize");
    assert.equal(auth.searchParams.get("redirect_uri"), "https://spaces.example.com/_intake/sprints/callback");
    assert.equal((await brain.fetch(new Request(link))).status, 400); // used once
    const bad = await brain.fetch(new Request("https://spaces.example.com/_intake/sprints/callback?code=c&state=wrong"));
    assert.equal(bad.status, 400);
    globalThis.fetch = (async () => Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600 })) as typeof fetch;
    const ok = await brain.fetch(new Request(`https://spaces.example.com/_intake/sprints/callback?code=c&state=${auth.searchParams.get("state")}`));
    assert.equal(ok.status, 200);
    assert.equal((kv.get("sprints:tokens") as { refresh: string }).refresh, "r");
  });
});
