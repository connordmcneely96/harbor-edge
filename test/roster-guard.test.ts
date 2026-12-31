// Roster guard (runway 135, part 1)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { makeRoster, mayTake, take, unplanned, normId, type Roster, type Held } from "../src/roster-guard.ts";

const entries = [
  { id: "Ann", role: "builder", engine: "claude", maxOpen: 1 },
  { id: "bo", role: "checker", engine: "grok", maxOpen: 2 },
  { id: "cy", role: "builder", engine: "gemini", maxOpen: 2 },
];
const mk = (e: unknown = entries): Roster => { const r = makeRoster(e); assert.ok(r.ok); return r.roster; };

describe("makeRoster", () => {
  test("accepts a good list", () => assert.equal(makeRoster(entries).ok, true));
  test("refuses duplicates, including other spellings", () => {
    const r = makeRoster([...entries, { id: " ​ANN ", role: "scout", engine: "x", maxOpen: 1 }]);
    assert.deepEqual(r, { ok: false, reason: "ann is on the roster twice" });
  });
  test("refuses unknown role and no checker", () => {
    assert.equal(makeRoster([{ id: "a", role: "boss", engine: "x", maxOpen: 1 }, ...entries]).ok, false);
    assert.deepEqual(makeRoster([entries[0]]), { ok: false, reason: "the roster has no checker" });
  });
  test("refuses empty, non-list, blank id, bad limit", () => {
    for (const bad of [[], null, "x", [null], [{ ...entries[1], id: "​ " }], [{ ...entries[1], maxOpen: 0 }], [{ ...entries[1], maxOpen: 1.5 }], [{ ...entries[1], maxOpen: NaN }]])
      assert.equal(makeRoster(bad).ok, false);
  });
});

describe("mayTake", () => {
  const r = mk();
  test("not on the roster is refused", () => {
    assert.deepEqual(mayTake(r, "zed", { id: "t1", role: "builder" }, []), { ok: false, reason: "not on the roster" });
    assert.equal(mayTake(r, 42, { id: "t1", role: "builder" }, []).ok, false);
  });
  test("wrong role", () => assert.deepEqual(mayTake(r, "ann", { id: "t1", role: "checker", builtBy: "cy" }, []), { ok: false, reason: "wrong role" }));
  test("a checker cannot check its own build (any spelling)", () => {
    const rr = mk([...entries, { id: "dee", role: "checker", engine: "x", maxOpen: 1 }]);
    assert.deepEqual(mayTake(rr, "DEE​", { id: "t9", role: "checker", builtBy: " Dee " }, []), { ok: false, reason: "it would check its own work" });
    assert.equal(mayTake(rr, "dee", { id: "t9", role: "checker", builtBy: "ann" }, []).ok, true);
  });
  test("builder not on record is not 'nobody'", () => {
    assert.deepEqual(mayTake(r, "bo", { id: "t", role: "checker" }, []), { ok: false, reason: "cannot tell who built it" });
    assert.equal(mayTake(r, "bo", { id: "t", role: "checker", builtBy: null }, []).ok, true);
  });
  test("full, at the edge of the limit", () => {
    const one: Held[] = [{ taskId: "a", agentId: "ann" }];
    assert.deepEqual(mayTake(r, "ann", { id: "b", role: "builder" }, one), { ok: false, reason: "full" });
    assert.equal(mayTake(r, "cy", { id: "b", role: "builder" }, one).ok, true);
    assert.equal(mayTake(r, "ann", { id: "b", role: "builder" }, []).ok, true);
  });
  test("a task held by someone else is refused; by me is fine", () => {
    assert.deepEqual(mayTake(r, "cy", { id: "a", role: "builder" }, [{ taskId: "A", agentId: "ann" }]), { ok: false, reason: "task already held" });
    assert.equal(mayTake(r, "ann", { id: "a", role: "builder" }, [{ taskId: "a", agentId: "ann" }]).ok, true);
  });
  test("unreadable held list is not treated as empty", () => {
    assert.equal(mayTake(r, "ann", { id: "a", role: "builder" }, [{ taskId: "", agentId: "x" }]).ok, false);
    assert.equal(mayTake(r, "ann", { id: "a", role: "builder" }, undefined as never).ok, false);
  });
});

describe("take", () => {
  const r = mk();
  test("the last free place goes once when two ask at once", () => {
    const a = take(r, "ann", { id: "t1", role: "builder" }, []);
    const b = take(r, "ANN ", { id: "t2", role: "builder" }, a.open);
    assert.equal(a.take.ok, true);
    assert.deepEqual(b.take, { ok: false, reason: "full" });
    assert.equal(b.open.length, 1);
  });
  test("asking twice for the same task (restart) does not double-count", () => {
    const a = take(r, "ann", { id: "t1", role: "builder" }, []);
    const b = take(r, "ann", { id: "t1", role: "builder" }, a.open);
    assert.equal(b.take.ok, true);
    assert.equal(b.open.length, 1);
  });
});

describe("unplanned", () => {
  const r = mk();
  test("names strangers with where first seen; two spellings are one agent", () => {
    const out = unplanned(r, [
      { agentId: "ann", where: "x", at: 1 },
      { agentId: "Ghost", where: "late", at: 20 },
      { agentId: " ghost​", where: "early", at: 5 },
    ]);
    assert.deepEqual(out, { found: [{ agentId: "ghost", firstWhere: "early", firstAt: 5 }], unreadable: 0 });
  });
  test("empty input finds nothing; unreadable is counted, unknown time is not 0", () => {
    assert.deepEqual(unplanned(r, []), { found: [], unreadable: 0 });
    const o = unplanned(r, [{ agentId: "", where: "w", at: 1 }, { agentId: "q", where: "w", at: NaN }]);
    assert.equal(o.unreadable, 1);
    assert.equal(o.found[0].firstAt, null);
  });
});

test("normId", () => {
  assert.equal(normId("  ​Ann﻿ "), "ann");
  assert.equal(normId("​ "), null);
  assert.equal(normId(undefined), null);
});
