// Answer reuse: the same public source is paid for once (runway 262, issue #238).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import {
  REUSE_MAX_BYTES, mayReuse, promptHasNote, reuseKey, sqlReuseStore, withReuse, type ReuseStore,
} from "../src/answer-reuse.ts";

type Read = { summary: string; insights: string[] };
type Brain = { readPublic(c: Record<string, unknown>): Promise<Read>; breakerAsk(n: string): Promise<unknown> };

function setup(env: Record<string, unknown> = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const calls = { gemini: 0, workers: 0 };
  const state = { geminiFail: false, workersReply: '{"summary": "A summary.", "insights": ["one"]}' as string, workersFail: false, delay: 0 };
  globalThis.fetch = (async () => {
    calls.gemini++;
    if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
    if (state.geminiFail) return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary": "Gemini summary.", "insights": ["g"]}' }] } }] }), { status: 200 });
  }) as typeof fetch;
  const AI = {
    run: async () => {
      calls.workers++;
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
      if (state.workersFail) throw new Error("workers down");
      return { response: state.workersReply, usage: { prompt_tokens: 100, completion_tokens: 50 } };
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", AI, ...env } as never) as unknown as Brain;
  const rows = () => { try { return db.prepare("SELECT * FROM answer_reuse").all() as Record<string, unknown>[]; } catch { return []; } };
  const spend = () => { try { return db.prepare("SELECT usd, calls FROM spend").all() as { usd: number; calls: number }[]; } catch { return []; } };
  return { brain, db, kv, calls, state, rows, spend };
}

const page = (extra: Record<string, unknown> = {}) => ({
  id: "url:https://example.com/post", source: "web", url: "https://example.com/post", title: "A public post", author: "Writer",
  text: "Public page text. ".repeat(20), ...extra,
});
const GEMINI = { GEMINI_API_KEY: "g" };

function logs() {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  return { lines, restore: () => { console.log = orig; } };
}

describe("answer reuse rule", () => {
  test("only a public intake.read on a public route is reused", () => {
    assert.equal(mayReuse({ task: "intake.read", dataClass: "public", routeData: "public" }), true);
    assert.equal(mayReuse({ task: "intake.read", dataClass: "team", routeData: "private" }), false);
    assert.equal(mayReuse({ task: "intake.read", dataClass: "public", routeData: "private" }), false);
    assert.equal(mayReuse({ task: "intake.read", dataClass: undefined, routeData: "public" }), false);
    assert.equal(mayReuse({ task: "intake.read", dataClass: "unknown", routeData: "public" }), false);
    for (const task of ["intake.score", "sprint.plan", "spec.write", "lld.answer"]) assert.equal(mayReuse({ task, dataClass: "public", routeData: "public" }), false);
    assert.equal(mayReuse({ task: "intake.read", dataClass: "public", routeData: "public", hasNote: true }), false);
  });

  test("a note counts only when the prompt carries it", () => {
    assert.equal(promptHasNote("ITEM: x\nContent: hello", "hello"), true);
    assert.equal(promptHasNote("ITEM: x", "my note"), false);
    assert.equal(promptHasNote("ITEM: x", ""), false);
    assert.equal(promptHasNote("ITEM: x", undefined), false);
  });

  test("the key changes with any part, and text is not cut before hashing", async () => {
    const base = { provider: "gemini", model: "m", routerVersion: "router-v3", prompt: "a".repeat(20_000) + "x", schema: { a: 1 }, maxTokens: 10 };
    const k = await reuseKey(base);
    assert.match(k, /^[0-9a-f]{64}$/);
    assert.equal(await reuseKey({ ...base, schema: { a: 1 } }), k);
    for (const diff of [
      { provider: "workers-ai" }, { model: "n" }, { routerVersion: "router-v4" }, { prompt: "a".repeat(20_000) + "y" }, { schema: { a: 2 } }, { maxTokens: 11 },
    ]) assert.notEqual(await reuseKey({ ...base, ...diff }), k, JSON.stringify(diff).slice(0, 40));
  });
});

describe("answer reuse in intake.read", () => {
  for (const [name, env] of [["Gemini", GEMINI], ["Workers AI", {}]] as const) {
    const count = (s: ReturnType<typeof setup>) => s.calls.gemini + s.calls.workers;

    test(`${name}: the same public source read twice makes one call`, async () => {
      const s = setup(env);
      const l = logs();
      try {
        const a = await s.brain.readPublic(page());
        const b = await s.brain.readPublic(page());
        assert.equal(count(s), 1);
        assert.deepEqual(b, a);
        assert.equal(s.rows().length, 1);
        assert.ok(l.lines.some((x) => /reused/.test(x) && !x.includes("summary")), "one reuse line, no content");
      } finally { l.restore(); }
    });

    test(`${name}: one changed character makes two calls`, async () => {
      const s = setup(env);
      await s.brain.readPublic(page());
      await s.brain.readPublic(page({ text: "Public page text. ".repeat(20) + "!" }));
      assert.equal(count(s), 2);
    });

    test(`${name}: the same text as a team item makes its own call and leaves the store unchanged`, async () => {
      const s = setup(env);
      await s.brain.readPublic(page());
      const before = JSON.stringify(s.rows());
      await s.brain.readPublic(page({ privateSpace: "connors-space" }));
      await s.brain.readPublic(page({ privateSpace: "connors-space" }));
      await s.brain.readPublic(page({ url: "https://example.com/post?token=abc" }));
      assert.equal(count(s), 4);
      assert.equal(JSON.stringify(s.rows()), before);
    });

    test(`${name}: a team item never writes to an empty store`, async () => {
      const s = setup(env);
      await s.brain.readPublic(page({ privateSpace: "connors-space" }));
      assert.equal(s.rows().length, 0);
    });

    test(`${name}: a failed call is not saved`, async () => {
      const s = setup(env);
      s.state.geminiFail = true;
      s.state.workersFail = true;
      await assert.rejects(() => s.brain.readPublic(page()));
      assert.equal(s.rows().length, 0);
      s.state.geminiFail = false;
      s.state.workersFail = false;
      await s.brain.readPublic(page());
      assert.equal(count(s), 2);
      assert.equal(s.rows().length, 1);
    });

    test(`${name}: an answer 8 days old is not used`, async () => {
      const s = setup(env);
      await s.brain.readPublic(page());
      s.db.prepare("UPDATE answer_reuse SET saved_at = ?").run(Date.now() - 8 * 86_400_000);
      await s.brain.readPublic(page());
      assert.equal(count(s), 2);
    });

    test(`${name}: two at once make one call`, async () => {
      const s = setup(env);
      s.state.delay = 30;
      const [a, b] = await Promise.all([s.brain.readPublic(page()), s.brain.readPublic(page())]);
      assert.equal(count(s), 1);
      assert.deepEqual(a, b);
    });

    test(`${name}: two at once, and the call fails: both see the failure, nothing saved`, async () => {
      const s = setup(env);
      s.state.delay = 30;
      s.state.geminiFail = true;
      s.state.workersFail = true;
      const r = await Promise.allSettled([s.brain.readPublic(page()), s.brain.readPublic(page())]);
      assert.deepEqual(r.map((x) => x.status), ["rejected", "rejected"]);
      assert.equal(count(s), 1);
      assert.equal(s.rows().length, 0);
    });
  }

  test("Workers AI: a reused answer costs $0 and adds no call to the spend record", async () => {
    const s = setup();
    await s.brain.readPublic(page());
    const after1 = s.spend();
    assert.equal(after1[0]!.calls, 1);
    await s.brain.readPublic(page());
    assert.deepEqual(s.spend(), after1);
  });

  test("Workers AI: an empty or cut-off answer is not saved", async () => {
    const s = setup();
    s.state.workersReply = '{"summary": "", "insights": []}';
    await s.brain.readPublic(page());
    assert.equal(s.rows().length, 0);
    s.state.workersReply = '{"summary": "cut off here';
    await assert.rejects(() => s.brain.readPublic(page({ title: "Other" })));
    assert.equal(s.rows().length, 0);
  });

  test("Workers AI: a reused answer works when the breaker is open and does not touch it", async () => {
    const s = setup();
    await s.brain.readPublic(page());
    let asked = 0;
    s.brain.breakerAsk = async () => { asked++; return { allowed: false, trial: false, message: "open", retryAt: Date.now() + 1000 }; };
    const again = await s.brain.readPublic(page());
    assert.equal(again.summary, "A summary.");
    assert.equal(asked, 0);
    await assert.rejects(() => s.brain.readPublic(page({ title: "Different" })));
    assert.equal(asked, 1);
  });

  test("a broken store never stops a read", async () => {
    const s = setup();
    s.db.exec("CREATE TABLE answer_reuse (wrong TEXT)");
    const a = await s.brain.readPublic(page());
    const b = await s.brain.readPublic(page());
    assert.equal(a.summary, "A summary.");
    assert.equal(b.summary, "A summary.");
    assert.equal(s.calls.workers, 2);
  });

  test("the store keeps no prompt, note, name or Space", async () => {
    const s = setup();
    await s.brain.readPublic(page({ by: "Connor" }));
    const dump = JSON.stringify(s.rows());
    assert.ok(!dump.includes("Public page text"));
    assert.ok(!dump.includes("Connor"));
    assert.ok(!dump.includes("example.com"));
  });
});

describe("answer reuse store limits", () => {
  test("at most 500 answers, oldest removed first; over 100 KB is not kept", async () => {
    const db = new DatabaseSync(":memory:");
    const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
    const store: ReuseStore = sqlReuseStore(sql);
    const ask = { task: "intake.read", dataClass: "public", routeData: "public" };
    for (let i = 0; i < 502; i++) {
      await withReuse({ ask, store: () => store, key: async () => `k${i}`, call: async () => ({ value: i, text: String(i), good: true }), revive: Number, now: () => 1_000_000 + i, log: () => {} });
    }
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM answer_reuse").get() as { n: number }).n, 500);
    assert.equal(store.get("k0"), null);
    assert.equal(store.get("k1"), null);
    assert.ok(store.get("k2"));
    const big = "x".repeat(REUSE_MAX_BYTES + 1);
    await withReuse({ ask, store: () => store, key: async () => "big", call: async () => ({ value: big, text: big, good: true }), revive: String, log: () => {} });
    assert.equal(store.get("big"), null);
  });

  test("a bad answer is not saved", async () => {
    const m = new Map<string, { answer: string; savedAt: number }>();
    const store: ReuseStore = { get: (k) => m.get(k) ?? null, put: (k, answer, savedAt) => void m.set(k, { answer, savedAt }), delete: (k) => void m.delete(k) };
    await withReuse({ ask: { task: "intake.read", dataClass: "public", routeData: "public" }, store: () => store, key: async () => "k", call: async () => ({ value: "fallback", text: "fallback", good: false }), revive: String, log: () => {} });
    assert.equal(m.size, 0);
  });
});
