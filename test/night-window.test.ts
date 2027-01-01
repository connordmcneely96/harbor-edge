// Runway 284 (part 1): tests for windowState, mayStart, park, and morning.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_MORNING_LINES,
  STALL_PARK_MS,
  mayStart,
  morning,
  nightKey,
  park,
  shouldRunNight,
  windowState,
  type NightSettings,
} from "../src/night-window.ts";

const SETTINGS: NightSettings = {
  enabled: true,
  startMinutes: 23 * 60,
  stopMinutes: 5 * 60,
  tz: "UTC",
  closingMinutes: 15,
};

test("23:00 to 05:00 is open at 01:00 and closed at 05:00 exactly", () => {
  const openAt = Date.UTC(2026, 11, 31, 1, 0, 0);
  const closedAt = Date.UTC(2026, 11, 31, 5, 0, 0);
  const closingAt = Date.UTC(2026, 11, 31, 4, 50, 0);
  assert.equal(windowState(SETTINGS, openAt), "open");
  assert.equal(windowState(SETTINGS, closingAt), "closing");
  assert.equal(windowState(SETTINGS, closedAt), "closed");
});

test("stop switch beats everything, including in the middle of a run", () => {
  const at = Date.UTC(2026, 11, 31, 1, 0, 0);
  assert.equal(windowState({ ...SETTINGS, stopSwitch: true }, at), "off");
  const p = park({ id: "r1", lastNewProgressAt: at, stopSwitch: true, tried: ["a"] }, at + 1000);
  assert.equal(p.parked, true);
  assert.equal(p.status, "stopped");
});

test("a ticket with no check command or forbidden category does not start", () => {
  const noCheck = mayStart(
    { id: "t1", outcome: "add helper", limits: "new file only", budget: { minutes: 10, tries: 2, lines: 200 } },
    "open",
  );
  assert.equal(noCheck.allowed, false);
  if (noCheck.allowed) return;
  assert.equal(noCheck.status, "needs a person");
  assert.match(noCheck.question, /check command/i);

  const gh = mayStart(
    {
      id: "t2",
      outcome: "edit ci",
      limits: "none",
      checkCommand: "npm test",
      budget: { minutes: 10, tries: 2, lines: 10 },
      paths: [".github/workflows/ci.yml"],
    },
    "open",
  );
  assert.equal(gh.allowed, false);
  if (gh.allowed) return;
  assert.match(gh.question, /\.github/);
});

test("the night the clocks go back runs once", () => {
  const dstSettings: NightSettings = {
    enabled: true,
    startMinutes: 23 * 60,
    stopMinutes: 5 * 60,
    tz: "America/Chicago",
  };
  // 2026-11-01 fall-back: 01:30 CDT (06:30Z) and 01:30 CST (07:30Z) both fall in the same night.
  const firstOneThirty = Date.UTC(2026, 10, 1, 6, 30, 0);
  const secondOneThirty = Date.UTC(2026, 10, 1, 7, 30, 0);
  const key1 = nightKey(dstSettings, firstOneThirty);
  const key2 = nightKey(dstSettings, secondOneThirty);
  assert.equal(key1, key2);
  assert.equal(key1, "2026-10-31");
  const ran = new Set<string>();
  assert.equal(shouldRunNight(dstSettings, firstOneThirty, ran), true);
  ran.add(key1!);
  assert.equal(shouldRunNight(dstSettings, secondOneThirty, ran), false);
});

test("park after 20 minutes is 'parked', not 'failed', and morning puts parked first", () => {
  const res = park(
    { id: "r2", lastNewProgressAt: 1000, tried: ["retry 1"], nextToTry: "check parser" },
    1000 + STALL_PARK_MS,
  );
  assert.equal(res.parked, true);
  assert.equal(res.status, "parked");
  assert.notEqual(res.status as string, "failed");

  const lines = morning([
    { id: "small", status: "done", changedLines: 5 },
    { id: "big", status: "done", changedLines: 200 },
    { id: "p1", status: "parked", changedLines: null },
  ]);
  assert.match(lines[0], /^\[parked\] p1: not logged/);
  assert.match(lines[1], /^\[done\] big: 200 lines/);
  assert.match(lines[2], /^\[done\] small: 5 lines/);

  const many = Array.from({ length: 20 }, (_, i) => ({ id: `t-${i}`, status: "done" as const, changedLines: i }));
  assert.equal(morning(many).length, MAX_MORNING_LINES);
});
