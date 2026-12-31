// Runway 32, part 1: the tide rises for results, never for taps.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { tide, voyages, watches, flags, type Fact } from "../src/tide.ts";
const NOW = Date.parse("2026-12-31T12:00:00Z"), DAY = 86_400_000, H = 3_600_000;
const f = (id: string, kind: string, ago: number, x: Partial<Fact> = {}): Fact => ({ id, kind, at: NOW - ago, ...x });
const val = (t: ReturnType<typeof tide>) => (t.state === "known" ? t.value : t.state);

describe("tide", () => {
  test("a hundred taps change nothing", () => {
    const base = [f("a", "live", H)], taps = Array.from({ length: 100 }, (_, i) => f(`t${i}`, i % 2 ? "tap" : "open_app", i * 1000));
    assert.deepEqual(tide([...base, ...taps, f("m", "message", 5), f("p", "open_pr", 5)], NOW), tide(base, NOW));
    assert.equal(tide(taps, NOW).state, "calm");
  });
  test("a rollback lowers the tide, by flag or by its own fact; the rolled back result stops counting", () => {
    const a = [f("a", "live", H), f("b", "live", 2 * H)], full = val(tide(a, NOW)) as number;
    const low = val(tide([...a, f("r", "rollback", H / 2, { of: "b" })], NOW)) as number;
    assert.ok(low < full);
    assert.equal(val(tide([f("a", "live", H, { rolledBack: true }), a[1]!], NOW)), low);
    assert.equal(tide([a[0]!, f("r", "rollback", 0, { of: "a" })], NOW).state, "calm");
    assert.equal(tide([f("r", "rollback", 0, { of: "a" }), a[0]!], NOW).state, "calm"); // order does not matter
  });
  test("calm, not zero; not known, not zero", () => {
    assert.deepEqual(tide([], NOW), { state: "calm", value: 0, results: 0, skipped: 0, message: "calm" });
    assert.equal(tide([f("old", "live", 20 * DAY)], NOW).state, "calm");
    for (const bad of [undefined, null, "x", {}, 5]) assert.deepEqual(tide(bad, NOW), { state: "not_known", value: null, message: "not known" });
    assert.equal(tide([{ id: "x" }, null, { id: "y", kind: "live", at: NaN }], NOW).state, "not_known");
    assert.equal(tide([f("a", "live", 1)], NaN).state, "not_known");
  });
  test("older counts less; the 14 day edge counts nothing, one ms inside counts a little", () => {
    const v = (ago: number) => val(tide([f("a", "live", ago)], NOW));
    assert.ok((v(0) as number) > (v(7 * DAY) as number));
    assert.equal(v(14 * DAY), "calm");
    assert.ok((v(14 * DAY - H) as number) >= 0 && v(14 * DAY - H) !== "calm");
  });
  test("two events at once and a replay count once; stays within 0..100", () => {
    const one = tide([f("a", "live", H)], NOW);
    assert.deepEqual(tide([f("a", "live", H), f("a", "live", H)], NOW), one);
    assert.ok((val(tide(Array.from({ length: 500 }, (_, i) => f(`n${i}`, "live", 0)), NOW)) as number) <= 100);
    assert.ok((val(tide([f("a", "live", 0), f("b", "seen", 0)], NOW)) as number) > (val(one) as number));
  });
  test("a future clock slip is skipped, a small skew is not", () => {
    assert.equal(tide([f("a", "live", -DAY)], NOW).state, "not_known");
    assert.equal(tide([f("a", "live", -1000)], NOW).state, "known");
  });
});

describe("voyages", () => {
  test("groups, counts, next; none live says so", () => {
    const v = voyages([{ id: "1", goal: "A", name: "one", live: true }, { id: "2", goal: "A", name: "two", live: false }, { id: "3", goal: "A", name: "three", live: false }, { id: "4", goal: "B", name: "four", live: false }])!;
    assert.deepEqual([v[0]!.live, v[0]!.left, v[0]!.next?.name], [1, 2, "two"]);
    assert.match(v[1]!.line, /none live yet/); assert.equal(v[1]!.live, 0);
  });
  test("odd names, repeats, unknown state, empty and unreadable input", () => {
    const v = voyages([{ id: "1", goal: "  Café‮ <b>x</b>\n", name: "\u0000x".repeat(200), live: true }, { id: "1", goal: "dup", live: false }, { id: "2", goal: "Café <b>x</b>", live: undefined }, { id: "3" }])!;
    assert.equal(v.length, 2); assert.equal(v[0]!.unknown, 1); assert.equal(v[0]!.total, 2); assert.doesNotMatch(v[0]!.line, /[‮\n]/);
    assert.deepEqual(voyages([]), []); assert.equal(voyages(undefined), null);
    assert.equal(voyages([{ id: "1", goal: "A", live: true }])![0]!.next, null);
  });
});

describe("watches", () => {
  const tz = "America/Chicago", at = (iso: string) => Date.parse(iso);
  const now = at("2026-12-31T18:00:00Z");
  test("one quiet day does not break it, two do", () => {
    const w = (xs: string[]) => watches(xs.map(at), { tz, now });
    assert.equal((w(["2026-12-31T15:00:00Z", "2026-12-30T15:00:00Z", "2026-12-29T15:00:00Z"]) as any).days, 3);
    assert.equal((w(["2026-12-31T15:00:00Z", "2026-12-29T15:00:00Z", "2026-12-28T15:00:00Z"]) as any).days, 3); // one quiet day
    assert.equal((w(["2026-12-31T15:00:00Z", "2026-12-28T15:00:00Z", "2026-12-27T15:00:00Z"]) as any).days, 1); // two quiet days
    assert.equal((w(["2026-12-29T15:00:00Z"]) as any).days, 1); // today still open, 12-30 quiet
    assert.equal((w(["2026-12-28T15:00:00Z"]) as any).days, 0); // 29 and 30 quiet
    assert.doesNotMatch((w([]) as any).line, /lost|lose|streak|broke|miss/i);
  });
  test("the edge of the zone counts once, and by the zone's own day", () => {
    // 05:59 UTC and 06:01 UTC on 12-31 are 23:59 on 12-30 and 00:01 on 12-31 in Chicago (UTC-6).
    const w = watches([at("2026-12-31T05:59:00Z"), at("2026-12-31T06:01:00Z")], { tz, now }) as any;
    assert.equal(w.days, 2);
    assert.equal((watches([at("2026-12-31T05:59:00Z"), at("2026-12-31T05:59:00Z"), at("2026-12-31T05:00:00Z")], { tz, now }) as any).days, 1);
    assert.equal((watches([at("2026-12-31T05:59:00Z")], { tz: "UTC", now }) as any).days, 1);
  });
  test("DST days and bad input", () => {
    const n = at("2026-03-09T18:00:00Z");
    assert.equal((watches([at("2026-03-08T18:00:00Z"), at("2026-03-09T01:00:00Z"), at("2026-03-09T05:00:00Z"), at("2026-03-07T18:00:00Z")], { tz, now: n }) as any).days, 3);
    assert.equal(watches([1], { tz: "Not/AZone", now }).state, "not_known");
    assert.equal(watches("x", { tz, now }).state, "not_known");
    assert.equal(watches([], { tz, now: NaN }).state, "not_known");
    assert.equal((watches([NaN, "x", Infinity] as any, { tz, now }) as any).days, 0);
  });
});

describe("flags", () => {
  const p = "https://github.com/o/r/pull/1";
  test("at most three, each with proof, none without", () => {
    const xs = [f("a", "live", H, { proof: p, title: "A" }), f("b", "live", 2 * H, { proof: p }), f("c", "fixed", 3 * H, { proof: p }), f("d", "seen", 4 * H, { proof: p }), f("e", "live", 5 * H), f("g", "live", H, { proof: "http://x" }), f("h", "live", H, { proof: "https://u:p@x.com" }), f("i", "live", H, { proof: "javascript:alert(1)" })];
    const out = flags(xs, NOW)!;
    assert.equal(out.length, 3); assert.ok(out.every((x) => x.proof === p)); assert.deepEqual(out.map((x) => x.id), ["a", "b", "c"]);
    assert.equal(flags([f("e", "live", H)], NOW)!.length, 0);
  });
  test("rolled back, old, taps and unreadable input give no flag; unreadable is not an empty list", () => {
    assert.equal(flags([f("a", "live", H, { proof: p }), f("r", "rollback", 0, { of: "a" })], NOW)!.length, 0);
    assert.equal(flags([f("a", "live", 8 * DAY, { proof: p })], NOW)!.length, 0);
    assert.equal(flags([f("a", "tap", H, { proof: p })], NOW)!.length, 0);
    assert.equal(flags(undefined, NOW), null); assert.deepEqual(flags([], NOW), []);
    assert.equal(flags([f("a", "live", H, { proof: p, title: "x‮\n" + "y".repeat(500) })], NOW)![0]!.title.length <= 80, true);
  });
});
