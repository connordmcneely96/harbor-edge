// #426 (runway 185, part 1): silence is an alarm too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BURST_LIMIT, check, DAY_MS, errorBurst, expect, HOUR_MS, silenceLine, silenceWatch, type WatchAlert, type WatchIO } from "../src/silence.ts";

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

// ── Part 2 (#501): the watch ────────────────────────────────────────────────────────────────────────────────────────
interface World { store: Map<string, unknown>; alerts: WatchAlert[]; paused: boolean; hook: number | null | "throw"; errs: number[] | "throw"; deployed: number | null; alertThrows: boolean }
function world(over: Partial<World> = {}): World { return { store: new Map(), alerts: [], paused: false, hook: null, errs: [], deployed: null, alertThrows: false, ...over }; }
function io(w: World, id = "t"): WatchIO {
  return {
    id,
    get: async (k) => { await Promise.resolve(); return w.store.get(k); },
    put: async (k, v) => { await Promise.resolve(); if (v === undefined) w.store.delete(k); else w.store.set(k, v); },
    paused: async () => w.paused,
    lastHook: () => { if (w.hook === "throw") throw new Error("no"); return w.hook; },
    errorRows: () => { if (w.errs === "throw") throw new Error("no"); return w.errs.map((at) => ({ at, status: 500 })); },
    deployedAt: () => w.deployed,
    alert: async (a) => { if (w.alertThrows) throw new Error("push down"); w.alerts.push(a); },
  };
}
const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);
/** Everything on time at `at`. */
function fresh(w: World, at: number) {
  w.store.set("lastRun", { at: new Date(at).toISOString(), ms: 1, log: ["ok"] });
  w.store.set("standup:last", { day: "d", at, sent: true });
  w.store.set("quality:week", "2026-W52");
  w.store.set("silence:numbers", { week: "2026-W52", at });
  w.hook = at;
}
/** A watch that began long ago, so the first-day quiet is over. */
function old(w: World) { w.store.set("silence:since", NOW - 30 * DAY_MS); }

test("proof: a paused week rings nothing, and the clock starts again at resume", async () => {
  const w = world(); old(w); fresh(w, NOW - 8 * DAY_MS); w.hook = NOW - HOUR_MS;
  w.paused = true;
  for (let d = 0; d < 7; d++) await silenceWatch(io(w), NOW - (7 - d) * DAY_MS);
  assert.equal(w.alerts.length, 0);
  const lastSeven = NOW - DAY_MS;
  await silenceWatch(io(w), lastSeven + 1000); // paused still
  w.paused = false;
  await silenceWatch(io(w), NOW); // the first watch after resume: stopped jobs count from the pause, not from a week ago
  assert.equal(w.alerts.length, 0);
  assert.match(silenceLine(w.store.get("silence:last")), /all on time/);
});

test("proof: a missed standup rings once, again a day later, and once when it is back", async () => {
  const w = world(); old(w); fresh(w, NOW - 32 * HOUR_MS); w.store.set("lastRun", { at: new Date(NOW).toISOString(), log: ["ok"] });
  w.store.set("quality:week", "2026-W52"); w.store.set("silence:numbers", { week: "2026-W52", at: NOW }); w.hook = NOW;
  await silenceWatch(io(w), NOW);
  assert.equal(w.alerts.length, 1);
  assert.equal(w.alerts[0]!.title, "Morning standup is late");
  assert.equal(w.alerts[0]!.level, "high");
  await silenceWatch(io(w), NOW + 30 * 60_000);
  assert.equal(w.alerts.length, 1, "the next watch rings nothing");
  w.hook = NOW + DAY_MS; w.store.set("lastRun", { at: new Date(NOW + DAY_MS).toISOString(), log: ["ok"] });
  w.store.set("silence:numbers", { week: "2026-W52", at: NOW + DAY_MS });
  await silenceWatch(io(w), NOW + DAY_MS);
  assert.equal(w.alerts.length, 2);
  assert.match(w.alerts[1]!.title, /still late|still silent/i);
  w.store.set("standup:last", { day: "e", at: NOW + DAY_MS + HOUR_MS, sent: true });
  await silenceWatch(io(w), NOW + DAY_MS + 2 * HOUR_MS);
  assert.equal(w.alerts.length, 3);
  assert.equal(w.alerts[2]!.fyi, true, "back is news, not a ring");
  assert.match(w.alerts[2]!.title, /back/);
});

test("proof: the first day of this watch rings nothing, the next day it does", async () => {
  const w = world(); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW - HOUR_MS; w.deployed = NOW - HOUR_MS;
  await silenceWatch(io(w), NOW);
  assert.equal(w.alerts.length, 0);
  await silenceWatch(io(w), NOW + 12 * HOUR_MS);
  assert.equal(w.alerts.length, 0);
  w.hook = NOW + 25 * HOUR_MS;
  await silenceWatch(io(w), NOW + 25 * HOUR_MS);
  assert.ok(w.alerts.length >= 1, "past the first day, a late job rings");
});

test("review: a deploy every few hours does not keep the alarm quiet, and health speaks first for failed requests", async () => {
  const w = world(); old(w); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW; w.deployed = NOW - HOUR_MS;
  await silenceWatch(io(w), NOW);
  assert.equal(w.alerts.length, 2, "intake and standup ring one hour after a deploy");
  const b = world(); old(b); fresh(b, NOW); b.errs = Array.from({ length: BURST_LIMIT + 1 }, (_, i) => NOW - i); b.deployed = NOW - 5 * 60_000;
  await silenceWatch(io(b), NOW);
  assert.equal(b.alerts.length, 0);
  b.deployed = NOW - 21 * 60_000;
  await silenceWatch(io(b), NOW);
  assert.equal(b.alerts.length, 1);
});

test("review: two days without a webhook is a quiet note that says when it is normal", async () => {
  const w = world(); old(w); fresh(w, NOW); w.hook = NOW - 3 * DAY_MS;
  await silenceWatch(io(w), NOW);
  assert.deepEqual(w.alerts.map((a) => a.level), ["normal"]);
  assert.match(w.alerts[0]!.body, /Normal if nobody worked/);
});

test("proof: two watches at once ring once", async () => {
  const w = world(); old(w); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW;
  const both = await Promise.all([silenceWatch(io(w), NOW), silenceWatch(io(w), NOW)]);
  assert.equal(both.filter((b) => b.ran).length, 1);
  assert.equal(w.alerts.length, 2, "intake and standup: one each, not two each");
  assert.equal(new Set(w.alerts.map((a) => a.title)).size, 2);
});

test("proof: a restart keeps the open alarm (state is in storage, not in memory)", async () => {
  const w = world(); old(w); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW;
  await silenceWatch(io(w), NOW);
  const rang = w.alerts.length;
  assert.ok(rang > 0);
  await silenceWatch(io(w, "after-restart"), NOW + 30 * 60_000); // a new object over the same storage
  assert.equal(w.alerts.length, rang);
  assert.ok(Object.values(w.store.get("silence:state") as Record<string, { active: boolean }>).some((s) => s.active));
});

test("not on record, could not read and nothing found stay three answers", async () => {
  const w = world(); old(w); w.hook = NOW;
  await silenceWatch(io(w), NOW);
  assert.match(silenceLine(w.store.get("silence:last")), /not seen yet: daily intake, morning standup, Sunday numbers/);
  assert.equal(w.alerts.length, 0, "never seen is not late");
  w.store.set("lastRun", { at: "not a date" }); w.hook = "throw";
  await silenceWatch(io(w), NOW);
  const line = silenceLine(w.store.get("silence:last"));
  assert.match(line, /could not read: daily intake, GitHub webhook/);
  assert.doesNotMatch(line, /late/);
  assert.equal(w.alerts.length, 0, "unreadable is not late");
  assert.equal(silenceLine(undefined), "Silence watch: not checked yet.");
  assert.equal(errorBurst([], NOW, 3).status, "nothing found");
  assert.equal(errorBurst("x", NOW, 3).status, "could not read");
});

test("an unreadable read keeps the open alarm instead of closing it", async () => {
  const w = world(); old(w); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW - 3 * DAY_MS;
  await silenceWatch(io(w), NOW);
  const n = w.alerts.length;
  w.hook = "throw";
  await silenceWatch(io(w), NOW + 30 * 60_000);
  assert.equal(w.alerts.length, n);
  assert.equal((w.store.get("silence:state") as Record<string, { active: boolean }>)["GitHub webhook"]!.active, true);
});

test("an error burst rings once, and 'could not read' is not zero errors", async () => {
  const w = world(); old(w); fresh(w, NOW); w.errs = Array.from({ length: BURST_LIMIT + 1 }, (_, i) => NOW - i * 1000);
  await silenceWatch(io(w), NOW);
  assert.equal(w.alerts.length, 1);
  assert.match(w.alerts[0]!.title, /failing requests/);
  await silenceWatch(io(w), NOW + 1000);
  assert.equal(w.alerts.length, 1, "the same burst is not said twice");
  w.errs = Array.from({ length: BURST_LIMIT }, (_, i) => NOW + 60_000 - i);
  await silenceWatch(io(w), NOW + 60_000);
  assert.equal(w.alerts.length, 1, "at the limit is not above it");
  w.errs = "throw";
  await silenceWatch(io(w), NOW + 120_000);
  assert.match(silenceLine(w.store.get("silence:last")), /errors could not be read/);
});

test("a throw or a dead alert in the new part never reaches the caller", async () => {
  const w = world(); old(w); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW; w.alertThrows = true;
  const r = await silenceWatch(io(w), NOW);
  assert.equal(r.ran, true);
  const bad = io(w); bad.get = async () => { throw new Error("storage down"); };
  const r2 = await silenceWatch(bad, NOW);
  assert.equal(r2.ran, false);
  assert.match(r2.why!, /^failed/);
  const again = await silenceWatch(io(w), NOW + 1000); // the busy flag was let go
  assert.equal(again.ran, true);
});

test("edge: exactly at the limit is fine, one second later is late; empty and odd input", async () => {
  const w = world(); old(w); fresh(w, NOW - 30 * HOUR_MS); w.hook = NOW; w.store.set("silence:numbers", { week: "2026-W52", at: NOW });
  w.store.set("lastRun", { at: new Date(NOW - 30 * HOUR_MS).toISOString(), log: [] });
  w.store.set("standup:last", { sent: true, at: NOW });
  await silenceWatch(io(w), NOW);
  assert.equal(w.alerts.length, 0, "30 h is the limit of 24 h + 6 h");
  await silenceWatch(io(w), NOW + 1000);
  assert.equal(w.alerts.length, 1);
  const o = world(); old(o); o.store.set("lastRun", "💥"); o.store.set("standup:last", []); o.store.set("quality:week", 42);
  await silenceWatch(io(o), NOW);
  assert.match(silenceLine(o.store.get("silence:last")), /not seen yet: GitHub webhook; could not read: daily intake, morning standup, Sunday numbers/);
  assert.equal(o.alerts.length, 0);
  assert.equal(silenceLine({ results: "x" }), "Silence watch: not checked yet.");
});

test("a paused day's skipped record is not mistaken for a run, and a claimed standup is not a sent one", async () => {
  const w = world(); old(w); fresh(w, NOW - 3 * DAY_MS); w.hook = NOW;
  await silenceWatch(io(w), NOW);
  const n = w.alerts.length;
  w.store.set("lastRun", { at: new Date(NOW + HOUR_MS).toISOString(), ms: 0, log: ["skipped: paused by x"] });
  w.store.set("standup:last", { day: "d", at: NOW + HOUR_MS, sent: false });
  await silenceWatch(io(w), NOW + 2 * HOUR_MS);
  assert.equal(w.alerts.length, n, "still the same open alarms, none closed by a fake run");
});
