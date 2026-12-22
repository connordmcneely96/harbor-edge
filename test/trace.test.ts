// T11 · one trace ID, end to end (src/trace.ts) on real SQLite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cleanRef, ensureTrace, readTrace, recordDeploy, recordTrace, renderTimeline, type TraceSql } from "../src/trace.ts";
import { trackerId } from "../src/sprints.ts";

function db(): TraceSql {
  const d = new DatabaseSync(":memory:");
  const sql: TraceSql = { exec: (q, ...b) => { const rows = d.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows }; } };
  ensureTrace(sql);
  return sql;
}

test("one build is rebuilt from its ID alone, in time order", () => {
  const sql = db();
  const tid = trackerId("url:https://x.ai/a|harbor-edge");
  recordTrace(sql, tid, "pr", "harbor-edge#12", 3000);
  recordTrace(sql, tid, "card", "x/feature", 1000);
  recordTrace(sql, tid, "issue", "harbor-edge#9", 2000);
  recordTrace(sql, tid, "merged", "harbor-edge#12", 4000);
  recordTrace(sql, "H-OTHER1", "card", "x", 1500);
  assert.deepEqual(readTrace(sql, tid).map((e) => e.stage), ["card", "issue", "pr", "merged"]);
  const text = renderTimeline(readTrace(sql, tid));
  assert.match(text, /issue · 1970-01-01 00:00Z · harbor-edge#9/);
});

test("repeats keep the first time; refs are identifiers, not prose", () => {
  const sql = db();
  recordTrace(sql, "H-AAAAAA", "issue", "r#1", 100);
  recordTrace(sql, "H-AAAAAA", "issue", "r#1", 200);
  assert.equal(readTrace(sql, "H-AAAAAA").length, 1);
  assert.equal(readTrace(sql, "H-AAAAAA")[0]!.at, 100);
  assert.equal(cleanRef("hello world\nsecret"), "helloworldsecret");
  assert.equal(cleanRef("x".repeat(500)).length, 120);
});

test("a deploy marks merged builds of that repo once", () => {
  const sql = db();
  recordTrace(sql, "H-AAAAAA", "merged", "harbor-edge#1", 100);
  recordTrace(sql, "H-BBBBBB", "merged", "other#2", 100);
  assert.deepEqual(recordDeploy(sql, "harbor-edge", "https://run/1", 200, 250), ["H-AAAAAA"]);
  assert.deepEqual(recordDeploy(sql, "harbor-edge", "https://run/2", 300, 350), []);
  assert.equal(readTrace(sql, "H-AAAAAA").at(-1)!.stage, "deploy");
});

test("a build merged while the deploy was running is not marked live until the next one", () => {
  const sql = db();
  recordTrace(sql, "H-AAAAAA", "merged", "o/r#1", 500);
  assert.deepEqual(recordDeploy(sql, "o/r", "https://run/1", 400, 600), []);
  assert.deepEqual(recordDeploy(sql, "o/r", "https://run/2", 700, 800), ["H-AAAAAA"]);
});

test("empty and failing ledgers do not throw", () => {
  assert.match(renderTimeline([]), /nothing recorded/);
  const broken: TraceSql = { exec: () => { throw new Error("down"); } };
  assert.doesNotThrow(() => recordTrace(broken, "H-AAAAAA", "card"));
  assert.deepEqual(recordDeploy(broken, "o/r", "u", 1), []);
});
