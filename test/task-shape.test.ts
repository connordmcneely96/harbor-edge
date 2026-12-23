// T03 (runway 55) · one task shape for the three intakes (src/task-shape.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  TASK_ORIGINS, buildTask, isTaskOrigin, isTaskRecord,
  taskFromIdea, taskFromSource, taskFromSprint, type TaskRecord,
} from "../src/task-shape.ts";

const AT = "2026-12-22T17:00:00-06:00";

const FIELDS = ["id", "title", "origin", "originRef", "lane", "kind", "targetRepo", "createdAt"];

function record(r: ReturnType<typeof buildTask>): TaskRecord {
  assert.equal(r.ok, true, r.ok ? "" : r.reasons.join("; "));
  return (r as { ok: true; task: TaskRecord }).task;
}

describe("task shape", () => {
  test("proof: one of each origin builds a valid record that shows its origin", () => {
    const idea = record(taskFromIdea({
      title: "Add a quiet-seat line to the Bridge", originRef: "H-7K2Q9F",
      lane: "ui", kind: "code", targetRepo: "connordmcneely96/harbor-edge", createdAt: AT,
    }));
    const source = record(taskFromSource({
      title: "Adopt the Scrapling scraper", originRef: "https://example.com/scrapling",
      lane: "engine", kind: "research", createdAt: AT,
    }));
    const sprint = record(taskFromSprint({
      title: "code: Plan sprint stories", originRef: "2026-W52-S6:story-3",
      lane: "engine", kind: "code", createdAt: AT,
    }));
    for (const [task, origin] of [[idea, "idea"], [source, "source"], [sprint, "sprint"]] as const) {
      assert.equal(task.origin, origin);
      assert.ok(isTaskRecord(task), origin);
      for (const f of FIELDS) assert.ok(f in task, `${origin} record lacks ${f}`);
    }
    assert.deepEqual([idea.origin, source.origin, sprint.origin], [...TASK_ORIGINS]);
    // Same shape for all three.
    assert.deepEqual(Object.keys(idea).sort(), Object.keys(source).sort());
    assert.deepEqual(Object.keys(idea).sort(), Object.keys(sprint).sort());
  });

  test("keeps every field as given", () => {
    const t = record(buildTask({
      origin: "sprint", id: "task-9", title: "  Spec the router  ", originRef: " 2026-W52-S6 ",
      lane: "engine", kind: "spec", targetRepo: "connordmcneely96/harbor-edge", createdAt: AT,
    }));
    assert.deepEqual(t, {
      id: "task-9", title: "Spec the router", origin: "sprint", originRef: "2026-W52-S6",
      lane: "engine", kind: "spec", targetRepo: "connordmcneely96/harbor-edge", createdAt: AT,
    });
  });

  test("an id not given comes from the origin and its reference", () => {
    assert.equal(record(taskFromIdea({ title: "x", originRef: "H-1", createdAt: AT })).id, "idea:H-1");
    assert.equal(record(taskFromSource({ title: "x", originRef: "H-1", createdAt: AT })).id, "source:H-1");
  });

  test("an unknown origin is refused, not guessed", () => {
    for (const origin of ["Idea", "ideas", "card", "plan", "", null, undefined, 3, "idea "]) {
      const r = buildTask({ origin, title: "x", originRef: "H-1", createdAt: AT });
      assert.equal(r.ok, false, String(origin));
      assert.match((r as { ok: false; reasons: string[] }).reasons[0]!, /unknown origin/);
      assert.equal(isTaskOrigin(origin), false);
    }
    assert.ok(isTaskOrigin("idea") && isTaskOrigin("source") && isTaskOrigin("sprint"));
  });

  test("missing title, origin reference or created at is refused", () => {
    const bad = (extra: Record<string, unknown>) => buildTask({ origin: "idea", title: "x", originRef: "H-1", createdAt: AT, ...extra });
    for (const title of ["", "   ", undefined, 5]) assert.equal(bad({ title }).ok, false);
    for (const originRef of ["", "  ", undefined]) assert.equal(bad({ originRef }).ok, false);
    for (const createdAt of [undefined, "", "yesterday", "2026-12-22", "2026-12-22T17:00:00", "2026-02-30T00:00:00Z", "2026-12-22T25:00:00Z"]) {
      assert.equal(bad({ createdAt }).ok, false, String(createdAt));
    }
    assert.equal(bad({ createdAt: "2026-12-22T23:00:00Z" }).ok, true);
  });

  test("lane, kind and target repo stay null when not given, and unknown values are refused", () => {
    const t = record(taskFromIdea({ title: "x", originRef: "H-1", createdAt: AT }));
    assert.equal(t.lane, null);
    assert.equal(t.kind, null);
    assert.equal(t.targetRepo, null);
    const bad = (extra: Record<string, unknown>) => buildTask({ origin: "idea", title: "x", originRef: "H-1", createdAt: AT, ...extra });
    assert.equal(bad({ lane: "ops" }).ok, false);
    assert.equal(bad({ kind: "deploy" }).ok, false);
    assert.equal(bad({ targetRepo: "harbor-edge" }).ok, false);
    assert.equal(bad({ targetRepo: "a/b/c" }).ok, false);
    assert.equal(bad({ id: "  " }).ok, false);
    const r = bad({ lane: "ops", kind: "deploy" }) as { ok: false; reasons: string[] };
    assert.equal(r.reasons.length, 2);
  });

  test("isTaskRecord rejects things that are not records", () => {
    assert.equal(isTaskRecord(null), false);
    assert.equal(isTaskRecord("idea"), false);
    assert.equal(isTaskRecord({ origin: "card", title: "x", originRef: "H-1", createdAt: AT, id: "a" }), false);
    assert.equal(isTaskRecord({ origin: "idea", title: "x", originRef: "H-1", createdAt: AT }), false);
  });
});
