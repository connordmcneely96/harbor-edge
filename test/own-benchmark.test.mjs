// #423 (runway 169, part 1): five real tasks to try every new model on.
// Contains three made-up sample tasks for testing only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTasks, compareModels, formatTable, scoreResults, validateTaskList } from "../scripts/own-benchmark.mjs";

const SAMPLE_TASKS = [
  { id: "sample-1", request: "Fix greeting", startFiles: ["a.js"], checkCommand: "node --test", timeLimitMs: 10000 },
  { id: "sample-2", request: "Trim spaces", startFiles: ["b.js"], checkCommand: "node --test", timeLimitMs: 10000 },
  { id: "sample-3", request: "Sort dates", startFiles: ["c.js"], checkCommand: "node --test", timeLimitMs: 10000 },
];

test("proof: a model that gains two tasks and breaks one is not better", async () => {
  const scored = await scoreResults(
    [
      { model: "m1", cost: 1.0, timeMs: 5000, runs: { t1: [true], t2: [false], t3: [false] } },
      { model: "m2", cost: 1.5, timeMs: 6000, runs: { t1: [false], t2: [true], t3: [true] } },
    ],
    ["t1", "t2", "t3"],
    1,
  );
  assert.equal(scored.rows[1].verdict, "not better");
  assert.match(scored.rows[1].change, /gained: t2, t3/);
  assert.match(scored.rows[1].change, /broken: t1/);
});

test("proof: a missing run is not a pass", async () => {
  const scored = await scoreResults(
    [{ model: "m1", cost: 0.5, timeMs: 3000, runs: { t1: [true], t2: [] } }],
    ["t1", "t2"],
    2,
  );
  assert.equal(scored.rows[0].passedCount, 0);
  assert.match(formatTable(scored.rows), /0\/2/);
});

test("proof: four tasks are refused and five valid tasks pass", () => {
  const four = [
    ...SAMPLE_TASKS,
    { id: "sample-4", request: "Count lines", startFiles: ["d.js"], checkCommand: "node --test", timeLimitMs: 10000 },
  ];
  assert.equal(validateTaskList(four).ok, false);
  assert.match(validateTaskList(four).errors.join(" "), /at least 5/);
  const five = [
    ...four,
    { id: "sample-5", request: "Format json", startFiles: ["e.js"], checkCommand: "node --test", timeLimitMs: 10000 },
  ];
  assert.equal(validateTaskList(five).ok, true);
});

test("proof: a task with no deciding command or duplicate id is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-423-"));
  try {
    writeFileSync(join(dir, "t1.json"), JSON.stringify({ id: "dup", request: "r", timeLimitMs: 1000 }));
    writeFileSync(
      join(dir, "t2.json"),
      JSON.stringify({ id: "dup", request: "r", checkCommand: "npm test", timeLimitMs: 1000 }),
    );
    const checked = checkTasks(dir);
    assert.equal(checked.ok, false);
    assert.match(checked.errors.join(" "), /missing deciding command/);
    assert.match(checked.errors.join(" "), /duplicate task id/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("better is said only when more tasks pass and none break", () => {
  const rows = compareModels([
    { model: "a", passedIds: ["t1"], passedCount: 1, total: 2, notRun: false, cost: 1, timeMs: 1000 },
    { model: "b", passedIds: ["t1", "t2"], passedCount: 2, total: 2, notRun: false, cost: 1, timeMs: 1000 },
  ]);
  assert.equal(rows[1].verdict, "better");
});

test("break cases: empty folder and odd model names", async () => {
  assert.equal(checkTasks("").status, "could not read");
  const scored = await scoreResults([], ["t1"], 1);
  assert.equal(scored.status, "nothing found");
  const odd = await scoreResults([{ model: "m|1\n@all", runs: { t1: [true] } }], ["t1"], 1);
  const table = formatTable(odd.rows);
  assert.doesNotMatch(table, /\n\| m\|1/);
  assert.doesNotMatch(table, /@/);
});

test("review: a task that was not run is not called broken", async () => {
  const s = await scoreResults([{ model: "a", runs: { t1: [true], t2: [true] } }, { model: "b", runs: { t1: [true] } }], ["t1", "t2"]);
  assert.deepEqual([s.rows[1].verdict, s.rows[1].change], ["can't tell", "not run: t2"]);
  assert.match(formatTable(s.rows), /1\/2 \(1 not run\)/);
  const c = await scoreResults([{ model: "a", runs: { t1: [true], t2: [true] } }, { model: "b", runs: { t1: [true], t2: [false] } }], ["t1", "t2"]);
  assert.equal(c.rows[1].change, "broken: t2");
});
