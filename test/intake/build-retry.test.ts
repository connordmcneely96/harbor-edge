// A build approved from a card gets one automatic second try, then a person.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";

type C = { user: { login: string }; body: string; created_at: string; html_url: string };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const bot = (body: string, min: number): C => ({ user: { login: "claude[bot]" }, body, created_at: ago(min), html_url: "u" });
const failed = (min: number, after = "4m 2s") => bot(`**Claude encountered an error after ${after}** —— [View job](https://github.com/o/r/actions/runs/1)`, min);

function brain(o: { labels?: string[]; paused?: boolean; refuse?: boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>(o.paused ? [["paused", { by: "Connor", at: "now" }]] : []);
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null,
    },
  };
  const s = { comments: [] as C[], retries: 0, pings: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname.includes("ntfy")) { s.pings++; return Response.json({}); }
    if (url.pathname.endsWith("/issues/74/comments")) {
      if (init?.method === "POST") { if (o.refuse) return new Response("{}", { status: 403 }); assert.match(String(init.body), /@claude/); s.retries++; return Response.json({}); }
      return Response.json(s.comments);
    }
    if (url.pathname.endsWith("/issues/74")) return Response.json({ state: "open", html_url: "u", labels: (o.labels ?? []).map((name) => ({ name })) });
    return Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_ORG: "lld-team", APEX_DOMAIN: "x.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", NTFY_TOPIC: "x" } as never);
  db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES (?,?,?,?,?,?,?,?)").run("idea", "My idea", "promoted", "P1", "{}", 74, "o/r", Date.now());
  const state = () => { const r = db.prepare("SELECT build FROM items").get() as { build: string | null }; return r.build ? JSON.parse(r.build).state : null; };
  return { b, db, s, state };
}

describe("one automatic retry", () => {
  test("first failure restarts quietly; a second one pings a person; never a third run", async () => {
    const { b, s, state } = brain();
    s.comments = [failed(30)];
    await b.syncBuilds([], true);
    await b.syncBuilds([], true);
    assert.deepEqual([s.retries, s.pings, state()], [1, 0, "retrying"]);
    s.comments.push(bot("**Claude is working…**", 20));
    await b.syncBuilds([], true);
    assert.equal(state(), null, "running again");
    s.comments[1] = failed(20);
    await b.syncBuilds([], true);
    await b.syncBuilds([], true);
    assert.deepEqual([s.retries, s.pings, state()], [1, 1, "failed"]);
  });
  test("a retry that never starts counts as failed after an hour", async () => {
    const { b, db, s, state } = brain();
    s.comments = [failed(90)];
    await b.syncBuilds([], true);
    const row = JSON.parse((db.prepare("SELECT build FROM items").get() as { build: string }).build);
    db.prepare("UPDATE items SET build = ?").run(JSON.stringify({ ...row, since: Date.now() - 3_700_000 }));
    await b.syncBuilds([], true);
    assert.deepEqual([s.retries, s.pings, state()], [1, 1, "failed"]);
  });
  test("no retry, and a person is told: instant death, API key, train issue, pause, old failure, refused comment", async () => {
    for (const [name, o, c] of [
      ["instant", {}, failed(30, "0s")], ["api key", { labels: ["billing:api-key"] }, failed(30)], ["train", { labels: ["building"] }, failed(30)],
      ["paused", { paused: true }, failed(30)], ["old", {}, failed(1500)], ["refused", { refuse: true }, failed(30)],
    ] as const) {
      const { b, s, state } = brain(o as never);
      s.comments = [c];
      await b.syncBuilds([], true);
      assert.deepEqual([s.retries, s.pings, state()], [0, 1, "failed"], name);
    }
  });
  test("a person who already restarted it is not doubled", async () => {
    const { b, s } = brain();
    s.comments = [failed(30), { user: { login: "connor" }, body: "@claude again", created_at: ago(10), html_url: "u" }];
    await b.syncBuilds([], true);
    assert.equal(s.retries, 0);
  });
});
