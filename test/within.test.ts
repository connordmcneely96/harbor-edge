// 31 Dec: one call that never answered stopped every build after it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { NoAnswer, OnePass, PASS_MS, within } from "../src/within.ts";
import { outcomeOf } from "../src/outbox.ts";

const never = () => new Promise<never>(() => {});

test("no answer is its own outcome: not refused, and said with what was asked", async () => {
  const err = await within(never(), 5, "GitHub POST /repos/o/r/issues").then(() => null, (e) => e);
  assert.ok(err instanceof NoAnswer); assert.match(err.message, /GitHub POST \/repos\/o\/r\/issues: no answer/); assert.equal(outcomeOf(err), "unknown");
  assert.equal(await within(Promise.resolve(7), 1000, "x"), 7); await assert.rejects(within(Promise.reject(new Error("→ 403")), 1000, "x"), /403/);
});

test("a failure that comes after the wait is over breaks nothing", async () => {
  let fail!: (e: Error) => void; const late = new Promise<void>((_, no) => { fail = no; }); await assert.rejects(within(late, 5, "x"), NoAnswer);
  let loud = 0; const hear = () => void loud++; process.on("unhandledRejection", hear); fail(new Error("late")); await new Promise((r) => setTimeout(r, 10)); process.off("unhandledRejection", hear); assert.equal(loud, 0);
});

test("one pass at a time; a stuck one is given up, and its late end doesn't clear the new one", async () => {
  const p = new OnePass(); let t = 0, runs = 0, endOld!: () => void; const said: number[] = [], clock = () => t;
  void p.go(() => { runs++; return new Promise<void>((ok) => { endOld = ok; }); }, (at) => said.push(at), clock); t = PASS_MS - 1; void p.go(async () => { runs++; }, (at) => said.push(at), clock); assert.equal(runs, 1);
  t = PASS_MS; let endNew!: () => void; const second = p.go(() => { runs++; return new Promise<void>((ok) => { endNew = ok; }); }, (at) => said.push(at), clock); assert.equal(runs, 2); assert.deepEqual(said, [0]);
  endOld(); await new Promise((r) => setTimeout(r, 1)); void p.go(async () => { runs++; }, () => {}, clock); assert.equal(runs, 2, "the new pass still holds the place");
  endNew(); await second; await p.go(async () => { runs++; }, () => {}, clock); assert.equal(runs, 3);
});

test("a pass that throws at once frees the place", async () => { const p = new OnePass(); await assert.rejects(p.go(async () => { throw new Error("x"); })); let ran = 0; await p.go(async () => { ran++; }); assert.equal(ran, 1); });

test("the build queue: after a pass that never ends, the next one still looks", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(); const sql = { exec: (q: string, ...b: unknown[]) => { const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows, one: () => rows[0]! }; } };
  const storage = { sql, list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k), getAlarm: async () => null, setAlarm: async () => {} };
  const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)({ storage, blockConcurrencyWhile: (f: () => Promise<unknown>) => f() }, { HUB_AGENT_KEY_CLAUDE: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", APEX_DOMAIN: "x.test" });
  let looks = 0; b.hubSweepOnce = () => { looks++; return looks === 1 ? never() : Promise.resolve("ok: 0 waiting, 0 filed"); };
  const real = Date.now; let t = real(); Date.now = () => t;
  try { void b.hubSweep(); void b.hubSweep(); assert.equal(looks, 1); t += PASS_MS; await b.hubSweep(); assert.equal(looks, 2); assert.match(String((kv.get("hub:last") as { outcome: string }).outcome), /^ok/); } finally { Date.now = real; }
});
