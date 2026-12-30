// Runway 102 and 37: the numbers are counted, a missing one is said to be missing, and the team hears once a week.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { median, qualityOf, share, span, weekMessage } from "../src/quality.ts";
// @ts-expect-error plain browser module
import { qualityRows } from "../harbor-app/progress.js";
const END = Date.parse("2026-12-28T00:00:00Z"), iso = (h: number) => new Date(END - h * 3_600_000).toISOString();
const P = [{ title: "a", created_at: iso(30), merged_at: iso(28), closed_at: iso(28) }, { title: "b", created_at: iso(20), merged_at: iso(10), closed_at: iso(10) }, { title: 'Revert "a"', created_at: iso(6), merged_at: iso(5.9), closed_at: iso(5.9) }, { title: "c", created_at: iso(9), merged_at: null, closed_at: iso(2) }, { title: "open", created_at: iso(3), merged_at: null, closed_at: null }, { title: "old", created_at: iso(9999), merged_at: iso(9000), closed_at: iso(9000) }, { title: "later", created_at: iso(1), merged_at: iso(-5), closed_at: iso(-5) }, {}];
describe("the counts", () => {
  test("only what was settled in the window counts", () => {
    const q = qualityOf(P, [{ repo: "O/r", issue: 1, at: END - 1, outcome: "failed" }, { repo: "o/r", issue: 1, at: END - 1, outcome: "worked" }, { repo: "o/r", issue: 2, at: END - 1, outcome: "worked" }, { repo: "o/r", issue: 3, at: 5, outcome: "failed" }], END);
    assert.deepEqual(q, { days: 28, settled: 4, merged: 3, unused: 1, undone: 1, hours: 6, tasks: 2, reworked: 1 });
    assert.deepEqual(qualityOf([], [], END), { days: 28, settled: 0, merged: 0, unused: 0, undone: 0, hours: null, tasks: 0, reworked: 0 }); assert.equal(median([3, 1, 2]), 2); assert.equal(median([]), null);
    assert.deepEqual([share(3, 4), share(0, 0), span(null), span(0.2), span(5.25), span(72)], ["75%", "–", "–", "12 min", "5.3 h", "3 days"]);
  });
  test("the words never make a gap look like a zero", () => {
    assert.match(weekMessage(null, null, { usd: 0, calls: 0 }), /could not be read/); const q = qualityOf(P, [], END), m = weekMessage(q, null, { usd: 1.234, calls: 9 }); assert.match(m, /75%/); assert.match(m, /none on record/); assert.match(m, /\$1\.23 for 9 calls/); assert.match(m, /isn't known/); assert.doesNotMatch(m, /week before/);
    assert.match(weekMessage(q, q, { usd: 0, calls: 0 }), /the week before: 75%/); assert.deepEqual(qualityRows(q, null).map((r: string[]) => r[1]), ["75%", "6 h", "None on record", "1"]);
  });
});
test("posted once a week, also after a retry, with the spend of the week that ended", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>(), said: string[] = [];
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", APEX_DOMAIN: "s.e.com" } as never) as any; b.weekProposal = async () => {}; /* the proposal (36) has its own test */ b.digestSpace = async () => "team"; b.recentPulls = async () => [["o/r", []]]; b.harbor = async (_m: string, _p: string, x: any) => { said.push(x.body); return {}; };
  await b.weekInNumbers([]); await b.weekInNumbers([]); assert.equal(said.length, 1); assert.match(said[0]!, /The week in numbers/);
  kv.clear(); b.recentPulls = async () => null; await b.weekInNumbers([]); assert.match(said[1]!, /could not be read/);
});
