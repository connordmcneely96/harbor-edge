// #426 (runway 185, part 1): silence is an alarm too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { check, DAY_MS, errorBurst, expect, HOUR_MS } from "../src/silence.ts";

const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);

test("proof: at exactly the limit it is fine and one millisecond/second later it is late", () => {
  const rule = expect({ name: "heartbeat", intervalMs: HOUR_MS, graceMs: 0 });
  const atLimit = check([rule], [{ name: "heartbeat", time: T0 }], T0 + HOUR_MS);
  assert.equal(atLimit.results[0]!.status, "fine");
  assert.equal(atLimit.alarms.length, 0);
  const late = check([rule], [{ name: "heartbeat", time: T0 }], T0 + HOUR_MS + 1000);
  assert.equal(late.results[0]!.status, "late");
  assert.equal(late.alarms.length, 1);
  assert.equal(late.alarms[0]!.kind, "late");
});

test("proof: the same silence alarms once, reminds after a day, and alerts once when back", () => {
  const rule = expect({ name: "backup", intervalMs: HOUR_MS, graceMs: 0 });
  const ev = [{ name: "backup", time: T0 }];
  const first = check([rule], ev, T0 + HOUR_MS + 1000);
  assert.equal(first.alarms.length, 1);
  const again = check([rule], ev, T0 + HOUR_MS + 2000, first.state);
  assert.equal(again.alarms.length, 0);
  const remind = check([rule], ev, T0 + HOUR_MS + 1000 + DAY_MS, again.state);
  assert.equal(remind.alarms.length, 1);
  assert.equal(remind.alarms[0]!.kind, "reminder");
  const recovered = check(
    [rule],
    [{ name: "backup", time: T0 + HOUR_MS + DAY_MS }],
    T0 + HOUR_MS + DAY_MS + 1000,
    remind.state,
  );
  assert.equal(recovered.results[0]!.status, "fine");
  assert.equal(recovered.alarms.length, 1);
  assert.equal(recovered.alarms[0]!.kind, "recovered");
});

test("proof: a rule never seen says never seen, not silent", () => {
  const rule = expect({ name: "deploy", intervalMs: DAY_MS });
  const res = check([rule], [], T0);
  assert.equal(res.results[0]!.status, "never seen");
  assert.equal(res.alarms.length, 0);
});

test("proof: 1,000 errors in 10 minutes make one alarm with count and most common error", () => {
  const events = [
    ...Array.from({ length: 700 }, (_, i) => ({ name: "error", level: "error", error: "timeout", time: T0 - i * 100 })),
    ...Array.from({ length: 300 }, (_, i) => ({ name: "error", level: "error", error: "502", time: T0 - i * 100 })),
  ];
  const res = errorBurst(events, T0, 50);
  assert.equal(res.count, 1000);
  assert.equal(res.mostCommon, "timeout");
  assert.ok(res.alarm);
  assert.match(res.alarm.message, /1000 errors/);
  assert.match(res.alarm.message, /timeout/);
});

test("future and missing times are counted as bad time and never used", () => {
  const rule = expect({ name: "heartbeat", intervalMs: HOUR_MS });
  const res = check(
    [rule],
    [
      { name: "heartbeat", time: T0 + 10_000 },
      { name: "heartbeat", time: null },
    ],
    T0,
  );
  assert.equal(res.badTimeCount, 2);
  assert.equal(res.results[0]!.status, "never seen");
});

test("break cases: empty input, bad input, and restart state round-trip", () => {
  assert.equal(check([], [], T0).status, "nothing found");
  assert.equal(check(null, [], T0).status, "could not read");
  assert.equal(errorBurst([], T0, 5).status, "nothing found");
  assert.equal(errorBurst(null, T0, 5).status, "could not read");
  const rule = expect({ name: "hb", intervalMs: HOUR_MS });
  const r1 = check([rule], [{ name: "hb", time: T0 }], T0 + HOUR_MS + 1);
  const saved = JSON.parse(JSON.stringify(r1.state));
  const r2 = check([rule], [{ name: "hb", time: T0 }], T0 + HOUR_MS + 2, saved);
  assert.equal(r2.alarms.length, 0);
});

test("review: silent stays silent when its last event leaves the list, and a broken rule is named", () => {
  const rule = { name: "backup", intervalMs: HOUR_MS };
  const a = check([rule], [{ name: "backup", time: 0 }], 5 * HOUR_MS);
  assert.deepEqual([a.results[0]!.status, a.alarms.length], ["silent", 1]);
  const b = check([rule], [], 5 * HOUR_MS + DAY_MS, a.state);
  assert.deepEqual([b.results[0]!.status, b.alarms.map((x) => x.kind)], ["silent", ["reminder"]]);
  assert.equal(check([rule], [], 5 * HOUR_MS).results[0]!.status, "never seen");
  assert.deepEqual(check([{ name: "heartbeat" }, null], [], 1).badRules, ["heartbeat", "a rule with no name"]);
  assert.deepEqual(check("x", [], 1, a.state).state, a.state); // one bad read does not forget an open alarm
});
