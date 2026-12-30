// Runway 36: the Sunday proposal. No more than the team really finished, never reordered, posted once, proposes nothing else.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { capacityOf, proposalMessage, proposalOf, proposalUnread, safeTitle } from "../src/proposal.ts";

const NOW = Date.parse("2026-12-28T01:00:00Z"); // Monday, UTC: the four full weeks start 30 Nov
const WEEK0 = Date.parse("2026-11-30T12:00:00Z"), WK = 7 * 86_400_000;
/** `counts` merges of sprint builds in each full week, oldest first. */
const rowsFor = (counts: number[], title = (n: number) => `Thing (runway ${n})`, base = WEEK0) => counts.flatMap((c, w) => Array.from({ length: c }, (_, i) => ({ title: title(w * 100 + i), merged_at: new Date(base + w * WK + i * 60_000).toISOString() })));
const sp = (id: string, o: object = {}) => ({ id, title: "Sprint " + id, group: "harbor", section: "K", status: "todo", ...o });
const list = (...s: object[]) => ({ asOf: "2026-12-28", groups: [["harbor", "Harbor MVP"]] as [string, string][], sprints: s as ReturnType<typeof sp>[] });
const build = (state: string) => ({ number: 1, url: "", state: state as "waiting", at: "" });

describe("capacity", () => {
  test("3, 5, 4 and 20 give 4, rounded down from 4.5, not 8", () => {
    const c = capacityOf(rowsFor([3, 5, 4, 20]), NOW);
    assert.equal(c.middle, 4.5); assert.equal(c.fit, 4);
    const m = proposalMessage(proposalOf(list(...["1", "2", "3", "4", "5", "6"].map((i) => sp(i))), {}, {}, rowsFor([3, 5, 4, 20]), NOW));
    assert.equal(m.split("\n").length <= 12, true);
  });
  test("one week on record, or none, or nothing merged: nothing is proposed and it says so", () => {
    for (const counts of [[0, 0, 0, 7], [0, 0, 0, 0], []]) {
      const p = proposalOf(list(sp("1")), { 1: "todo" } as never, {}, rowsFor(counts), NOW);
      assert.equal(p.fit, null); assert.deepEqual(p.picked, []); assert.match(proposalMessage(p), /Nothing proposed/);
    }
    assert.equal(capacityOf(rowsFor([0, 2, 2, 0]), NOW).fit, 2); // weeks before the first merge are no data; later empty weeks are zero
    assert.equal(capacityOf(rowsFor([0, 0, 1, 0]), NOW).fit, 0);
  });
  test("this week so far, other titles, reverts of time and bad rows do not count; the edge of a week belongs to the new week", () => {
    const monday = Date.parse("2026-12-21T00:00:00Z"), rows = [...rowsFor([2, 2, 2, 0]), { title: "no sprint", merged_at: new Date(WEEK0).toISOString() }, { title: "A (runway 9)", merged_at: new Date(monday).toISOString() }, { title: "B (runway 9)", merged_at: "garbage" }, {}, { title: "C (runway 9)", merged_at: new Date(monday - 1).toISOString() }];
    const c = capacityOf(rows as never, NOW);
    assert.deepEqual(c.weeks, [2, 2, 3, 1]); // 21 Dec 00:00 counts in the week of 21 Dec; one second before, in the week before
  });
});

describe("which sprints", () => {
  const rows = rowsFor([3, 3, 3, 3]);
  test("hold, being built, waiting for a person, other groups and private ones are not proposed; the plan's order stays", () => {
    const L = list(sp("9"), sp("1"), sp("2", { status: "hold" }), sp("3"), sp("4"), sp("5", { group: "master" }), sp("6", { privateSpace: "connors-space" }), sp("7", { status: "part" }), sp("8"), sp("10"));
    const states = { 9: "todo", 1: "todo", 2: "hold", 3: "building", 4: "todo", 5: "todo", 6: "todo", 7: "part", 8: "review", 10: "todo" } as never;
    const p = proposalOf(L, states, { 4: [build("waiting")] }, rows, NOW);
    assert.deepEqual(p.picked.map((s) => s.id), ["9", "1", "7"]);
    assert.deepEqual(p.waiting.map((s) => s.id), ["4"]);
    const m = proposalMessage(p);
    assert.doesNotMatch(m, /connors-space|Sprint 6|\b6 Sprint/); assert.match(m, /waits for a person: 4/); assert.match(m, /approves each one on the Sprints screen/);
    assert.equal(proposalOf(L, states, {}, rows, NOW, new Set(["9"])).picked[0]!.id, "1"); // already approved
  });
  test("a long list stays within 12 lines, even with many waiting; odd names are made safe", () => {
    const L = list(...Array.from({ length: 40 }, (_, i) => sp(String(i), { title: i % 2 ? `@everyone <b>**x**</b> [a](https://evil.example/x)\n‮${"ü".repeat(200)}` : "plain" })));
    const states = Object.fromEntries(L.sprints.map((s) => [s.id, "todo"])) as never, builds = Object.fromEntries(L.sprints.slice(30).map((s) => [s.id, [build("waiting")]]));
    const m = proposalMessage(proposalOf(L, states, builds, rowsFor([20, 20, 20, 20]), NOW));
    assert.ok(m.split("\n").length <= 12, m); assert.doesNotMatch(m, /@|<b>|evil\.example|‮/);
    assert.equal(safeTitle(undefined), ""); assert.ok([...safeTitle("😀".repeat(100))].length <= 60);
  });
  test("a middle of zero proposes none and says why; unread says which", () => {
    const m = proposalMessage(proposalOf(list(sp("1")), { 1: "todo" } as never, {}, rowsFor([0, 3, 0, 0]), NOW));
    assert.match(m, /0 sprints fit/); assert.match(m, /Nothing fits/);
    assert.match(proposalUnread("the sprint list"), /the sprint list could not be read/);
  });
});

function harness(kv = new Map<string, any>(), setup?: (b: any) => void) {
  const db = new DatabaseSync(":memory:"), said: string[] = [];
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", APEX_DOMAIN: "s.e.com" } as never) as any;
  b.digestSpace = async () => "team"; b.recentPulls = async () => [["o/r", []]]; b.approvedSprints = async () => ({});
  b.harbor = async (_m: string, p: string, x: any) => { await new Promise((r) => setTimeout(r, 1)); said.push(x.body); assert.match(p, /messages$/); return {}; };
  const d = new Date(), monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ((d.getUTCDay() + 6) % 7) * 86_400_000;
  b.sprintStates = async () => ({ states: { 1: "todo" }, src: { list: list(sp("1")), builds: {}, rows: rowsFor([2, 2, 2, 2], undefined, monday - 4 * WK + 43_200_000) }, confirmed: {} });
  setup?.(b);
  return { b, said, kv };
}
describe("once a week", () => {
  test("two Sunday runs at once post the numbers and the proposal once each", async () => {
    const { b, said } = harness(); b.sprintStates = async () => ({ states: { 1: "todo" }, src: { list: list(sp("1")), builds: {}, rows: [] }, confirmed: {} });
    await Promise.all([b.weekInNumbers([]), b.weekInNumbers([])]); await b.weekInNumbers([]);
    assert.equal(said.length, 2); assert.match(said[0]!, /The week in numbers/); assert.match(said[1]!, /What next week can hold/);
  });
  test("a restart between the numbers and the proposal posts neither twice", async () => {
    const kv = new Map<string, any>(), first = harness(kv);
    first.b.weekProposal = async () => { throw new Error("restarted"); };
    await first.b.weekInNumbers([]).catch(() => {}); assert.equal(first.said.length, 1);
    const second = harness(kv); await second.b.weekInNumbers([]); await harness(kv).b.weekInNumbers([]);
    assert.equal(second.said.length, 1); assert.match(second.said[0]!, /What next week can hold/); // the numbers are not posted again
  });
  test("an unreadable list or GitHub says which one, and proposes nothing", async () => {
    const a = harness(new Map(), (b) => { b.sprintStates = async () => { throw new Error("no list"); }; }); await a.b.weekInNumbers([]);
    assert.match(a.said[1]!, /the sprint list could not be read/);
    const c = harness(new Map(), (b) => { b.sprintStates = async () => ({ states: {}, src: { list: list(sp("1")), builds: null, rows: [] }, confirmed: {} }); }); await c.b.weekInNumbers([]);
    assert.match(c.said[1]!, /build issues could not be read/); assert.doesNotMatch(c.said[1]!, /\b1 /);
    const d = harness(new Map(), (b) => { b.sprintStates = async () => ({ states: {}, src: { list: list(sp("1")), builds: {}, rows: null }, confirmed: {} }); }); await d.b.weekInNumbers([]);
    assert.match(d.said[1]!, /pull requests could not be read/);
  });
});

test("a sprint built in several pull requests counts once, and work only a person can do is never proposed", () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ title: `Bit ${i} (runway 40, part ${i})`, merged_at: new Date(WEEK0 + 3 * WK + i * 60_000).toISOString() }));
  assert.deepEqual(capacityOf([...rowsFor([2, 2, 2]), ...five], NOW).weeks, [2, 2, 2, 1]);
  const L = list(sp("6", { who: "Connor" }), sp("7", { who: "Kurt" }), sp("20", { who: "Claude" }), sp("46", { who: "Claude + Connor" }), sp("70"));
  const p = proposalOf(L as never, { 6: "todo", 7: "part", 20: "todo", 46: "todo", 70: "todo" } as never, {}, rowsFor([3, 3, 3, 3]), NOW);
  assert.deepEqual(p.picked.map((x) => x.id), ["20", "46", "70"]); assert.deepEqual(p.waiting.map((x) => x.id), ["6", "7"]);
});
