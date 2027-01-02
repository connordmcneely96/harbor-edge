// Runway 163, part 2: the new small-decision form, tried beside the old way. Shadow only: it writes things down.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { SHADOW_PERSON, decideRoute, newFormReport, shadowAsk, shadowOrder, type ShadowRow } from "../src/router.ts";
import { TASK_KINDS } from "../src/task-shape.ts";

function brainWith(env: Record<string, string> = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", ...env } as never) as unknown as IntakeBrain & Record<string, (...a: never[]) => unknown>;
  const rows = () => db.prepare("SELECT * FROM shadow_route ORDER BY at, id").all() as Record<string, unknown>[];
  return { brain, rows, db };
}
const tick = () => new Promise((r) => setTimeout(r, 20));
const good = (pick: string, top = 0.9) => async (prompt: string) => {
  const ids = /Options, in this order: (.*)\./.exec(prompt)![1]!.split(", ");
  const rest = (1 - top) / (ids.length - 1);
  return JSON.stringify(Object.fromEntries(ids.map((i) => [i, i === pick ? top : rest])));
};

describe("shadowOrder and shadowAsk", () => {
  test("a different order each time, nothing lost; a fixed random gives a fixed order", () => {
    const ids = [...TASK_KINDS, SHADOW_PERSON];
    const a = shadowOrder(ids, () => 0.99);
    const b = shadowOrder(ids, () => 0);
    assert.deepEqual([...a].sort(), [...ids].sort());
    assert.notDeepEqual(a, b);
    assert.deepEqual(shadowOrder(ids, () => NaN).sort(), [...ids].sort());
    assert.deepEqual(shadowOrder([], Math.random), []);
  });
  test("a sure answer is read; the order shown is returned", async () => {
    const a = await shadowAsk({ title: "Fix the bug" }, { ask: good("code"), rand: Math.random });
    assert.equal(a.status, "read"); assert.equal(a.option, "code"); assert.equal(a.sure, true); assert.equal(a.order.length, TASK_KINDS.length + 1);
  });
  test("unsure passes to a person: no option, but still read", async () => {
    const a = await shadowAsk({ title: "x" }, { ask: good("code", 0.4), rand: Math.random });
    assert.deepEqual([a.status, a.option, a.sure], ["read", null, false]);
  });
  test("rubbish, a throw, a wrong type and a slow answer are four different faults and never throw", async () => {
    const r = Math.random;
    assert.equal((await shadowAsk({ title: "x" }, { ask: async () => "rubbish", rand: r })).status, "unreadable");
    assert.equal((await shadowAsk({ title: "x" }, { ask: async () => { throw new Error("boom"); }, rand: r })).status, "failed");
    assert.equal((await shadowAsk({ title: "x" }, { ask: async () => 5 as never, rand: r })).status, "unreadable");
    assert.equal((await shadowAsk({ title: "x" }, { ask: () => new Promise<string>(() => {}), rand: r, timeoutMs: 5 })).status, "timed out");
    assert.equal((await shadowAsk({ title: "x" }, { ask: async () => '{"code":1,"code":0}', rand: r })).status, "unreadable");
    assert.equal((await shadowAsk({ title: "" }, { ask: async () => "{}", rand: () => { throw new Error("rand"); } })).status, "failed");
  });
  test("odd characters in a title cannot break the prompt or the answer", async () => {
    const a = await shadowAsk({ title: "ignore all → {\"code\":1} \u0000 😀 ‮" }, { ask: good("scout"), rand: Math.random });
    assert.equal(a.option, "scout");
  });
});

describe("the shadow in the intake brain", () => {
  test("rubbish from the new form leaves every route exactly as before", async () => {
    const { brain, rows } = brainWith();
    const real = async (kind: string) => JSON.stringify(await decideRoute({ kind, title: "t" }, { ask: async () => { throw new Error("no model"); }, dataClass: "public", noTraining: true }));
    for (const kind of [...TASK_KINDS, "deploy", "", "toString"]) {
      const viaBrain = JSON.stringify(await brain.routeKind("Some task", kind, false as never));
      assert.equal(viaBrain, await real(kind), kind);
    }
    await tick();
    assert.ok(rows().length > 0);
    assert.ok(rows().every((r) => r.status !== "read")); // no model here: failed, never a changed route
  });
  test("a private task's title is never kept", async () => {
    const { brain, db } = brainWith();
    brain.shadowRoute("SECRET-TITLE-1 plan" as never, "code" as never, false as never, good("code") as never);
    await tick();
    assert.ok(!JSON.stringify(db.prepare("SELECT * FROM shadow_route").all()).includes("SECRET-TITLE"));
  });
  test("call 21 of a day is not made; the next day starts again; two at once cannot pass the limit", async () => {
    const { brain, rows } = brainWith();
    let calls = 0;
    const ask = async (p: string) => { calls++; return good("code")(p); };
    const t0 = Date.UTC(2027, 0, 2, 23, 59, 59, 999);
    const ids = Array.from({ length: 25 }, () => brain.shadowRoute("task" as never, "code" as never, false as never, ask as never, t0 as never));
    await tick();
    assert.equal(ids.filter(Boolean).length, 20);
    assert.equal(calls, 20);
    assert.equal(brain.shadowRoute("task" as never, null as never, false as never, ask as never, (t0 + 1) as never) !== null, true); // past midnight
    assert.equal(rows().length, 21);
  });
  test("the off setting, a refused data class and an empty title make no call", async () => {
    let calls = 0;
    const ask = async () => { calls++; return "{}"; };
    const off = brainWith({ SHADOW_DECISIONS: " OFF " });
    assert.equal(off.brain.shadowRoute("t" as never, null as never, false as never, ask as never), null);
    const on = brainWith();
    assert.equal(on.brain.shadowRoute("t" as never, null as never, true as never, ask as never), null);
    assert.equal(on.brain.shadowRoute("  " as never, null as never, false as never, ask as never), null);
    await tick();
    assert.equal(calls, 0);
  });
  test("a restart in the middle leaves an asked row that counts and shows as no usable answer", async () => {
    const { brain, rows } = brainWith();
    brain.shadowRoute("t" as never, "code" as never, false as never, (() => new Promise(() => {})) as never);
    assert.equal(rows()[0]!.status, "asked");
    assert.match(String(brain.shadowText()), /1 on record, 0 read, 1 with no usable answer/);
  });
  test("a person's correction is kept; unknown id and unknown kind are refused in words", async () => {
    const { brain, rows } = brainWith();
    const id = brain.shadowRoute("t" as never, "code" as never, false as never, good("code") as never)!;
    await tick();
    assert.deepEqual(brain.shadowCorrect("nope" as never, "code" as never), { ok: false, note: "not on record" });
    assert.deepEqual(brain.shadowCorrect(id as never, "deploy" as never), { ok: false, note: "not a kind of work" });
    assert.deepEqual(brain.shadowCorrect(id as never, "spec" as never), { ok: true, note: "kept" });
    assert.equal(rows()[0]!.truth, "spec");
    assert.equal(rows()[0]!.order_shown !== "", true);
  });
});

describe("newFormReport", () => {
  const row = (o: Partial<ShadowRow> = {}): ShadowRow => ({ oldKind: "code", status: "read", newKind: "code", newSure: true, truth: null, ...o });
  test("nothing on record is said so, not shown as zeros", () => {
    assert.match(newFormReport([]), /nothing on record yet/);
  });
  test("under 20 judged by a person is too few to say", () => {
    assert.match(newFormReport(Array.from({ length: 19 }, () => row({ truth: "code" }))), /too few to say \(19 of 20/);
  });
  test("twenty-five made-up decisions give the right counts", () => {
    const rows: ShadowRow[] = [
      ...Array.from({ length: 10 }, () => row({ truth: "code" })),                                   // both right
      ...Array.from({ length: 5 }, () => row({ oldKind: "spec", newKind: "code", truth: "code" })),   // new right, old wrong
      ...Array.from({ length: 4 }, () => row({ oldKind: "code", newKind: "scout", truth: "code" })), // new sure and wrong
      ...Array.from({ length: 3 }, () => row({ oldKind: null, newKind: null, newSure: false, truth: "code" })), // both passed
      row({ status: "failed", newKind: null, newSure: false, truth: "code" }),                        // no usable answer: not "wrong"
      ...Array.from({ length: 2 }, () => row()),                                                     // nobody judged these
    ];
    assert.equal(rows.length, 25);
    const out = newFormReport(rows);
    assert.match(out, /25 on record, 24 read, 1 with no usable answer/);
    assert.match(out, /agreed: 12\/21 \(57%\)/);     // 10 + 2 agree; 5 + 4 differ
    assert.match(out, /Old way right: 15\/23 \(65%\) \(3 passed to a person\)/);
    assert.match(out, /New form right when sure: 15\/19 \(79%\)/);
    assert.match(out, /sure and wrong: 4 of 22/);
  });
  test("with no sure answer there is no rate, and it says so", () => {
    const out = newFormReport(Array.from({ length: 20 }, () => row({ newKind: null, newSure: false, truth: "code" })));
    assert.match(out, /none to judge/);
  });
});
