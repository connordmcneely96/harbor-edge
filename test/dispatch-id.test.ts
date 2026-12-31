// One number per start (src/dispatch-id.ts, runway 144 part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  applyEvent, check, mayRetry, newDispatch, startOnce, step, type DispatchRecord,
} from "../src/dispatch-id.ts";

const T = 1_000_000;
const rules = { slowMs: 1000, hungMs: 5000 };
const rnd = () => 0.5;
const mk = (task = "t1", at = T) => newDispatch(task, "grok", at, rnd);
const sent = (r: DispatchRecord, at = T) => step(r, { type: "sent", at });
const lost = (r: DispatchRecord, at = T + 9000) => step(r, { type: "lost", at });

describe("newDispatch", () => {
  test("id is safe in a title and a branch name", () => {
    for (const name of ["a b/c", "../../x", "名前 🚀", "A".repeat(500), "  x ", "a\nb;rm -rf"]) {
      const r = newDispatch(name, name, T, rnd);
      assert.match(r.id, /^d(-[a-z0-9]+)+$/);
      assert.ok(r.id.length < 80);
      assert.equal(r.task, name);
    }
  });
  test("empty input and a bad random are refused, not invented", () => {
    assert.throws(() => newDispatch("", "grok", T, rnd), RangeError);
    assert.throws(() => newDispatch("  ", "grok", T, rnd), RangeError);
    assert.throws(() => newDispatch("t", "", T, rnd), RangeError);
    assert.throws(() => newDispatch("t", "g", NaN, rnd), RangeError);
    for (const bad of [-0.1, 1, NaN, Infinity]) assert.throws(() => newDispatch("t", "g", T, () => bad), RangeError);
  });
  test("different random gives a different id", () => {
    assert.notEqual(newDispatch("t", "g", T, () => 0.1).id, newDispatch("t", "g", T, () => 0.2).id);
  });
});

describe("step", () => {
  test("moves forward only", () => {
    let r = sent(mk());
    r = step(r, { type: "heard", at: T + 10 });
    assert.equal(r.state, "heard");
    assert.equal(sent(r, T + 20).state, "heard");
    const f = step(r, { type: "finished", at: T + 30 });
    assert.equal(f.state, "finished");
    assert.equal(step(f, { type: "heard", at: T + 40 }), f);
    assert.equal(lost(f).state, "finished");
  });
  test("a late answer from a lost start is kept as late, not a second result", () => {
    const l = lost(sent(mk()));
    const a = step(l, { type: "finished", at: T + 20000 });
    assert.equal(a.state, "lost");
    assert.deepEqual(a.late, { kind: "finished", at: T + 20000 });
    assert.equal(a.endedAt, l.endedAt);
    const again = step(a, { type: "finished", at: T + 30000 });
    assert.deepEqual(again.late, a.late);
  });
  test("late heard then late finished upgrades; never downgrades", () => {
    const h = step(lost(mk()), { type: "heard", at: 5 });
    assert.equal(h.late?.kind, "heard");
    const f = step(h, { type: "finished", at: 6 });
    assert.equal(f.late?.kind, "finished");
    assert.equal(step(f, { type: "heard", at: 7 }).late?.kind, "finished");
  });
  test("two events at the same instant", () => {
    const r = sent(mk());
    const a = step(step(r, { type: "finished", at: T + 5 }), { type: "lost", at: T + 5 });
    assert.equal(a.state, "finished");
    const b = step(step(r, { type: "lost", at: T + 5 }), { type: "finished", at: T + 5 });
    assert.equal(b.state, "lost");
    assert.equal(b.late?.kind, "finished");
  });
  test("an old word does not move the last word back", () => {
    const r = step(step(mk(), { type: "heard", at: T + 100 }), { type: "heard", at: T + 50 });
    assert.equal(r.lastWordAt, T + 100);
  });
  test("malformed events throw", () => {
    assert.throws(() => step(mk(), { type: "heard", at: NaN }), TypeError);
    assert.throws(() => step(mk(), { type: "nope" as never, at: 1 }), TypeError);
    assert.throws(() => step(mk(), null as never), TypeError);
  });
  test("a restart in the middle: the record survives JSON", () => {
    const r = JSON.parse(JSON.stringify(sent(mk()))) as DispatchRecord;
    assert.equal(step(r, { type: "heard", at: T + 1 }).state, "heard");
  });
  test("an id that is not on record is said so", () => {
    const rs = [mk()];
    assert.equal(applyEvent(rs, "d-nope", { type: "heard", at: 1 }).matched, false);
    const ok = applyEvent(rs, rs[0].id, { type: "sent", at: 1 });
    assert.equal(ok.matched, true);
    assert.equal(ok.records[0].state, "sent");
    assert.equal(rs[0].state, "planned");
    assert.equal(applyEvent([], "x", { type: "sent", at: 1 }).matched, false);
  });
});

describe("check", () => {
  const r = sent(mk());
  test("limits are strict: exactly at the limit is not past it", () => {
    assert.equal(check(r, T + 1000, rules).status, "fine");
    assert.equal(check(r, T + 1001, rules).status, "slow");
    assert.equal(check(r, T + 5000, rules, "none").status, "slow");
    assert.equal(check(r, T + 5001, rules, "none").status, "hung");
  });
  test("hung needs silence AND no open run", () => {
    const c = check(r, T + 9999, rules, "open");
    assert.equal(c.status, "slow");
    assert.equal(c.sinceMs, 9999);
  });
  test("could not look is its own answer and never hung", () => {
    for (const look of [undefined, "unreadable"] as const) {
      const c = check(r, T + 9999, rules, look);
      assert.equal(c.status, "could-not-look");
      assert.equal(c.sinceMs, 9999);
    }
  });
  test("a clock that jumps back hangs nothing, and is not 0", () => {
    const c = check(r, T - 10_000_000, rules, "none");
    assert.equal(c.status, "fine");
    assert.equal(c.sinceMs, null);
  });
  test("a word resets the silence", () => {
    const h = step(r, { type: "heard", at: T + 9000 });
    assert.equal(check(h, T + 9500, rules, "none").status, "fine");
  });
  test("bad time or rules could not be looked at", () => {
    assert.equal(check(r, NaN, rules).status, "could-not-look");
    assert.equal(check(r, T, { slowMs: 5, hungMs: 5 }).status, "could-not-look");
    assert.equal(check(r, T, { slowMs: NaN, hungMs: 5 }).status, "could-not-look");
  });
  test("ended starts are closed, not fine", () => {
    assert.equal(check(lost(r), T + 99999, rules, "none").status, "closed");
  });
});

describe("mayRetry and startOnce", () => {
  test("two starts at once make one", () => {
    const a = startOnce([], "t1", "grok", T, rnd);
    const b = startOnce(a.records, "t1", "grok", T, rnd);
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    assert.equal(b.records.length, 1);
    assert.equal(b.record?.id, a.record?.id);
  });
  test("a retry after lost is allowed once; the third start is refused", () => {
    const first = lost(sent(mk()));
    const s2 = startOnce([first], "t1", "grok", T + 1, rnd);
    assert.equal(s2.created, true);
    assert.notEqual(s2.record?.id, first.id, "same random must not repeat an id");
    const second = lost(sent(s2.record!), T + 20000);
    assert.deepEqual(mayRetry([first, second], "t1"), { ok: false, reason: "limit" });
    const s3 = startOnce([first, second], "t1", "grok", T + 3, rnd);
    assert.equal(s3.created, false);
    assert.equal(s3.reason, "limit");
    assert.equal(s3.records.length, 2);
  });
  test("a builder that answers after it was called lost does not double the work", () => {
    const l = lost(sent(mk()));
    assert.deepEqual(mayRetry([l], "t1"), { ok: true });
    const late = step(l, { type: "finished", at: T + 20000 });
    assert.deepEqual(mayRetry([late], "t1"), { ok: false, reason: "late-answer-finished" });
    const heard = step(l, { type: "heard", at: T + 20000 });
    assert.deepEqual(mayRetry([heard], "t1"), { ok: false, reason: "late-answer-heard" });
    assert.equal(startOnce([heard], "t1", "grok", T, rnd).created, false);
  });
  test("could not look never starts a retry", () => {
    const r = sent(mk());
    assert.equal(check(r, T + 99999, rules).status, "could-not-look");
    assert.deepEqual(mayRetry([r], "t1"), { ok: false, reason: "still-running" });
  });
  test("three different no's: unreadable, no task, not on record", () => {
    assert.deepEqual(mayRetry(null as never, "t1"), { ok: false, reason: "unreadable-records" });
    assert.deepEqual(mayRetry([null as never], "t1"), { ok: false, reason: "unreadable-records" });
    assert.deepEqual(mayRetry([], "t1"), { ok: false, reason: "not-on-record" });
    assert.deepEqual(mayRetry([mk("other")], ""), { ok: false, reason: "no-task" });
  });
  test("finished is not retried; other tasks do not interfere", () => {
    const f = step(sent(mk()), { type: "finished", at: T + 5 });
    assert.deepEqual(mayRetry([f], "t1"), { ok: false, reason: "last-not-lost" });
    assert.deepEqual(mayRetry([lost(mk("t2")), mk("t1")], "t2"), { ok: true });
  });
  test("odd task names match exactly", () => {
    const l = lost(mk("名前 🚀"));
    assert.deepEqual(mayRetry([l], "名前 🚀"), { ok: true });
    assert.equal(mayRetry([l], "名前").ok, false);
  });
  test("a clock that jumps back does not reorder starts", () => {
    const first = lost(mk("t1", T + 100000), T + 100001);
    const second = lost(newDispatch("t1", "grok", T, rnd, 2), T + 5);
    assert.deepEqual(mayRetry([first, second], "t1"), { ok: false, reason: "limit" });
  });
});
