// T09 · the router and its scoreboard (src/router.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addResult, routeTask, scoreboard, type ScoreRow } from "../src/router.ts";
import { ROUTING_TABLE, TAG_TO_ROLE } from "../src/sprint-autopilot.ts";
import { TASK_KINDS, taskFromIdea } from "../src/task-shape.ts";

const task = (n: number, kind: string | null, lane: string | null = "engine") => {
  const r = taskFromIdea({ title: `Task ${n}`, originRef: `H-${n}`, createdAt: "2026-12-24T06:00:00Z", kind, lane });
  assert.ok(r.ok);
  return r.task;
};

describe("routeTask", () => {
  test("every kind goes where the one routing table says", () => {
    for (const kind of TASK_KINDS) {
      const r = routeTask(task(1, kind));
      assert.equal(r.to === "engine" && r.engine, ROUTING_TABLE[TAG_TO_ROLE[kind]], kind);
    }
  });
  test("no kind, or an unknown one, goes to a person", () => {
    assert.equal(routeTask(task(1, null)).to, "person");
    assert.equal(routeTask({ kind: "deploy" as never, lane: null }).to, "person");
    assert.equal(routeTask({ kind: "toString" as never, lane: null }).to, "person");
  });
  test("an engine never checks its own build", () => {
    assert.equal(routeTask(task(1, "check"), "claude").to, "person");
    assert.equal(routeTask(task(1, "check"), "grok").to, "engine");
    assert.equal(routeTask(task(1, "code"), "claude").to, "engine");
  });
  test("a lane the engine doesn't hold goes to a person", () => {
    assert.equal(routeTask(task(1, "spec", "ui")).to, "person"); // Grok holds the engine lane only
    assert.equal(routeTask(task(1, "code", "ui")).to, "engine");
    assert.equal(routeTask(task(1, "spec", null)).to, "engine");
  });
});

describe("scoreboard", () => {
  const row = (taskId: string, x: Partial<ScoreRow> = {}): ScoreRow => ({ taskId, engine: "claude", kind: "code", result: "merged", at: "2026-12-24T06:00:00Z", ...x });
  test("proof: ten tasks route with no hand relay and the scoreboard holds ten rows", () => {
    let rows: ScoreRow[] = [];
    for (let n = 0; n < 10; n++) {
      const t = task(n, TASK_KINDS[n % TASK_KINDS.length]!);
      const r = routeTask(t);
      assert.ok(r.to === "engine");
      rows = addResult(rows, row(t.id, { engine: r.engine, kind: t.kind! }));
    }
    assert.equal(rows.length, 10);
    assert.equal(scoreboard(rows).reduce((n, s) => n + s.total, 0), 10);
  });
  test("counts per engine and kind", () => {
    const rows = [row("a"), row("b", { result: "reworked" }), row("c", { result: "dropped" }), row("d", { engine: "grok", kind: "spec" })].reduce(addResult, [] as ScoreRow[]);
    assert.deepEqual(scoreboard(rows), [
      { engine: "claude", kind: "code", merged: 1, reworked: 1, dropped: 1, total: 3 },
      { engine: "grok", kind: "spec", merged: 1, reworked: 0, dropped: 0, total: 1 },
    ]);
  });
  test("a second result for a task replaces the first, and the input is not changed", () => {
    const first = addResult([], row("a"));
    assert.deepEqual(addResult(first, row("a", { result: "reworked" })).map((r) => r.result), ["reworked"]);
    assert.equal(first[0]!.result, "merged");
  });
  test("a bad row is refused", () => {
    for (const bad of [{ kind: "deploy" }, { result: "great" }, { engine: "gpt" }, { taskId: " " }]) assert.throws(() => addResult([], row("a", bad as never)));
  });
});
