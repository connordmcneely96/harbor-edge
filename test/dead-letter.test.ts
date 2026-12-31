import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { plan, park } from "../src/dead-letter.ts";

describe("dead-letter", () => {
  test("key that failed and timed out get different answers", () => {
    const f = plan(1, "not found", 1, 0, 10000);
    const t = plan(1, "timeout", 1, 0, 10000);
    assert.notEqual(f.stop, t.stop);
  });
  test("wait never negative when clock moves back", () => {
    const p = plan(1, "err", -100, 0, 10000);
    assert.ok(p.wait >= 0);
  });
  test("backoff doubles and is capped; stops after 5 tries", () => {
    assert.equal(plan(2, "timeout", 0, 0, 10000).wait, 4000);
    assert.equal(plan(9, "timeout", 0, 0, 10000).wait, 10000);
    assert.equal(plan(6, "timeout", 0, 0, 10000).stop, true);
  });
  test("edges: empty", () => {
    assert.ok(park({}, "err").reason);
  });
  test("park redacts keys", () => {
    assert.ok(!park({}, "bad apikey123 here").reason.includes("apikey123"));
  });
});
