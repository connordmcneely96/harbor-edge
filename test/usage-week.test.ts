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
