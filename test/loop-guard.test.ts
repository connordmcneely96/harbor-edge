// Loop limit (runway 268, part 1): the pure rule, and IntakeBrain's wake, Claude hub, status and bridge paths.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { LOOP_LIMIT, judge, loadThread, noteDone, noteFailure, stopLine, type LoopEvent } from "../src/loop-guard.ts";
import { IntakeBrain } from "../src/intake.ts";

let seq = 0;
const ev = (authorId: string | null, role: LoopEvent["role"], mentions: string[], messageId?: string): LoopEvent => {
  seq++;
  const id = messageId ?? "msg" + seq;
  return { key: "m:" + id, messageId: id, offset: seq, at: 1_700_000_000_000 + seq * 1000, authorId, role, mentions };
};
function run(events: LoopEvent[], limit?: number) {
  let t: unknown = undefined;
  const out = [];
  for (const e of events) { const d = judge(t, e, limit); t = d.thread; out.push(d); }
  return { out, t: loadThread(t) };
}

describe("the rule", () => {
  test("limit is a constant from 1 to 3, default 2", () => {
    assert.equal(LOOP_LIMIT, 2);
  });
  test("three different agents in a chain stop at the limit", () => {
    const { out } = run([ev("p", "person", ["A"]), ev("A", "agent", ["B"]), ev("B", "agent", ["C"]), ev("C", "agent", ["D"])]);
    assert.deepEqual(out.map((d) => d.action), ["go", "go", "go", "stop"], "two hand-offs go through, the third stops");
    assert.match(out[3]!.reason, /too many/);
    assert.equal(out[3]!.post, true);
  });
  test("ping-pong A to B, B to A, A to B stops even when the limit is 3", () => {
    const { out } = run([ev("A", "agent", ["B"]), ev("B", "agent", ["A"]), ev("A", "agent", ["B"])], 3);
    assert.deepEqual(out.map((d) => d.action), ["go", "go", "stop"]);
    assert.match(out[2]!.reason, /back and forth/);
  });
  test("a person's message sets the count back to zero and clears a stop", () => {
    const { out } = run([ev("A", "agent", ["B"]), ev("B", "agent", ["C"]), ev("C", "agent", ["A"]), ev("p", "person", []), ev("C", "agent", ["A"]), ev("A", "agent", ["B"]), ev("B", "agent", ["C"])]);
    assert.deepEqual(out.map((d) => d.action), ["go", "go", "stop", "go", "go", "go", "stop"]);
  });
  test("a person mentioning five agents in a row is never stopped", () => {
    const { out } = run(["A", "B", "C", "D", "E"].map((a) => ev("p", "person", [a])));
    assert.ok(out.every((d) => d.action === "go"));
  });
  test("Harbor's own post that starts a build does not count", () => {
    const { out } = run([ev("A", "agent", ["B"]), ev("h", "harbor", ["C"]), ev("B", "agent", ["C"]), ev("C", "agent", ["D"])]);
    assert.deepEqual(out.map((d) => d.action), ["go", "go", "go", "stop"]);
  });
  test("the same invocation or message seen twice counts once", () => {
    const a = ev("A", "agent", ["B"], "same");
    const { out, t } = run([a, { ...a, key: "inv-1" }, ev("B", "agent", ["C"]), ev("C", "agent", ["D"])]);
    assert.equal(t.hops.length, 2);
    assert.equal(out[1]!.action, "go");
    assert.deepEqual(out.slice(2).map((d) => d.action), ["go", "stop"]);
  });
  test("an agent can't hand to itself", () => {
    const { out } = run([ev("A", "agent", ["A"])]);
    assert.equal(out[0]!.action, "stop");
    assert.match(out[0]!.reason, /itself/);
  });
  test("an agent that marked the task done is not woken again as its next owner", () => {
    const d = judge(noteDone(undefined, "A"), ev("B", "agent", ["A"]));
    assert.equal(d.action, "stop");
    assert.match(d.reason, /done/);
  });
  test("the same failure twice stops early", () => {
    let t: unknown = noteFailure(undefined, "f1", "timeout");
    t = noteFailure(t, "f2", "timeout");
    t = noteFailure(t, "f2", "timeout"); // recorded once
    const d = judge(t, ev("A", "agent", ["B"]));
    assert.equal(d.action, "stop");
    assert.match(d.reason, /same failure/);
    const other = judge(noteFailure(noteFailure(undefined, "f1", "timeout"), "f2", "other"), ev("A", "agent", ["B"]));
    assert.equal(other.action, "go");
  });
  test("after a stop, more mentions stay stopped and post nothing more", () => {
    const { out } = run([ev("A", "agent", ["B"]), ev("B", "agent", ["C"]), ev("C", "agent", ["A"]), ...Array.from({ length: 10 }, () => ev("C", "agent", ["A"]))]);
    assert.equal(out[2]!.post, true);
    assert.ok(out.slice(3).every((d) => d.action === "stop"));
    // The caller marks the line posted; after that, later mentions ask for no post.
    const t = loadThread(out[2]!.thread);
    t.stopped!.posted = true;
    assert.equal(judge(t, ev("C", "agent", ["A"])).post, false);
  });
  test("empty input, damaged records, odd names and a limit out of range don't throw", () => {
    assert.equal(judge(undefined, undefined as never).action, "go");
    assert.equal(judge({ hops: "x", seen: null, stopped: 3 }, ev("A", "agent", ["B"])).action, "go");
    const odd = "Ä gént\u0000<@>\"'";
    const { out } = run([ev(odd, "agent", ["🙂"]), ev("🙂", "agent", [odd]), ev(odd, "agent", ["🙂"])]);
    assert.deepEqual(out.map((d) => d.action), ["go", "go", "stop"]);
    assert.equal(judge(undefined, ev("A", "agent", ["B"]), 99).action, "go");
    assert.equal(judge(undefined, ev("A", "agent", ["B"]), 0).action, "go");
  });
  test("an unknown author is treated as a person", () => {
    const { out } = run([ev("A", "agent", ["B"]), ev(null, "unknown", ["C"]), ev("B", "agent", ["C"])]);
    assert.deepEqual(out.map((d) => d.action), ["go", "go", "go"]);
  });
  test("the stop line says it stopped, why, and that a person should reply, without the limit", () => {
    const line = stopLine("too many agent hand-offs in a row");
    assert.match(line, /Loop stopped/);
    assert.match(line, /person should reply/);
    assert.doesNotMatch(line, /\d/);
  });
});

// ── IntakeBrain ──

type M = { id: string; offset: number; author: string; mentions?: string[]; thread?: string };
function world() {
  const db = new DatabaseSync(":memory:");
  const exec = (q: string, ...args: unknown[]) => {
    const st = db.prepare(q);
    const rows = /^\s*(SELECT|WITH)\b/i.test(q) ? (st.all(...(args as never[])) as Record<string, unknown>[]) : (st.run(...(args as never[])), []);
    return { toArray: () => rows, one: () => rows[0]! };
  };
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = { sql: { exec }, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async (k: string) => kv.delete(k), getAlarm: async () => alarm, setAlarm: async (t: number) => void (alarm = t), list: async () => new Map(kv) };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage };
  const env = { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/nexus", BUILD_REPOS: "o/harbor-edge", AGENT_ORG: "lld", APEX_DOMAIN: "x.dev", AGENT_KEY: "rbk_lld", HUB_AGENT_KEY_CLAUDE: "rbk_claude", HUB_CLAUDE_REPO: "o/harbor-edge", GEMINI_WAKE_EMAIL: "gem@x.test", WAKE_FROM: "harbor@x.test", WAKE_MAIL: { send: async () => ({}) }, GROK_WAKE_URL: "https://wake.test/r", GROK_WAKE_KEY: "k" };
  const members = [
    { id: "p", displayName: "Connor" }, { id: "h", displayName: "LLD Agent", ownerId: "p", agentKind: "harbor" },
    { id: "g", displayName: "Chief of Staff - Grok", ownerId: "p" }, { id: "gem", displayName: "Gemini Agent", ownerId: "p" },
    { id: "c", displayName: "Claude", ownerId: "p" }, { id: "x", displayName: "Other Agent", ownerId: "p" },
  ];
  const w = { msgs: [] as M[], invs: [] as any[], posts: [] as any[], ghPosts: 0, paused: false, threadFails: false, hubPending: [] as any[] };
  const mk = () => {
    const b = new IntakeBrain(ctx as never, env as never) as any;
    b.paused = async () => (w.paused ? { by: "Kurt", at: "" } : null);
    b.harbor = async (method: string, path: string, body?: any) => {
      if (path === "/v1/members") return { members };
      if (path === "/v1/me") return { member: { id: "h" } };
      if (path === "/v1/agent/invocations") return { invocations: w.hubPending };
      const th = path.match(/^\/v1\/spaces\/([^/]+)\/threads\/([^?]+)/);
      if (th) {
        if (w.threadFails) throw new Error("Harbor GET thread → 500");
        const inThread = w.msgs.filter((m) => (m.thread ?? m.id) === th[2]);
        const root = inThread.find((m) => m.id === th[2]);
        const view = (m: M) => ({ id: m.id, offset: m.offset, postedAt: new Date(1_700_000_000_000 + m.offset * 1000).toISOString(), author: { memberId: m.author }, mentions: m.mentions ?? [] });
        return { root: root ? view(root) : undefined, messages: inThread.filter((m) => m.id !== th[2]).map(view) };
      }
      if (/^\/v1\/spaces\/[^/]+\/invocations/.test(path)) return { invocations: w.invs };
      if (method === "POST" && /\/messages$/.test(path)) { w.posts.push(body); return { message: { id: "post" + w.posts.length } }; }
      return {};
    };
    b.gh = async (method: string, path: string) => {
      if (method === "POST" && path.endsWith("/issues")) { w.ghPosts++; return { number: 41, html_url: "https://github.com/o/harbor-edge/issues/41" }; }
      if (path.includes("/issues?state=open")) return [];
      if (path.includes("/pulls?")) return [];
      return { state: "open" };
    };
    return b;
  };
  let off = 0;
  const msg = (id: string, author: string, mentions: string[] = [], thread?: string) => { w.msgs.push({ id, offset: ++off, author, mentions, thread }); };
  const inv = (id: string, agentId: string, messageId: string, thread: string, state = "pending", error?: string) => {
    const i = { id, agentId, state, error, conversation: { spaceId: "s", threadRootId: thread }, trigger: { messageId, authorId: w.msgs.find((m) => m.id === messageId)?.author } };
    w.invs.push(i);
    return i;
  };
  const queued = () => exec("SELECT key FROM inbox WHERE kind = 'mention'").toArray().map((r) => String(r.key)).sort();
  const stops = () => w.posts.filter((p) => /Loop stopped/.test(p.body));
  return { w, mk, msg, inv, queued, stops, kv };
}

describe("IntakeBrain loop limit", () => {
  test("a planted ping-pong between two agents stops and posts once", async () => {
    const { w, mk, msg, inv, queued, stops, kv } = world();
    const b = mk();
    msg("r", "p", ["g"]);
    msg("m1", "g", ["gem"], "r"); const i1 = inv("i1", "gem", "m1", "r");
    assert.equal(await b.wakeFor([i1]), 1);
    msg("m2", "gem", ["g"], "r"); const i2 = inv("i2", "g", "m2", "r");
    await b.wakeFor([i2]);
    assert.equal(stops().length, 0, "sending it back once is allowed");
    msg("m3", "g", ["gem"], "r"); const i3 = inv("i3", "gem", "m3", "r");
    await b.wakeFor([i3]);
    for (let k = 0; k < 10; k++) await b.wakeFor([inv("x" + k, "gem", "m3", "r")]);
    assert.equal(stops().length, 1);
    assert.deepEqual(queued(), ["i1", "i2"]);
    assert.match(stops()[0].body, /person should reply/);
    assert.equal(stops()[0].threadRoot, "r");
    assert.equal(w.posts.length, 1);
  });

  test("three different agents in a chain stop at the limit", async () => {
    const { mk, msg, inv, queued, stops } = world();
    const b = mk();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); const i1 = inv("i1", "g", "m1", "r");
    await b.wakeFor([i1]);
    msg("m2", "g", ["gem"], "r"); const i2 = inv("i2", "gem", "m2", "r");
    await b.wakeFor([i2]);
    assert.equal(stops().length, 1);
    assert.deepEqual(queued(), ["i1"]);
  });

  test("a person's reply starts it again", async () => {
    const { mk, msg, inv, queued, stops } = world();
    const b = mk();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); await b.wakeFor([inv("i1", "g", "m1", "r")]);
    msg("m2", "g", ["gem"], "r"); await b.wakeFor([inv("i2", "gem", "m2", "r")]);
    assert.equal(stops().length, 1);
    msg("m3", "p", [], "r"); // a reply that mentions nobody
    msg("m4", "gem", ["g"], "r"); await b.wakeFor([inv("i4", "g", "m4", "r")]);
    assert.deepEqual(queued(), ["i1", "i4"]);
    assert.match(await b.statusLine(), /Loop stopped: 0/);
  });

  test("the same invocation seen twice, by wakeFor and wakeSpace, counts once", async () => {
    const { mk, msg, inv, queued, stops } = world();
    const b = mk();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); const i1 = inv("i1", "g", "m1", "r");
    await b.wakeFor([i1]);
    await b.wakeSpace("s");
    await b.wakeFor([i1]);
    assert.equal(stops().length, 0);
    assert.deepEqual(queued(), ["i1"]);
    msg("m2", "g", ["gem"], "r"); const i2 = inv("i2", "gem", "m2", "r");
    await Promise.all([b.wakeFor([i2]), b.wakeSpace("s")]);
    assert.equal(stops().length, 1);
  });

  test("a restart keeps the count", async () => {
    const { mk, msg, inv, stops } = world();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); await mk().wakeFor([inv("i1", "g", "m1", "r")]);
    msg("m2", "g", ["gem"], "r"); await mk().wakeFor([inv("i2", "gem", "m2", "r")]); // new instance, same storage
    assert.equal(stops().length, 1);
    assert.match(await mk().statusLine(), /Loop stopped: 1/);
  });

  test("a person mentioning five agents in a row is never stopped", async () => {
    const { mk, msg, inv, queued, stops } = world();
    const b = mk();
    msg("r", "p", []);
    const ids = [];
    for (let k = 1; k <= 5; k++) { msg("p" + k, "p", ["g"], "r"); ids.push(inv("i" + k, "g", "p" + k, "r")); }
    for (const i of ids) await b.wakeFor([i]);
    assert.equal(stops().length, 0);
    assert.equal(queued().length, 5);
  });

  test("a paused Harbor does nothing", async () => {
    const { w, mk, msg, inv, stops, kv } = world();
    const b = mk();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); await b.wakeFor([inv("i1", "g", "m1", "r")]);
    w.paused = true;
    msg("m2", "g", ["gem"], "r"); await b.wakeFor([inv("i2", "gem", "m2", "r")]);
    assert.equal(stops().length, 0);
    assert.equal(kv.get("loop:s:r") && loadThread(kv.get("loop:s:r")).stopped, null);
  });

  test("Harbor's own train hand-off does not count", async () => {
    const { mk, msg, inv, stops } = world();
    const b = mk();
    msg("r", "h", ["g"]);
    msg("m1", "g", ["gem"], "r"); await b.wakeFor([inv("i1", "gem", "m1", "r")]);
    assert.equal(stops().length, 0);
  });

  test("the Claude builder files no build for a stopped hand-off", async () => {
    const { w, mk, msg, inv } = world();
    const b = mk();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); inv("i1", "g", "m1", "r");
    msg("m2", "g", ["c"], "r"); const i2 = inv("i2", "c", "m2", "r");
    w.hubPending = [{ ...i2, agentId: "c" }];
    await b.hubSweep();
    assert.equal(w.ghPosts, 0);
    assert.equal(w.posts.filter((p) => /Loop stopped/.test(p.body)).length, 1);
  });

  test("status and bridge show Loop stopped without message text", async () => {
    const { mk, msg, inv } = world();
    const b = mk();
    msg("r", "p", []);
    msg("m0", "c", ["x"], "r"); msg("m1", "x", ["g"], "r"); await b.wakeFor([inv("i1", "g", "m1", "r")]);
    msg("m2", "g", ["gem"], "r"); await b.wakeFor([inv("i2", "gem", "m2", "r")]);
    assert.match(await b.statusLine(), /Loop stopped: 1/);
    const br = await b.bridge();
    assert.equal(br.loopStopped.count, 1);
    assert.equal(br.loopStopped.label, "Loop stopped");
    assert.equal(br.loopStopped.stops[0].thread, "s/r");
    assert.ok(br.loopStopped.stops[0].link);
  });

  test("when the thread can't be read, the invocation's own author decides, and an unreadable author is a person", async () => {
    const { w, mk, msg, inv, queued, stops } = world();
    const b = mk();
    w.threadFails = true;
    msg("r", "p", []);
    const a = { id: "i1", agentId: "g", state: "pending", conversation: { spaceId: "s", threadRootId: "r" }, trigger: { messageId: "m1", authorId: "x" } };
    const c = { id: "i2", agentId: "gem", state: "pending", conversation: { spaceId: "s", threadRootId: "r" }, trigger: { messageId: "m2", authorId: "g" } };
    await b.wakeFor([a]);
    await b.wakeFor([c]);
    assert.equal(stops().length, 0);
    await b.wakeFor([{ id: "i3", agentId: "x", state: "pending", conversation: { spaceId: "s", threadRootId: "r" }, trigger: { messageId: "m3", authorId: "gem" } }]);
    assert.equal(stops().length, 1);
    const u = { id: "i9", agentId: "g", state: "pending", conversation: { spaceId: "s2", threadRootId: "q" } };
    assert.equal(await b.wakeFor([u]), 1, "no author: treated as a person, never blocked");
    assert.ok(queued().includes("i9"));
  });

  test("work handed on can come back to the agent that passed it on, even though its first turn is done", async () => {
    const { mk, msg, inv, queued, stops } = world();
    const b = mk();
    msg("r", "p", ["g"]); inv("i0", "g", "r", "r", "done"); // Connor asks Grok; Grok's turn ends when it hands on
    msg("m1", "g", ["gem"], "r"); const i1 = inv("i1", "gem", "m1", "r"); await b.wakeFor([i1]); i1.state = "done";
    msg("m2", "gem", ["g"], "r"); await b.wakeFor([inv("i2", "g", "m2", "r")]);
    assert.equal(stops().length, 0);
    assert.deepEqual(queued(), ["i1", "i2"]);
  });

  test("an agent that finished and handed it to nobody is not woken again, until a person replies", async () => {
    const { mk, msg, inv, queued, stops } = world();
    const b = mk();
    msg("r", "p", ["g"]); inv("i0", "g", "r", "r", "done");
    msg("m1", "g", [], "r"); // "done", to nobody
    msg("m2", "x", ["g"], "r"); await b.wakeFor([inv("i2", "g", "m2", "r")]);
    assert.equal(stops().length, 1);
    assert.match(stops()[0].body, /marked the task done/);
    msg("m3", "p", [], "r");
    msg("m4", "x", ["g"], "r"); await b.wakeFor([inv("i4", "g", "m4", "r")]);
    assert.equal(stops().length, 1, "the person's reply cleared it for good");
    assert.ok(queued().includes("i4"));
  });

  test("the same failure twice stops the next hand-off, and a person's reply forgets it", async () => {
    const { mk, msg, inv, stops } = world();
    const b = mk();
    msg("r", "p", ["g", "gem"]); inv("f1", "g", "r", "r", "failed", "Timeout"); inv("f2", "gem", "r", "r", "failed", "timeout ");
    msg("m1", "x", ["g"], "r"); await b.wakeFor([inv("i1", "g", "m1", "r")]);
    assert.match(stops()[0].body, /same failure happened twice/);
    msg("m2", "p", [], "r");
    msg("m3", "x", ["g"], "r"); await b.wakeFor([inv("i3", "g", "m3", "r")]);
    assert.equal(stops().length, 1);
  });

  test("an old thread read for the first time gets no stop line for a loop a person already cleared", async () => {
    const { mk, msg, inv, stops } = world();
    const b = mk();
    msg("r", "p", ["g"]);
    for (const [n, [f, t]] of [["g", "gem"], ["gem", "g"], ["g", "gem"], ["gem", "g"]].entries()) msg("o" + n, f!, [t!], "r");
    msg("p2", "p", ["g"], "r");
    assert.equal(await b.wakeFor([inv("i1", "g", "p2", "r")]), 1);
    assert.equal(stops().length, 0);
  });

  test("empty input wakes nobody and judges nothing", async () => {
    const { mk } = world();
    const b = mk();
    assert.equal(await b.wakeFor([]), 0);
    assert.equal(await b.wakeFor(undefined as never), 0);
  });
});
