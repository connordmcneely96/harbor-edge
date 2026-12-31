import test from "node:test";
import assert from "node:assert/strict";
import { kindOf, notice, park, plan, replay, waitLeft, type Parked } from "../src/dead-letter.ts";

const caps = { maxTries: 5 }, P = (o: object = {}, n = 1000): Parked => { const p = park({ key: "k1", meant: "comment", to: "o/r#1", tries: 5, error: "x", ...o }, "tried 5 times", n); assert.ok(!("error" in p && !("key" in p))); return p as Parked; };
test("a refused key, a time-out and a busy answer get three different plans", () => {
  assert.equal(plan(1, { status: 401 }, 0, 0.5, caps).do, "park");
  assert.equal(plan(1, new Error("GitHub POST /x → 422 bad"), 0, 0.5, caps).do, "park");
  assert.equal(plan(1, new Error("timed out"), 0, 0.5, caps).do, "look first");
  assert.equal(plan(1, { status: 503 }, 0, 0.5, caps).do, "look first");
  assert.equal(plan(1, { status: 429 }, 0, 0.5, caps).do, "retry");
  assert.equal(kindOf({ status: 403, message: "secondary rate limit" }), "busy");
  assert.equal(kindOf({ status: 403, message: "not allowed" }), "refused for good");
});
test("waits grow to a cap, and the far side's own time wins", () => {
  const w = [1, 2, 3, 4].map((n) => plan(n, { status: 429 }, 0, 1, { maxTries: 9 })).map((p) => (p.do === "retry" ? p.waitMs : -1));
  assert.deepEqual(w, [30_000, 60_000, 120_000, 240_000]);
  const far = plan(60, { status: 429 }, 0, 1, { maxTries: 99, longestMs: 60_000 }); assert.ok(far.do === "retry" && far.waitMs === 60_000);
  const own = plan(1, { status: 429, retryAfterMs: 5000 }, 10, 0, caps); assert.ok(own.do === "retry" && own.at === 5010);
  assert.equal(plan(5, { status: 429 }, 0, 0.5, caps).do, "park");
  assert.equal(plan(1, { status: 429, retryAfterMs: 9e9 }, 0, 0.5, caps).do, "park");
  const bad = plan(1, { status: 429, retryAfterMs: -5 }, 0, NaN, caps); assert.ok(bad.do === "retry" && bad.waitMs > 0);
  for (const a of [0, NaN, "2", null]) assert.equal(plan(a, { status: 429 }, 0, 0.5, caps).do, "park");
});
test("a clock moved back never gives a negative or longer wait", () => {
  const p = { at: 1000, waitMs: 500 };
  assert.deepEqual([waitLeft(p, 2000), waitLeft(p, 700), waitLeft(p, -99999), waitLeft(p, NaN)], [0, 300, 500, 500]);
});
test("replaying twice sends once, with the same key, and looks first", () => {
  const a = replay(P()), b = replay(a.item);
  assert.deepEqual(a.send, { key: "k1", lookFirst: true });
  assert.equal(b.send, null);
  assert.ok("error" in park({ key: "", meant: "x", to: "y", tries: 1 }, "r", 1));
});
test("keys are taken out, 200 items give one message, and a failed notice makes no notice", () => {
  const p = P({ error: "Bearer ghp_" + "a1B2".repeat(9), meant: "" });
  assert.ok(!p.error.includes("a1B2a1B2")); assert.equal(p.meant, "not on record");
  const m = notice(Array.from({ length: 200 }, (_, i) => P({ key: `k${i}` })))!;
  assert.match(m, /^200 sends/); assert.ok(m.split("\n").length < 6);
  assert.equal(notice([P({ isNotice: true })]), null);
  assert.equal(notice([]), null);
  assert.match(notice("x")!, /could not be read/);
  assert.ok(!notice([P({ private: true, meant: "SECRET" })])!.includes("SECRET"));
});
