// Runway 76, part 1: what each agent used this week.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { usageWeek, WEEK_MS } from "../src/usage-week.ts";
import { usageRows } from "../harbor-app/agents.js";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const mk = () => {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE attempts (key TEXT PRIMARY KEY, repo TEXT, issue INTEGER, agent TEXT, at INTEGER, outcome TEXT, why TEXT)");
  d.exec("CREATE TABLE hub (id TEXT PRIMARY KEY, repo TEXT, issue INTEGER, issue_url TEXT, space_id TEXT, root_id TEXT, state TEXT, reported_at INTEGER)");
  let n = 0;
  return {
    sql: { exec: (q: string, ...b: unknown[]) => { const st = d.prepare(q); return /^\s*SELECT/i.test(q) ? { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] } : (st.run(...(b as never[])), { toArray: () => [] }); } },
    att: (agent: string, at: number, outcome = "worked", issue = ++n, repo = "o/r") => d.prepare("INSERT INTO attempts VALUES (?,?,?,?,?,?,'')").run("k" + ++n, repo, issue, agent, at, outcome),
    hub: (issue: number, at: number | null, repo = "o/r") => d.prepare("INSERT INTO hub (id, repo, issue, reported_at) VALUES (?,?,?,?)").run("h" + ++n, repo, issue, at),
  };
};
const H = 3_600_000;

describe("usage this week", () => {
  test("three agents, this week and before", () => {
    const t = mk();
    for (let i = 0; i < 5; i++) t.att("claude", NOW - H * (i + 1), "worked");
    t.att("claude", NOW - H, "failed"); t.att("claude", NOW - H, "blocked");
    for (let i = 0; i < 4; i++) t.att("claude", NOW - WEEK_MS - H * (i + 1));
    t.att("grok", NOW - 2 * H, "worked"); t.att("grok", NOW - 3 * H, "failed");
    t.att("gemini", NOW - WEEK_MS - H);
    assert.deepEqual(usageWeek(t.sql, NOW), [
      { agent: "claude", runs: 7, merged: 5, nothing: 2, before: 4 },
      { agent: "grok", runs: 2, merged: 1, nothing: 1, before: 0 },
      { agent: "gemini", runs: 0, merged: 0, nothing: 0, before: 1 },
    ]);
  });
  test("the edge of the seventh day", () => {
    const t = mk();
    t.att("claude", NOW - WEEK_MS); t.att("claude", NOW - WEEK_MS - 1); t.att("claude", NOW - 2 * WEEK_MS); t.att("claude", NOW - 2 * WEEK_MS - 1); t.att("claude", NOW + 1);
    assert.deepEqual(usageWeek(t.sql, NOW), [{ agent: "claude", runs: 1, merged: 1, nothing: 0, before: 2 }]);
  });
  test("a run in both tables counts once", () => {
    const t = mk();
    t.att("grok", NOW - H, "worked", 9, "O/R"); t.hub(9, NOW - 2 * H, "o/r"); t.hub(9, NOW - 3 * H, "o/r");
    t.hub(10, NOW - H); t.hub(10, NOW - 2 * H); // two events on one hub-only run: once
    assert.deepEqual(usageWeek(t.sql, NOW), [{ agent: "grok", runs: 1, merged: 1, nothing: 0, before: 0 }, { agent: "unknown", runs: 1, merged: 0, nothing: 0, before: 0 }]);
  });
  test("a finished patch job is not counted beside the pull request it became", () => {
    const t = mk(); t.att("grok", NOW - H, "worked", 286); t.hub(290, NOW - 2 * H); t.sql.exec("UPDATE hub SET state = 'merged'"); t.hub(300, NOW - H); t.sql.exec("UPDATE hub SET state = 'working' WHERE issue = 300");
    assert.deepEqual(usageWeek(t.sql, NOW).map((x) => [x.agent, x.runs]), [["grok", 1], ["unknown", 1]]);
  });
  test("an unknown engine is counted as such, never given to anyone", () => {
    const t = mk();
    t.att("", NOW - H); t.att("???", NOW - H, "failed"); t.att("claude", NOW - H);
    const r = usageWeek(t.sql, NOW);
    assert.deepEqual(r.map((x) => [x.agent, x.runs]), [["claude", 1], ["unknown", 2]]);
  });
  test("odd names stay plain tokens; empty or missing tables give nothing", () => {
    const t = mk(); t.att("Grok <b>x</b>\n", NOW - H); t.hub(1, null);
    assert.deepEqual(usageWeek(t.sql, NOW).map((x) => x.agent), ["grokbxb"]);
    assert.deepEqual(usageWeek(mk().sql, NOW), []);
    assert.deepEqual(usageWeek({ exec: () => { throw new Error("no table"); } }, NOW), []);
    assert.deepEqual(usageWeek(t.sql, NaN), []);
  });
  test("the screen's words", () => {
    assert.deepEqual(usageRows([{ agent: "claude", runs: 7, merged: 5, nothing: 2, before: 4 }, { agent: "unknown", runs: 1, merged: 0, nothing: 0, before: 0 }]),
      [{ name: "Claude", text: "7 runs, 5 merged", before: "4 before" }, { name: "Not on record", text: "1 run, 0 merged", before: "0 before" }]);
    assert.deepEqual(usageRows([]), []); assert.deepEqual(usageRows(undefined), []);
  });
});

// ── Runway 76, part 2: the floor on wake-ups and the usage lines ──
import { FLOOR_MS, floorGate, floorNext, floorRelease, usageIntent, usageLines, usageText, usageWeekRead, wakeWeekRead, PLAN_NOT_ON_RECORD } from "../src/usage-week.ts";

const wk = (id: string, engine = "grok", root = "r1") => ({ id, engine, spaceId: "s1", threadRootId: root });
const T0 = Date.parse("2026-12-31T10:00:00Z");

describe("the floor on wake-ups", () => {
  test("two agent messages 30 s apart: one wake naming both", () => {
    const t = mk(), sent: any[] = [];
    assert.equal(floorGate(t.sql, wk("a"), false, T0).action, "wake");
    assert.equal(floorGate(t.sql, wk("b"), false, T0 + 30_000).action, "held");
    assert.equal(floorNext(t.sql), T0 + FLOOR_MS);
    assert.equal(floorRelease(t.sql, (w) => (sent.push(w), true), T0 + FLOOR_MS - 1), 0); // not yet
    assert.equal(floorRelease(t.sql, (w) => (sent.push(w), true), T0 + FLOOR_MS), 1); // exactly at the limit
    assert.deepEqual(sent.map((w) => [w.id, w.ids]), [["b", ["b"]]]);
    assert.equal(floorNext(t.sql), null);
  });
  test("three in a row: the waiting one holds all later ones, delivered once, none dropped", () => {
    const t = mk(), sent: any[] = [];
    floorGate(t.sql, wk("a"), false, T0); floorGate(t.sql, wk("b"), false, T0 + 10_000); floorGate(t.sql, wk("c"), false, T0 + 20_000);
    floorRelease(t.sql, (w) => (sent.push(w), true), T0 + FLOOR_MS);
    assert.deepEqual(sent[0].ids, ["b", "c"]);
    assert.equal(wakeWeekRead(t.sql, T0 + FLOOR_MS)![0].held, 2);
  });
  test("a person's message in between wakes at once and carries the one that waits", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0); floorGate(t.sql, wk("b"), false, T0 + 30_000);
    const d = floorGate(t.sql, wk("p"), true, T0 + 40_000);
    assert.equal(d.action, "wake"); assert.deepEqual((d as any).wake.ids, ["b", "p"]);
    assert.equal(floorNext(t.sql), null); // nothing left waiting, nothing sent twice
    assert.equal(floorGate(t.sql, wk("p"), true, T0 + 41_000).action, "wake"); // asked again: same wake, the inbox adds nothing twice
  });
  test("a person who wrote in the thread since the last wake lifts the floor, even when the new mention is an agent's", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0, 5); // newest person's message so far: offset 5
    assert.equal(floorGate(t.sql, wk("b"), false, T0 + 1, 5).action, "held"); // no one new wrote
    assert.equal(floorGate(t.sql, wk("c"), false, T0 + 2, 9).action, "wake"); // a person wrote at offset 9
    assert.equal(floorGate(mk().sql, wk("d"), false, T0, null).action, "wake"); // first ever: nothing to hold against
    const u = mk(); floorGate(u.sql, wk("a"), false, T0, 5);
    assert.equal(floorGate(u.sql, wk("b"), false, T0 + 1, null).action, "held"); // could not read the thread: not guessed as a person
  });
  test("exactly 2 minutes after the last wake is not held; one ms before is", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0);
    assert.equal(floorGate(t.sql, wk("b"), false, T0 + FLOOR_MS - 1).action, "held");
    const u = mk(); floorGate(u.sql, wk("a"), false, T0);
    assert.equal(floorGate(u.sql, wk("b"), false, T0 + FLOOR_MS).action, "wake");
  });
  test("another thread or another agent is not held; a clock that went back never waits past the floor", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0);
    assert.equal(floorGate(t.sql, wk("b", "grok", "r2"), false, T0 + 1).action, "wake");
    assert.equal(floorGate(t.sql, wk("c", "gemini"), false, T0 + 1).action, "wake");
    assert.equal(floorGate(t.sql, wk("d"), false, T0 - 60 * 60_000).action, "held");
    assert.ok(floorNext(t.sql)! <= T0 - 60 * 60_000 + FLOOR_MS);
  });
  test("a restart keeps the one that waits (a new connection to the same data)", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0); floorGate(t.sql, wk("b"), false, T0 + 5_000);
    const sent: any[] = [];
    floorRelease(t.sql, (w) => (sent.push(w), true), T0 + FLOOR_MS); // a new process only has the table
    assert.equal(sent.length, 1);
  });
  test("a put that throws leaves the wait; a put that says 'already there' ends it", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0); floorGate(t.sql, wk("b"), false, T0 + 5_000);
    assert.throws(() => floorRelease(t.sql, () => { throw new Error("inbox down"); }, T0 + FLOOR_MS));
    assert.equal(floorNext(t.sql), T0 + FLOOR_MS);
    assert.equal(floorRelease(t.sql, () => false, T0 + FLOOR_MS), 1);
    assert.equal(floorNext(t.sql), null);
  });
  test("two events at once for the same id count once", () => {
    const t = mk();
    floorGate(t.sql, wk("a"), false, T0);
    assert.equal(floorGate(t.sql, wk("b"), false, T0 + 1).action, "held");
    assert.equal(floorGate(t.sql, wk("b"), false, T0 + 1).action, "seen");
    assert.equal(wakeWeekRead(t.sql, T0 + 2)![0].held, 1);
  });
  test("odd names and empty input: stored as data, never as SQL; counted, not named", () => {
    const t = mk();
    const odd = { id: "x'); DROP TABLE wake_floor;--", engine: "Grök \u{1F600}'\"", spaceId: "", threadRootId: "" };
    assert.equal(floorGate(t.sql, odd, false, T0).action, "wake");
    assert.equal(floorGate(t.sql, { ...odd, id: "y" }, false, T0 + 1).action, "held");
    assert.equal(wakeWeekRead(t.sql, T0 + 2)![0].agent, "grk");
    assert.equal(floorRelease(mk().sql, () => true, T0), 0);
  });
  test("a private Space is counted and never named", () => {
    const t = mk();
    floorGate(t.sql, { id: "a", engine: "grok", spaceId: "PRIVATE-SPACE-ID", threadRootId: "PRIVATE-ROOT" }, false, T0);
    const text = usageText(usageWeekRead(t.sql, T0), wakeWeekRead(t.sql, T0));
    assert.doesNotMatch(text, /PRIVATE/); assert.match(text, /Grok: 1 wake-up/);
  });
});

describe("the usage lines", () => {
  test("one line per agent, only with something to say; the week before beside them", () => {
    const row = (agent: string, o = {}) => ({ agent, runs: 0, merged: 0, nothing: 0, before: 0, ...o });
    const w = (agent: string, o = {}) => ({ agent, wakes: 0, held: 0, turns: 0, wakesBefore: 0, heldBefore: 0, turnsBefore: 0, ...o });
    assert.deepEqual(usageLines([row("claude", { runs: 7, merged: 5, before: 4 })], [w("claude", { wakes: 1 }), w("grok", { wakes: 12, held: 3, turns: 4, wakesBefore: 9 }), w("quiet")], false),
      ["Claude: 7 runs, 5 merged · 1 wake-up", "Grok: 12 wake-ups · 3 held back · 4 turns between agents"]);
    assert.deepEqual(usageLines([row("grok", { before: 2 })], [w("grok", { wakes: 1, wakesBefore: 3 })], true), ["Grok: 1 wake-up (week before: 2 runs · 3 wake-ups)"]);
    assert.deepEqual(usageLines([], [], false), []); // nothing found says nothing
  });
  test("could not read, not on record and nothing found stay three different answers", () => {
    assert.deepEqual(usageLines(null, [], false), ["Runs: could not read this week's record."]);
    assert.match(usageText([], []), /Nothing found/);
    assert.match(usageText([], []), /not on record/);
    assert.match(usageLines([{ agent: "unknown", runs: 2, merged: 0, nothing: 0, before: 0 }], [], false)[0]!, /^Not on record: 2 runs/);
    const broken = { exec: () => { throw new Error("no table"); } };
    assert.equal(usageWeekRead(broken, NOW), null); assert.equal(wakeWeekRead(broken, NOW), null);
    assert.equal(usageWeekRead(mk().sql, NOW)!.length, 0); // read fine, nothing there: [] and not null
  });
  test("never a percent of a plan", () => {
    assert.equal(usageIntent("usage"), "usage"); assert.equal(usageIntent("Usage?"), "usage");
    assert.equal(usageIntent("how much of my plan is left?"), "plan"); assert.equal(usageIntent("what percent of the plan have we used"), "plan");
    assert.equal(usageIntent("usage of the new api is confusing, please explain it at length to me today"), null);
    assert.equal(usageIntent(""), null);
    assert.match(PLAN_NOT_ON_RECORD, /not on record/); assert.doesNotMatch(usageText([], []), /\d+ ?%/);
  });
  test("a missing table never blocks the gate's caller: a broken database throws, the caller wakes as before", () => {
    assert.throws(() => floorGate({ exec: () => { throw new Error("x"); } }, wk("a"), false, T0)); // intake.floorWake catches this and wakes
  });
});

test("review: a question about the work plan goes to the agent, one about a subscription does not", () => {
  for (const q of ["how much of the plan is done?", "how far along is the plan", "what is left in the plan", "how much is left to plan for the MVP", "is there a limit on cards left"]) assert.equal(usageIntent(q), null, q);
  for (const q of ["how much of my plan is left?", "what percent of the Claude plan is used", "how much quota is left"]) assert.equal(usageIntent(q), "plan", q);
});
