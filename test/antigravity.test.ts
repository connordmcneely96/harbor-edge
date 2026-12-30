// Antigravity starts on a mention: one call, the right limits, no key where it doesn't belong, and the hourly run as the fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { JOB, credentialId, dailyRuns, runBody, startAntigravity, starter } from "../src/antigravity.ts";
import { IntakeBrain } from "../src/intake.ts";

const KEY = "AQ.test-google-key-000000", SEAT = "rbk_seat-key-1";
const env = { ANTIGRAVITY_API_KEY: KEY, ANTIGRAVITY_SEAT_KEY: SEAT, AGENT_ORG: "team", APEX_DOMAIN: "spaces.x.test" };
const s = starter(env)!;

test("off when a piece is missing or is not a key; limits read from settings, junk falls back", () => {
  assert.equal(s.host, "team.spaces.x.test"); assert.equal(s.tokens, 3_000_000); assert.equal(dailyRuns({}), 6);
  for (const bad of [{ ANTIGRAVITY_API_KEY: "" }, { ANTIGRAVITY_API_KEY: "short" }, { ANTIGRAVITY_SEAT_KEY: "hello" }, { ANTIGRAVITY_SEAT_KEY: undefined }, { AGENT_ORG: "" }, { APEX_DOMAIN: "x" }, { ANTIGRAVITY_DAILY_RUNS: "0" }]) assert.equal(starter({ ...env, ...bad }), null, JSON.stringify(bad));
  assert.equal(starter({ ...env, ANTIGRAVITY_SEAT_KEY: ` Bearer ${SEAT}\n` })!.seat, SEAT);
  for (const [v, n] of [["3", 3], ["-1", 6], ["1.5", 6], ["many", 6], ["", 6], ["9999", 48]] as const) assert.equal(dailyRuns({ ANTIGRAVITY_DAILY_RUNS: v }), n, v);
});
test("the run may reach only the repo, its packages and Harbor, and holds no key and no word of the mention", async () => {
  const b = runBody(s, "harbor-seat-1") as any, list = b.environment.network.allowlist;
  assert.deepEqual(list[0], { domain: "team.spaces.x.test", credential: "harbor-seat-1" });
  assert.ok(!list.some((r: any) => r.domain.includes("*"))); assert.equal(list.filter((r: any) => r.credential).length, 1);
  assert.equal(b.agent_config.max_total_tokens, 3_000_000); assert.equal(b.background, true);
  assert.doesNotMatch(JSON.stringify(b), /rbk_|AQ\./); assert.match(JOB, /Never push, open a pull request, merge, deploy/); assert.doesNotMatch(JOB, /rbk_/);
  assert.notEqual(await credentialId(SEAT), await credentialId(`${SEAT}x`)); assert.doesNotMatch(await credentialId(SEAT), /seat-key/);
});
test("the seat key is kept with Google once, and the run starts whether or not it was there already", async () => {
  for (const first of [new Response("{}"), new Response("{}", { status: 409 }), new Response('{"error":{"status":"ALREADY_EXISTS"}}', { status: 400 })]) {
    const calls: [string, any][] = [];
    const id = await startAntigravity(s, async (r) => { calls.push([r.url, await r.json()]); assert.equal(r.headers.get("x-goog-api-key"), KEY); return calls.length === 1 ? first : Response.json({ id: "int_1", status: "in_progress" }); });
    assert.equal(id, "int_1"); assert.deepEqual(calls.map((c) => c[0].split("/v1beta")[1]), ["/credentials", "/interactions"]); assert.equal(calls[0]![1].token, SEAT);
  }
});
test("a refusal says what to fix, and never a key or Google's own words", async () => {
  for (const [status, re] of [[401, /refused the key/], [403, /refused the key/], [429, /spend cap/], [404, /no longer offers/], [400, /API may have changed/], [503, /did not answer/]] as const) {
    let n = 0; await assert.rejects(startAntigravity(s, async () => (++n === 1 ? new Response("{}") : new Response(`secret ${KEY}`, { status }))), (e: Error) => re.test(e.message) && !e.message.includes(KEY) && !e.message.includes(SEAT));
  }
  let calls = 0; await assert.rejects(startAntigravity(s, async () => { calls++; return new Response("{}", { status: 403 }); })); assert.equal(calls, 1, "no run without the seat key");
  for (const odd of ["not json", "{}", '{"id":"x","status":"failed"}']) { let n = 0; await assert.rejects(startAntigravity(s, async () => (++n === 1 ? new Response("{}") : new Response(odd))), /did not start/); }
});

function brain(extra = {}) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>(), told: any[] = [];
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])), one: () => st.get(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { ...env, AGENT_KEY: "k", WEB_DOMAIN: "app.x.test", ...extra } as never) as any;
  b.harbor = async () => ({ members: [{ id: "ag", displayName: "Antigravity", ownerId: "u" }] }); b.alert = async (a: any) => { told.push(a); return []; };
  return { b, kv, told };
}
const inv = (id: string) => ({ id, agentId: "ag", state: "pending", conversation: { spaceId: "s1", threadRootId: "m1" } });
test("in Harbor: a mention starts one run, a repeat starts none, the day's limit holds, and a refusal costs no run", async () => {
  const real = globalThis.fetch; let runs = 0, refuse = 0;
  globalThis.fetch = (async (r: Request) => { if (r.url.endsWith("/credentials")) return new Response("{}"); if (refuse) return new Response("", { status: refuse }); runs++; return Response.json({ id: `i${runs}`, status: "in_progress" }); }) as never;
  try {
    const { b, kv, told } = brain({ ANTIGRAVITY_DAILY_RUNS: "2" });
    assert.equal(await b.wakeFor([inv("1")]), 1); assert.equal(await b.wakeFor([inv("1")]), 0); await b.drainInbox(); await b.drainInbox();
    assert.equal(runs, 1); assert.match(await b.wakeLine(), /Antigravity wake: on, last .* started Antigravity \(1 of 2 today\)/);
    refuse = 429; await b.wakeFor([inv("2")]); await b.drainInbox(); assert.equal(kv.get("antigravity:runs").n, 1, "a refusal is not a run"); refuse = 0;
    b.ctx.storage.sql.exec("DELETE FROM inbox"); await b.wakeFor([inv("3"), inv("4"), inv("5")]); await b.drainInbox();
    assert.equal(runs, 2); assert.match(await b.wakeLine(), /2 runs today, the most allowed: this one waits for the hourly run/); assert.equal(told.length, 0);
    kv.set("antigravity:runs", { day: "2020-01-01", n: 2 }); await b.wakeFor([inv("6")]); await b.drainInbox(); assert.equal(runs, 3, "a new day");
    const off = brain({ ANTIGRAVITY_API_KEY: "" }).b; assert.equal(await off.wakeFor([inv("1")]), 0); assert.match(await off.wakeLine(), /Antigravity wake: off, it looks once an hour/);
  } finally { globalThis.fetch = real; }
});
