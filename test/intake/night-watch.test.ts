// Night watch: the 30-minute check starts the dispatcher only while work is waiting, and never runs a model or Rowboat.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";

function brain(o: { ready?: number; building?: number; paused?: boolean; refuse?: boolean; failed?: boolean; token?: string } = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, any>(o.paused ? [["paused", { by: "Connor", at: "now" }]] : []);
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null,
    },
  };
  const calls: { host: string; path: string; method: string; body: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ host: url.hostname, path: url.pathname, method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (url.pathname.endsWith("/dispatches")) return o.refuse ? new Response("{}", { status: 403 }) : new Response(null, { status: 204 });
    if (o.failed && url.pathname === "/repos/o/harbor-edge/issues/74/comments") return Response.json([{ user: { login: "claude[bot]" }, body: "**Claude encountered an error after 9s** —— [View job](https://github.com/o/harbor-edge/actions/runs/1)", created_at: "2026-12-24T08:00:00Z", html_url: "u" }]);
    if (o.failed && url.pathname === "/repos/o/harbor-edge/issues/74") return Response.json({ state: "open", html_url: "u" });
    const label = url.searchParams.get("labels") as "ready" | "building" | null;
    const n = label && url.searchParams.get("per_page") === "1" ? o[label] ?? 0 : 0;
    return Response.json(Array.from({ length: n }, (_, i) => ({ number: i + 1 })));
  }) as typeof fetch;
  const env = { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: o.token ?? "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge", NTFY_TOPIC: "x" };
  const sent = () => calls.filter((c) => c.path.endsWith("/dispatches"));
  const b = new IntakeBrain(ctx as never, env as never);
  if (o.failed) db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES (?,?,?,?,?,?,?,?)").run("idea", "My idea", "promoted", "P1", "{}", 74, "o/harbor-edge", Date.now());
  return { b, kv, calls, sent };
}

describe("night watch", () => {
  test("starts the dispatcher once when an approved or a building issue is open", async () => {
    for (const o of [{ ready: 1 }, { building: 1 }]) {
      const { b, kv, calls, sent } = brain(o);
      await b.watch();
      assert.deepEqual(sent().map((c) => [c.method, c.path, c.body]), [["POST", "/repos/connordmcneely96/harbor-edge/dispatches", '{"event_type":"train"}']]);
      assert.equal(kv.get("watch:last").outcome, "started the dispatcher");
      assert.ok(calls.every((c) => c.host === "api.github.com"), "no Rowboat and no model call");
    }
  });
  test("an empty queue, a pause and a missing GitHub key start nothing", async () => {
    const idle = brain();
    await idle.b.watch();
    assert.equal(idle.sent().length, 0);
    assert.equal(idle.kv.get("watch:last").outcome, "nothing waiting");
    for (const o of [{ ready: 1, paused: true }, { ready: 1, token: "" }]) {
      const x = brain(o);
      await x.b.watch();
      assert.equal(x.calls.length, 0);
    }
  });
  test("a refusal alerts once, not every 30 minutes, and stays readable", async () => {
    const { b, kv, calls } = brain({ ready: 1, refuse: true });
    await b.watch();
    const first = calls.filter((c) => c.host !== "api.github.com").length;
    await b.watch();
    assert.equal(first, 1);
    assert.equal(calls.filter((c) => c.host !== "api.github.com").length, 1);
    assert.match(kv.get("watch:last").outcome, /^failed: .*403/);
  });
  test("an approved idea whose build failed overnight pings the phone once", async () => {
    const { b, calls } = brain({ failed: true });
    const pings = () => calls.filter((c) => c.host.includes("ntfy")).length;
    await b.watch();
    assert.equal(pings(), 1);
    await b.watch();
    assert.equal(pings(), 1);
  });
});
