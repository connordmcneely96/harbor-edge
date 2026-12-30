// Runway 177 · every run says which model did it (src/run-model.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { builderModel, decodeRunModel, describeRunModel, encodeRunModel, plainModel } from "../src/run-model.ts";
import { ensureTrace, readTrace, recordTrace, renderTimeline, type TraceSql } from "../src/trace.ts";

function mk(d = new DatabaseSync(":memory:")): TraceSql {
  return { exec: (q, ...b) => { const rows = d.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows }; } };
}

test("a fallback shows both names", () => {
  const t = describeRunModel(encodeRunModel({ asked: "gemini-3.8-flash", answered: "@cf/qwen/qwen3-30b-a3b-fp8", fallback: true }));
  assert.match(t, /asked gemini-3\.8-flash/);
  assert.match(t, /answered @cf\/qwen\/qwen3-30b-a3b-fp8 \(fallback\)/);
});

test("a provider that names no model says not recorded, never the default", () => {
  assert.equal(describeRunModel(encodeRunModel({ asked: "m1" })), "model asked m1, answered not recorded");
  assert.equal(describeRunModel(encodeRunModel({})), "model asked not recorded, answered not recorded");
  assert.equal(describeRunModel(undefined), "model asked not recorded, answered not recorded");
  assert.equal(describeRunModel(""), "model asked not recorded, answered not recorded");
});

test("a name with odd characters comes out as plain words", () => {
  assert.equal(plainModel("gpt `4`\n[x](http://e) **bold** | <b>"), "gpt 4 x http://e bold b");
  assert.equal(plainModel("a".repeat(500)).length, 80);
  assert.equal(plainModel("‮evil\u0000"), "evil");
  assert.equal(plainModel(42), "");
  assert.equal(plainModel("   "), "");
  assert.equal(decodeRunModel("{not json").asked ?? null, null);
  assert.equal(decodeRunModel("null").asked ?? null, null);
  assert.equal(decodeRunModel('"str"').asked ?? null, null);
});

test("builder: the model in its own record, or not recorded", () => {
  assert.equal(describeRunModel(builderModel("claude-sonnet-5-5")), "model asked not recorded, answered claude-sonnet-5-5");
  assert.equal(describeRunModel(builderModel(undefined)), "model asked not recorded, answered not recorded");
});

test("an old trace row (table without the column) still renders and reads", () => {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE trace_events (tid TEXT NOT NULL, stage TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (tid, stage, ref))");
  d.exec("INSERT INTO trace_events VALUES ('H-AAAAAA','model','spec.write/spec',1000)");
  const sql = mk(d);
  assert.equal(readTrace(sql, "H-AAAAAA").length, 1); // before ensureTrace adds the column
  ensureTrace(sql);
  ensureTrace(sql); // twice is fine (restart)
  const text = renderTimeline(readTrace(sql, "H-AAAAAA"));
  assert.match(text, /model · 1970-01-01 00:00Z · spec\.write\/spec · model asked not recorded, answered not recorded/);
});

test("the trace shows the model on that step's line; other stages are unchanged; two at once both kept", () => {
  const sql = mk(); ensureTrace(sql);
  recordTrace(sql, "H-AAAAAA", "model", "a", 1, encodeRunModel({ asked: "m1" }));
  recordTrace(sql, "H-AAAAAA", "model", "b", 1, encodeRunModel({ asked: "m2", answered: "m3", fallback: true }));
  recordTrace(sql, "H-AAAAAA", "issue", "r#1", 2);
  const lines = renderTimeline(readTrace(sql, "H-AAAAAA")).split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[1]!, /asked m1, answered not recorded$/);
  assert.match(lines[2]!, /asked m2, answered m3 \(fallback\)$/);
  assert.doesNotMatch(lines[3]!, /model/);
});

test("only names are stored: no prompt or answer text", () => {
  const raw = encodeRunModel({ asked: "m1", answered: "m2", fallback: false, prompt: "SECRET PROMPT", text: "SECRET ANSWER" } as never);
  assert.deepEqual(JSON.parse(raw), { a: "m1", r: "m2" });
});

test("reading and scoring say their model too, not only the spec writer", async () => {
  const { readFileSync } = await import("node:fs"), src = readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8");
  assert.equal((src.match(/traceEvent\([^\n]*"model"[^\n]*encodeRunModel/g) ?? []).length, 5, "score, read (two providers and the video fallback), spec");
});
