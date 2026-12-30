// Runway 40a: a worse version is named once, an ordinary day is quiet, and going back is a person's act.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { IntakeBrain } from "../src/intake.ts";
import { lookDue, p95, verdict } from "../src/health.ts";
import worker from "../src/worker.ts";
// @ts-expect-error plain script
import { previousDeploy } from "../scripts/rollback-pick.mjs";
const M = 60_000, hits = (n: number, ms = 100, status = 200) => Array.from({ length: n }, () => ({ ms, status }));
describe("the rules", () => {
  test("when to look", () => {
    assert.deepEqual([1, 16, 18, 59, 61, 95, 1441, 1501].map((m) => lookDue(0, m * M, [])), ["15m", "15m", null, null, "1h", null, "1d", null]);
    assert.equal(lookDue(0, 61 * M, ["1h"]), null); assert.equal(lookDue(0, 5 * M, ["15m"]), "15m"); assert.equal(lookDue(1000, 0, []), null, "a clock behind the deploy");
  });
  test("one unlucky answer is not a verdict; a pattern is", () => {
    assert.equal(verdict([], [], []), null); assert.equal(verdict([...hits(5), ...hits(1, 100, 502)], hits(50), []), null); assert.match(verdict([...hits(5), ...hits(2, 100, 502)], hits(50), [])!, /2 of 7 requests failed/);
    assert.equal(verdict([...hits(98), ...hits(2, 100, 502)], [...hits(97), ...hits(3, 100, 502)], []), null, "no worse than before"); assert.equal(verdict([...hits(198), ...hits(2, 100, 500)], hits(50), []), null, "under 1.5%");
    assert.equal(verdict(hits(30, 900), hits(50, 850), []), null, "always this slow"); assert.match(verdict(hits(30, 900), hits(50, 200), [])!, /0\.9 s .*0\.2 s before/); assert.equal(verdict(hits(10, 9000), hits(50), []), null, "too few to say"); assert.equal(verdict(hits(30, 1500), [], []), null); assert.match(verdict(hits(30, 2500), [], [])!, /slow/);
    assert.equal(verdict([], [], [{ name: "GitHub", fails: 1 }]), null); assert.match(verdict([], [], [{ name: "GitHub", fails: 2 }])!, /twice in a row/); assert.equal(p95([]), null); assert.equal(p95([...hits(19, 10), ...hits(1, 99)]), 10);
  });
  test("going back picks the last different deploy from main, and nothing else", () => {
    const r = (s: string, conclusion = "success", head_branch = "main") => ({ head_sha: s.repeat(40), conclusion, head_branch });
    assert.equal(previousDeploy([r("a"), r("a"), r("b", "failure"), r("c", "success", "x"), r("d")]), "d".repeat(40)); assert.equal(previousDeploy([r("a")]), null); assert.equal(previousDeploy([]), null);
  });
});
test("a worse version is told once, with the way back, and a new version starts clean", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>(), told: any[] = [], start = Date.now(); let down = false;
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const env: any = { AGENT_KEY: "k", AGENT_ORG: "o", APEX_DOMAIN: "s.example.com", INTAKE_GH_TOKEN: "t", CF_VERSION_METADATA: { id: "v1", timestamp: new Date(start - 86_400_000 * 3).toISOString() } };
  const b = new IntakeBrain(ctx as never, env) as any; b.alert = async (a: any) => { told.push(a); return []; }; b.harbor = async () => { if (down) throw new Error("x"); return {}; }; b.gh = async () => ({});
  for (let i = 0; i < 40; i++) b.tally("v1", 200, 90);
  assert.equal(await b.healthTick(start), "not due"); env.CF_VERSION_METADATA = { id: "v2", timestamp: new Date(start + 1000).toISOString() };
  for (let i = 0; i < 6; i++) b.tally("v2", i < 3 ? 502 : 200, 90);
  assert.match(await b.healthTick(start + 5 * M), /3 of 6/); await b.healthTick(start + 10 * M); assert.equal(told.length, 1); assert.match(told[0].url, /rollback\.yml$/); assert.match(told[0].body, /Nothing was changed/);
  env.CF_VERSION_METADATA = { id: "v3", timestamp: new Date(start + 20 * M).toISOString() }; down = true; assert.equal(await b.healthTick(start + 21 * M), "ok"); assert.match(await b.healthTick(start + 26 * M), /Harbor's server didn't answer/); assert.equal(told.length, 2);
  down = false; assert.equal(await b.healthTick(start + 31 * M), "ok");
});
test("requests are counted without who or what, and counting never breaks an answer", async () => {
  const waits: Promise<unknown>[] = [], env = { AGENT_ORG: "o", APEX_DOMAIN: "s.example.com", WEB_DOMAIN: "a.example.com", CF_VERSION_METADATA: { id: "v" } } as never;
  const r = await (worker.fetch!(new Request("https://o.s.example.com/api/v1/later") as never, env, { waitUntil: (p: Promise<unknown>) => waits.push(p) } as never) as Promise<Response>).catch(() => null); void r;
  assert.equal(waits.length, 1); await Promise.all(waits);
});
test("one way to deploy, and only a person starts a rollback", () => {
  const read = (n: string) => readFileSync(new URL(`../.github/workflows/${n}`, import.meta.url), "utf8"), roll = read("rollback.yml"), dep = read("deploy.yml");
  assert.match(roll, /^on:\n  workflow_dispatch:/m); assert.doesNotMatch(roll, /schedule:|repository_dispatch|push:|wrangler/); assert.match(roll, /uses: \.\/\.github\/workflows\/deploy\.yml/);
  assert.equal(dep.match(/ref: "\$\{\{ inputs\.ref \|\| github\.sha \}\}"/g)!.length, 2, "both jobs deploy the same commit"); assert.doesNotMatch(dep.slice(dep.indexOf("workflow_dispatch"), dep.indexOf("workflow_call")), /\bref:/, "the ordinary deploy still means main as it is");
});
