// Runway 157, part 1: shadow mode. Pure code; every check here can fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { capped, compare, mayGoLive, shadow } from "../src/shadow-mode.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 12);
const rule = { minCases: 10, minShare: 0.9 };
/** n agreeing cases spread over `days` days. */
const agreeing = (n: number, days: number, from = 0) =>
  Array.from({ length: n }, (_, i) => shadow("h", "yes", "yes", { id: `c${from + i}`, at: T0 + (i % days) * DAY }));

test("nine of ten agreed with one serious disagreement is no", () => {
  const rs = [...agreeing(9, 5), shadow("h", "yes", "no", { id: "x", at: T0, serious: true })];
  const a = mayGoLive(rs, rule);
  assert.equal(a.ok, false);
  assert.ok(a.missing.some((m) => /serious/.test(m)));
  assert.equal(a.agreed, 9);
});

test("the same nine of ten, not serious, is yes; the share edge holds", () => {
  const rs = [...agreeing(9, 5), shadow("h", "yes", "no", { id: "x", at: T0 })];
  assert.equal(mayGoLive(rs, rule).ok, true);
  assert.equal(mayGoLive(rs, { minCases: 10, minShare: 0.91 }).ok, false);
});

test("50 cases in one day is no; four days is no; five is yes", () => {
  const one = mayGoLive(agreeing(50, 1), rule);
  assert.equal(one.ok, false);
  assert.equal(one.days, 1);
  assert.equal(mayGoLive(agreeing(50, 4), rule).ok, false);
  assert.equal(mayGoLive(agreeing(50, 5), rule).ok, true);
  assert.equal(mayGoLive(agreeing(50, 5), { ...rule, minDays: 1 }).ok, true, "a rule may not ask for fewer than five");
  assert.equal(mayGoLive(agreeing(50, 4), { ...rule, minDays: 1 }).ok, false);
});

test("a missing answer is not agreement", () => {
  const c = compare([shadow("h", "yes", null), shadow("h", null, "yes"), shadow("h", "yes", ""), shadow("h", "yes", "yes")]);
  assert.equal(c.agreed.length, 1);
  assert.equal(c.pending.length, 3);
  assert.equal(c.disagreed.length, 0);
  const rs = [...agreeing(5, 5), ...Array.from({ length: 20 }, (_, i) => shadow("h", "yes", null, { id: `p${i}`, at: T0 + i * DAY }))];
  const a = mayGoLive(rs, rule);
  assert.equal(a.ok, false);
  assert.equal(a.cases, 5);
});

test("a disagreement carries its pair", () => {
  const c = compare([shadow("h", "merge", "close", { id: "7" })]);
  assert.deepEqual([c.disagreed[0]!.intended, c.disagreed[0]!.actual], ["merge", "close"]);
});

test("empty and unreadable input: no, with what is missing, and never 0 cases from junk", () => {
  const e = mayGoLive([], rule);
  assert.equal(e.ok, false);
  assert.ok(e.missing.length >= 3);
  assert.deepEqual(compare([]), { agreed: [], disagreed: [], pending: [], unreadable: 0 });
  const j = compare([null, 5, { name: 1 }, shadow("h", "a", "a")]);
  assert.equal(j.unreadable, 3);
  assert.equal(j.agreed.length, 1);
  assert.ok(mayGoLive([...agreeing(50, 5), null], rule).missing.some((m) => /could not be read/.test(m)));
  assert.equal(mayGoLive("nope", rule).ok, false);
  assert.ok(mayGoLive("nope", rule).missing[0]!.includes("could not be read"));
});

test("a rule that cannot be read is no", () => {
  for (const bad of [{ minCases: NaN, minShare: 0.9 }, { minCases: 1, minShare: 2 }, { minCases: -1, minShare: 0.5 }, undefined as never]) {
    assert.equal(mayGoLive(agreeing(50, 5), bad).ok, false);
  }
});

test("two events at once for one item are one case, and a conflict stands", () => {
  const a = shadow("h", "yes", "yes", { id: "1", at: T0 });
  const b = shadow("h", "yes", "no", { id: "1", at: T0, serious: true });
  const c = compare([a, a, a]);
  assert.equal(c.agreed.length, 1);
  const d = compare([a, b]);
  assert.equal(d.disagreed.length, 1);
  assert.equal(d.agreed.length, 0);
  assert.equal(d.disagreed[0]!.record.serious, true);
  assert.equal(compare([shadow("h", "yes", null, { id: "1" }), a]).agreed.length, 1);
});

test("days: the clock at midnight, a bad time, and UTC", () => {
  const mid = Date.UTC(2026, 11, 1, 23, 59, 59, 999);
  const mk = (ats: (number | null)[]) => ats.map((at, i) => shadow("h", "y", "y", { id: `d${i}`, at }));
  assert.equal(mayGoLive(mk([mid, mid + 1, T0 + 2 * DAY, T0 + 3 * DAY, T0 + 4 * DAY]), { minCases: 1, minShare: 1 }).days, 5);
  assert.equal(mayGoLive(mk([mid, mid, mid, mid, mid]), { minCases: 1, minShare: 1 }).days, 1);
  const bad = mayGoLive(mk([NaN, Infinity, null, T0, T0 + DAY]), { minCases: 1, minShare: 1 });
  assert.equal(bad.days, 2, "a time that is not a time is not a day");
  assert.equal(shadow("h", "y", "y", { at: 8.64e15 + 1 }).at, null);
});

test("the cap: the call after the limit is refused, the edge is exact", () => {
  assert.equal(capped(0, 3).allowed, true);
  assert.equal(capped(2, 3).allowed, true);
  const at = capped(3, 3);
  assert.equal(at.allowed, false);
  assert.equal(at.why, "at-limit");
  assert.match(at.text, /stopped/);
  assert.equal(capped(9, 3).allowed, false);
  assert.equal(capped(0, 0).allowed, false);
});

test("the cap: unreadable is refused and is not the same as at the limit or zero", () => {
  for (const [c, l] of [[NaN, 3], [1, NaN], [-1, 3], [1.5, 3], [1, undefined as never], [undefined as never, 3], [1, Infinity]] as [number, number][]) {
    const r = capped(c, l);
    assert.equal(r.allowed, false);
    assert.equal(r.why, "unreadable");
  }
  assert.equal(capped(NaN, 3).calls, null);
});

test("a record holds short outcomes: no message text, no keys, odd names are cleaned", () => {
  const long = "x ".repeat(500);
  const r = shadow("na\u0000me\n\u202e<b>🙂", long, "token ghp_abcdefghijklmnopqrstuvwxyz0123456789", { id: "id\r\n1" });
  assert.ok(r.intended!.length <= 64);
  assert.ok(!r.actual!.includes("ghp_"));
  assert.ok(!/[\u0000-\u001f]/.test(r.name + r.id!));
  assert.equal(r.id, "id 1");
  assert.equal(shadow("", "a", "a").name, "");
  assert.equal(compare([shadow("h", "  YES ", "yes")]).agreed.length, 1);
  assert.equal(shadow("h", "   ", "a").intended, null, "blank is no answer");
});
