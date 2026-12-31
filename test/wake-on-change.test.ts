// Wake only when something changed (runway 193, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { decide, emptyState, fingerprint, inQuietHours, week, type Decision, type Look, type Rules, type WakeState } from "../src/wake-on-change.ts";

const rules: Rules = { quietStart: 22, quietEnd: 7, dailyCap: 2 };
const at = (iso: string) => Date.parse(iso + "Z");
const ok = (fp: string): Look => ({ ok: true, fingerprint: fp });
const bad: Look = { ok: false };

/** Feed looks in order, carrying state through a JSON round trip (a restart between every look). */
function run(steps: [string, Look][], r: Rules = rules, start: WakeState | null = null) {
  let s: WakeState | null = start;
  const out: Decision[] = [];
  for (const [t, look] of steps) {
    const d = decide(s, look, at(t), r);
    out.push(d);
    s = JSON.parse(JSON.stringify(d.next));
  }
  return out;
}

describe("fingerprint", () => {
  test("same content in another key order is the same", () => {
    assert.equal(fingerprint({ a: 1, b: { x: [1, 2], y: "z" } }), fingerprint({ b: { y: "z", x: [1, 2] }, a: 1 }));
  });
  test("real changes differ; array order counts", () => {
    assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: 2 }));
    assert.notEqual(fingerprint({ a: [1, 2] }), fingerprint({ a: [2, 1] }));
    assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: "1" }));
    assert.notEqual(fingerprint(null), fingerprint(undefined));
    assert.notEqual(fingerprint({}), fingerprint([]));
    assert.notEqual(fingerprint({ a: null }), fingerprint({}));
  });
  test("ignored fields do not count, at any depth", () => {
    assert.equal(fingerprint({ n: 1, at: 5, deep: { at: 9, v: 2 } }, ["at"]), fingerprint({ n: 1, at: 6, deep: { v: 2, at: 1 } }, ["at"]));
    assert.notEqual(fingerprint({ n: 1, at: 5 }), fingerprint({ n: 1, at: 6 }));
    assert.notEqual(fingerprint({ n: 1, at: 5 }, ["at"]), fingerprint({ n: 2, at: 5 }, ["at"]));
  });
  test("odd names and values", () => {
    const odd = { 'a"b': 1, "a,b": 2, "": 3, "\u{1F600}": 4, "__proto__x": 5, "\n": 6 };
    assert.equal(fingerprint(odd), fingerprint(Object.fromEntries(Object.entries(odd).reverse())));
    assert.notEqual(fingerprint({ 'a":1,"b': 2 }), fingerprint({ a: 1, b: 2 })); // names cannot forge structure
    assert.notEqual(fingerprint({ a: NaN }), fingerprint({ a: null }));
    assert.equal(fingerprint({ a: undefined, b: 1 }), fingerprint({ b: 1 }));
    const own = JSON.parse('{"__proto__":{"x":1}}');
    assert.notEqual(fingerprint(own), fingerprint({}));
  });
  test("empty input and cycles", () => {
    assert.equal(fingerprint({}), "{}");
    assert.equal(fingerprint([]), "[]");
    const c: Record<string, unknown> = {}; c.self = c;
    assert.throws(() => fingerprint(c), /itself/);
    const shared = { v: 1 };
    assert.doesNotThrow(() => fingerprint({ a: shared, b: shared })); // shared, not circular
    assert.throws(() => fingerprint({ f: () => 1 }), /function/);
  });
});

describe("decide", () => {
  test("not on record is a baseline, not a change", () => {
    const [d] = run([["2026-01-05T12:00:00", ok("A")]]);
    assert.deepEqual([d.action, d.reason, d.next.woken], ["quiet", "first-look", "A"]);
  });
  test("nothing new is quiet", () => {
    const out = run([["2026-01-05T12:00:00", ok("A")], ["2026-01-05T12:30:00", ok("A")], ["2026-01-05T13:00:00", ok("A")]]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "quiet", "quiet"]);
    assert.equal(out[2].reason, "unchanged");
  });
  test("a change wakes once, the same look after is quiet", () => {
    const out = run([["2026-01-05T12:00:00", ok("A")], ["2026-01-05T12:30:00", ok("B")], ["2026-01-05T13:00:00", ok("B")]]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "wake", "quiet"]);
  });
  test("a change at 02:00 is held, then wakes once when quiet hours end", () => {
    const out = run([
      ["2026-01-05T20:00:00", ok("A")], ["2026-01-06T02:00:00", ok("B")], ["2026-01-06T03:00:00", ok("B")],
      ["2026-01-06T06:59:59", ok("B")], ["2026-01-06T07:00:00", ok("B")], ["2026-01-06T07:30:00", ok("B")],
    ]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "held", "held", "held", "wake", "quiet"]);
    assert.equal(out[1].reason, "quiet-hours");
    assert.equal(out[4].reason, "changed-while-held");
  });
  test("a change that changes again while held wakes once with the newest", () => {
    const out = run([["2026-01-05T20:00:00", ok("A")], ["2026-01-06T01:00:00", ok("B")], ["2026-01-06T03:00:00", ok("C")], ["2026-01-06T08:00:00", ok("C")]]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "held", "held", "wake"]);
    assert.equal(out[3].next.woken, "C");
  });
  test("changes and changes back before the wake is not a change", () => {
    const out = run([["2026-01-05T20:00:00", ok("A")], ["2026-01-06T01:00:00", ok("B")], ["2026-01-06T04:00:00", ok("A")], ["2026-01-06T08:00:00", ok("A")]]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "held", "quiet", "quiet"]);
    assert.equal(out[2].reason, "changed-back");
    assert.equal(out[2].next.pending, null);
  });
  test("the cap holds the next change and says so; the next day it wakes", () => {
    const out = run([
      ["2026-01-05T08:00:00", ok("A")], ["2026-01-05T09:00:00", ok("B")], ["2026-01-05T10:00:00", ok("C")],
      ["2026-01-05T11:00:00", ok("D")], ["2026-01-05T12:00:00", ok("D")], ["2026-01-06T08:00:00", ok("D")],
    ]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "wake", "wake", "held", "held", "wake"]);
    assert.equal(out[3].reason, "daily-cap");
    assert.equal(out[5].next.wakesToday, 1);
  });
  test("cap edges: 0 holds everything, the day rolls at local midnight", () => {
    assert.equal(run([["2026-01-05T08:00:00", ok("A")], ["2026-01-05T09:00:00", ok("B")]], { ...rules, dailyCap: 0 })[1].reason, "daily-cap");
    const r = { quietStart: 0, quietEnd: 0, dailyCap: 1 };
    const out = run([["2026-01-05T00:00:00", ok("A")], ["2026-01-05T23:59:59", ok("B")], ["2026-01-05T23:59:59", ok("C")], ["2026-01-06T00:00:00", ok("C")]], r);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "wake", "held", "wake"]);
  });
  test("quiet hours edges, wrapping and not, with an offset", () => {
    assert.equal(inQuietHours(at("2026-01-05T22:00:00"), rules), true);
    assert.equal(inQuietHours(at("2026-01-05T21:59:59"), rules), false);
    assert.equal(inQuietHours(at("2026-01-05T07:00:00"), rules), false);
    assert.equal(inQuietHours(at("2026-01-05T06:59:59"), rules), true);
    assert.equal(inQuietHours(at("2026-01-05T12:00:00"), { quietStart: 9, quietEnd: 17 }), true);
    assert.equal(inQuietHours(at("2026-01-05T17:00:00"), { quietStart: 9, quietEnd: 17 }), false);
    assert.equal(inQuietHours(at("2026-01-05T03:00:00"), { quietStart: 5, quietEnd: 5 }), false);
    // Central standard (-360): 08:00 UTC is 02:00 local
    assert.equal(inQuietHours(at("2026-01-05T08:00:00"), { ...rules, utcOffsetMinutes: -360 }), true);
  });
  test("could not look is its own answer; three in a row alert once", () => {
    const out = run([
      ["2026-01-05T12:00:00", ok("A")], ["2026-01-05T12:10:00", bad], ["2026-01-05T12:20:00", bad], ["2026-01-05T12:30:00", bad],
      ["2026-01-05T12:40:00", bad], ["2026-01-05T12:50:00", bad],
    ]);
    assert.deepEqual(out.map((d) => d.action), ["quiet", "quiet", "quiet", "alert", "quiet", "quiet"]);
    assert.deepEqual(out.map((d) => d.look), ["ok", "failed", "failed", "failed", "failed", "failed"]);
    assert.equal(out[3].reason, "could-not-look-3");
    assert.equal(out[4].reason, "could-not-look-again");
    assert.equal(out[5].next.woken, "A"); // a failed look never touches what we know
  });
  test("a good look resets the count; two failures, success, two failures is no alert", () => {
    const out = run([["2026-01-05T12:00:00", bad], ["2026-01-05T12:10:00", bad], ["2026-01-05T12:20:00", ok("A")], ["2026-01-05T12:30:00", bad], ["2026-01-05T12:40:00", bad]]);
    assert.ok(out.every((d) => d.action === "quiet"));
    assert.equal(out[2].reason, "first-look"); // failures before any baseline did not invent one
  });
  test("after recovery a new run of three alerts again", () => {
    const out = run([["2026-01-05T12:00:00", bad], ["2026-01-05T12:01:00", bad], ["2026-01-05T12:02:00", bad], ["2026-01-05T12:03:00", ok("A")],
      ["2026-01-05T12:04:00", bad], ["2026-01-05T12:05:00", bad], ["2026-01-05T12:06:00", bad]]);
    assert.deepEqual(out.map((d) => d.action).filter((a) => a === "alert").length, 2);
  });
  test("failures during quiet hours do not lose a held change", () => {
    const out = run([["2026-01-05T20:00:00", ok("A")], ["2026-01-06T01:00:00", ok("B")], ["2026-01-06T02:00:00", bad], ["2026-01-06T08:00:00", ok("B")]]);
    assert.equal(out[2].next.pending, "B");
    assert.equal(out[3].action, "wake");
  });
  test("a stale state used twice would wake twice: the caller must store `next` (documented, shown)", () => {
    const first = decide(null, ok("A"), at("2026-01-05T08:00:00"), rules);
    const a = decide(first.next, ok("B"), at("2026-01-05T09:00:00"), rules);
    const b = decide(a.next, ok("B"), at("2026-01-05T09:00:00"), rules); // same instant, state carried
    assert.deepEqual([a.action, b.action], ["wake", "quiet"]);
  });
  test("decide does not change what it was given", () => {
    const s = Object.freeze({ ...emptyState(), woken: "A" });
    assert.doesNotThrow(() => decide(s, ok("B"), at("2026-01-05T12:00:00"), rules));
    assert.equal(s.woken, "A");
  });
  test("unreadable input throws, never becomes 'no state' or 'unchanged'", () => {
    const t = at("2026-01-05T12:00:00");
    assert.throws(() => decide({ woken: 5 } as unknown as WakeState, ok("A"), t, rules), /unreadable/);
    assert.throws(() => decide("nope" as unknown as WakeState, ok("A"), t, rules), /unreadable/);
    assert.throws(() => decide(null, ok("A"), NaN, rules), /finite/);
    assert.throws(() => decide(null, ok("A"), t, { quietStart: 25, quietEnd: 1 }), /0 to 24/);
    assert.throws(() => decide(null, ok("A"), t, { ...rules, dailyCap: -1 }), /dailyCap/);
    assert.throws(() => decide(null, ok("A"), t, { ...rules, dailyCap: 1.5 }), /dailyCap/);
    assert.throws(() => decide(null, { ok: true } as unknown as Look, t, rules), /fingerprint/);
  });
  test("an empty-string fingerprint is a real fingerprint", () => {
    const out = run([["2026-01-05T12:00:00", ok("")], ["2026-01-05T12:10:00", ok("A")]]);
    assert.equal(out[0].next.woken, "");
    assert.equal(out[1].action, "wake");
  });
});

describe("week", () => {
  test("counts looks, wakes, held and failed looks", () => {
    const out = run([
      ["2026-01-05T20:00:00", ok("A")], ["2026-01-06T01:00:00", ok("B")], ["2026-01-06T08:00:00", ok("B")],
      ["2026-01-06T09:00:00", bad], ["2026-01-06T10:00:00", bad], ["2026-01-06T11:00:00", bad],
    ]);
    const log = out.map((d, i) => ({ at: at("2026-01-05T20:00:00") + i * 3_600_000, action: d.action, look: d.look }));
    assert.deepEqual(week(log), { looks: 6, wakes: 1, held: 1, failed: 3, alerts: 1, unreadable: 0 });
  });
  test("empty log is zero looks, a non-log is an error", () => {
    assert.deepEqual(week([]), { looks: 0, wakes: 0, held: 0, failed: 0, alerts: 0, unreadable: 0 });
    assert.throws(() => week(undefined as never), /could not be read/);
    assert.throws(() => week({} as never), /could not be read/);
  });
  test("bad entries are unreadable, not looks and not zero", () => {
    const now = at("2026-01-10T00:00:00");
    const w = week([{ at: now, action: "wake", look: "ok" }, { at: "x", action: "wake", look: "ok" }, null, { at: now, action: "boom", look: "ok" }] as never);
    assert.deepEqual([w.looks, w.wakes, w.unreadable], [1, 1, 3]);
  });
  test("the window is the 7 days ending now, edges exact", () => {
    const now = at("2026-01-10T00:00:00");
    const e = (at: number) => ({ at, action: "quiet" as const, look: "ok" as const });
    const w = week([e(now - 7 * 86_400_000), e(now - 7 * 86_400_000 + 1), e(now), e(now + 1)], now);
    assert.equal(w.looks, 2); // exactly 7 days ago is out, now is in, the future is out
  });
});

// ---- runway 193, part 2: the night watch ------------------------------------------------------
import { SAFETY_NET_MS, dispatcherFingerprint, savedStarts, watcher, type WatchIO } from "../src/wake-on-change.ts";

const H = 3_600_000, T0 = at("2026-12-31T00:00:00");
const issue = (n: number, ...labels: string[]) => ({ number: n, labels: labels.map((name) => ({ name })) });
const pr = (n: number, sha: string) => ({ number: n, head: { sha } });

/** A fake world: GitHub's state, a store that survives a "restart" (the same Map with a new watcher), and a count of starts. */
function world() {
  const mem = new Map<string, unknown>(), w = { issues: [issue(1, "ready")] as unknown[], pulls: [pr(9, "a")] as unknown[], down: false, starts: 0, failStart: false, alerts: [] as string[] };
  const io = (): WatchIO => ({
    get: async (k) => mem.get(k), put: async (k, v) => void mem.set(k, JSON.parse(JSON.stringify(v))),
    look: async () => { if (w.down) throw new Error("GitHub down"); return { fingerprint: dispatcherFingerprint(w.issues, w.pulls, false), waiting: w.issues.length > 0 }; },
    start: async () => { if (w.failStart) throw new Error("HTTP 502"); w.starts++; },
    alert: async (t) => void w.alerts.push(t),
  });
  return { mem, w, io, fresh: () => watcher() };
}

describe("the night watch", () => {
  test("a new ready label starts it on the next watch; a comment alone does not", async () => {
    const { w, io, fresh } = world(), run = fresh();
    await run(io(), T0); // first look: baseline (and the never-started net)
    const base = w.starts;
    await run(io(), T0 + 0.5 * H); assert.equal(w.starts, base);
    w.issues = [...w.issues]; // a comment changes nothing the dispatcher looks at (comments are not in the look)
    await run(io(), T0 + 1 * H); assert.equal(w.starts, base);
    w.issues = [issue(1, "ready"), issue(2, "ready")];
    const r = await run(io(), T0 + 1.5 * H);
    assert.equal(w.starts, base + 1); assert.equal(r.started, true);
    await run(io(), T0 + 2 * H); assert.equal(w.starts, base + 1);
  });
  test("a label change on the same issue and a new PR head count; label order and times do not", () => {
    const a = dispatcherFingerprint([issue(1, "ready", "train")], [pr(2, "x")], false);
    assert.equal(a, dispatcherFingerprint([issue(1, "train", "ready")], [pr(2, "x")], false));
    assert.notEqual(a, dispatcherFingerprint([issue(1, "building", "train")], [pr(2, "x")], false));
    assert.notEqual(a, dispatcherFingerprint([issue(1, "ready", "train")], [pr(2, "y")], false));
    assert.notEqual(a, dispatcherFingerprint([issue(1, "ready", "train")], [pr(2, "x")], true));
    assert.equal(dispatcherFingerprint([{ ...issue(1, "ready"), updated_at: "1", comments: 3 }], [], false), dispatcherFingerprint([{ ...issue(1, "ready"), updated_at: "2", comments: 9 }], [], false));
  });
  test("empty input is a fingerprint; a list that is not a list is a failed look, never an empty one", () => {
    assert.equal(typeof dispatcherFingerprint([], [], false), "string");
    assert.throws(() => dispatcherFingerprint({ message: "rate limited" }, [], false), /could not be read/);
    assert.throws(() => dispatcherFingerprint([], null, false), /could not be read/);
    assert.throws(() => dispatcherFingerprint([], [{ number: 1 }], false), /pull request could not be read/);
    assert.throws(() => dispatcherFingerprint([{ number: 1, labels: [{}] }], [], false), /label could not be read/);
  });
  test("a name with odd characters, quotes and unicode, is kept apart from its lookalike", () => {
    const f = (l: string) => dispatcherFingerprint([issue(1, l)], [], false);
    assert.notEqual(f('a","b'), f("a,b")); assert.notEqual(f("ready"), f("réady")); assert.notEqual(f("ready"), f("ready​"));
  });
  test("GitHub down three times starts it anyway, says so once; a fourth failure stays quiet", async () => {
    const { w, io, fresh } = world(); await fresh()(io(), T0); const base = w.starts;
    w.down = true;
    for (let i = 1; i <= 2; i++) { await watcher()(io(), T0 + i * 0.5 * H); assert.equal(w.starts, base); assert.equal(w.alerts.length, 0); } // a restart between each
    await watcher()(io(), T0 + 1.5 * H); assert.equal(w.starts, base + 1); assert.equal(w.alerts.length, 1);
    await watcher()(io(), T0 + 2 * H); await watcher()(io(), T0 + 2.5 * H);
    assert.equal(w.starts, base + 1); assert.equal(w.alerts.length, 1);
  });
  test("a failed look is not 'no change': two failures then a good look keep the count honest", async () => {
    const { w, io, fresh } = world(), run = fresh(); await run(io(), T0); const base = w.starts;
    w.down = true; await run(io(), T0 + 0.5 * H); await run(io(), T0 + 1 * H);
    w.down = false; await run(io(), T0 + 1.5 * H);
    w.down = true; await run(io(), T0 + 2 * H); await run(io(), T0 + 2.5 * H);
    assert.equal(w.starts, base); assert.equal(w.alerts.length, 0); // 2 + 2, never 3 in a row
  });
  test("six hours with no change start it once, at the edge and not before", async () => {
    const { w, io, fresh } = world(), run = fresh(); await run(io(), T0); const base = w.starts; // the first start is at T0
    await run(io(), T0 + SAFETY_NET_MS - 1); assert.equal(w.starts, base);
    await run(io(), T0 + SAFETY_NET_MS); assert.equal(w.starts, base + 1);
    await run(io(), T0 + SAFETY_NET_MS + 0.5 * H); assert.equal(w.starts, base + 1);
  });
  test("the net does not start it when nothing is waiting", async () => {
    const { w, io, fresh } = world(); w.issues = []; const run = fresh();
    await run(io(), T0); await run(io(), T0 + 7 * H); assert.equal(w.starts, 0);
  });
  test("two watches at once start it once", async () => {
    const { w, io, fresh } = world(), run = fresh(); await run(io(), T0); const base = w.starts;
    w.issues = [issue(1, "ready"), issue(3, "ready")];
    const [a, b] = await Promise.all([run(io(), T0 + H), run(io(), T0 + H)]);
    assert.equal(w.starts, base + 1); assert.deepEqual([a.started, b.started].sort(), [false, true]);
  });
  test("a start that fails is owed again on the next watch, and a restart in the middle loses nothing", async () => {
    const { w, io, fresh } = world(); await fresh()(io(), T0); const base = w.starts;
    w.issues = [issue(1, "ready"), issue(4, "ready")]; w.failStart = true;
    const r = await fresh()(io(), T0 + H); assert.equal(r.startFailed, true); assert.match(r.outcome, /^failed/);
    w.failStart = false; await fresh()(io(), T0 + 1.5 * H); assert.equal(w.starts, base + 1);
  });
  test("saved state that cannot be read starts it and begins again; it is not 'no state'", async () => {
    const { w, mem, io, fresh } = world(); mem.set("nightwatch:state", { woken: 5, fails: "x" });
    const r = await fresh()(io(), T0); assert.equal(w.starts, 1); assert.equal(r.started, true);
    await fresh()(io(), T0 + 0.5 * H); assert.equal(w.starts, 1);
  });
  test("a start that never changes the world still counts a saved start per skipped look", async () => {
    const { w, io, fresh } = world(), run = fresh(); await run(io(), T0);
    for (let i = 1; i <= 4; i++) await run(io(), T0 + i * 0.5 * H);
    const s = savedStarts(await io().get("nightwatch:log"), T0 + 3 * H);
    assert.deepEqual(s, { saved: 4, looks: 5 });
  });
  test("saved starts: not on record, unreadable and zero are three answers; only the last seven days count", async () => {
    assert.equal(savedStarts(undefined, T0), "none");
    assert.equal(savedStarts({ nope: 1 }, T0), "unreadable");
    assert.equal(savedStarts([{ at: "x" }], T0), "unreadable");
    assert.deepEqual(savedStarts([], T0), { saved: 0, looks: 0 });
    const old = { at: T0 - 8 * 86_400_000, action: "quiet", look: "ok", started: false, waiting: true };
    assert.deepEqual(savedStarts([old, { ...old, at: T0 - 1000 }], T0), { saved: 1, looks: 1 });
    assert.deepEqual(savedStarts([{ ...old, at: T0 - 7 * 86_400_000 }], T0), { saved: 0, looks: 0 }); // exactly 7 days ago is out
  });
  test("a store or log that throws never stops the watch", async () => {
    const { w, io, fresh } = world(), bad: WatchIO = { ...io(), put: async () => { throw new Error("disk full"); }, alert: async () => { throw new Error("push down"); } };
    await fresh()(bad, T0); assert.equal(w.starts, 1);
  });
});

// Review of runway 193, part 2: what the dispatcher owes by a comment or by the clock alone.
import { HANDED_OUT_NET_MS, failedBuilds } from "../src/wake-on-change.ts";
describe("review: work owed with no label change", () => {
  const c = (n: number, body: string, login = "claude[bot]") => ({ issue_url: `https://api.github.com/repos/o/r/issues/${n}`, body, user: { login } });
  test("a failed build starts the dispatcher on the next watch, so its retry does not wait six hours", async () => {
    const { w, io, fresh } = world(), run = fresh(); w.issues = [issue(1, "building")];
    let comments: unknown[] = [c(1, "Working on #1")];
    const mine = (): WatchIO => ({ ...io(), look: async () => ({ fingerprint: dispatcherFingerprint(w.issues, w.pulls, false, failedBuilds(comments, [1])), waiting: true }) });
    await run(mine(), T0); const base = w.starts;
    comments = [c(1, "Working on #1, step 2")]; await run(mine(), T0 + 0.5 * H); assert.equal(w.starts, base);
    comments = [c(1, "**Claude encountered an error after 9s**")]; await run(mine(), T0 + H); assert.equal(w.starts, base + 1);
    await run(mine(), T0 + 1.5 * H); assert.equal(w.starts, base + 1);
  });
  test("only the builder's own words on a build in flight count; an unread list throws", () => {
    assert.deepEqual(failedBuilds([c(1, "encountered an error"), c(1, "encountered an error", "mallory"), c(2, "encountered an error"), c(11, "encountered an error"), null, {}], [1]), [1]);
    assert.deepEqual(failedBuilds([], [1]), []);
    assert.throws(() => failedBuilds({ message: "rate limited" }, [1]), /could not be read/);
  });
  test("while another engine holds a build the net is an hour, because the move to Claude is by the clock", async () => {
    const { w, io, fresh } = world(), run = fresh();
    const mine = (): WatchIO => ({ ...io(), look: async () => ({ ...(await io().look()), handedOut: true }) });
    await run(mine(), T0); const base = w.starts;
    await run(mine(), T0 + HANDED_OUT_NET_MS - 1); assert.equal(w.starts, base);
    await run(mine(), T0 + HANDED_OUT_NET_MS); assert.equal(w.starts, base + 1);
  });
});
