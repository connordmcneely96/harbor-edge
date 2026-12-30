// A save counts only when it reads back the same (runway 176).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { saveAndCheck, sameMeaning, sayResult } from "../src/read-back.ts";

describe("sameMeaning", () => {
  test("key order and number format don't matter", () => {
    assert.ok(sameMeaning({ a: 1, b: { c: 2, d: [1, 2] } }, { b: { d: [1, 2], c: 2 }, a: 1.0 }));
    assert.ok(sameMeaning(JSON.parse('{"n":1e0}'), { n: 1 }));
  });
  test("a missing field, an extra one or a different list order does", () => {
    assert.ok(!sameMeaning({ a: 1, b: 2 }, { a: 1 }));
    assert.ok(!sameMeaning({ a: 1 }, { a: 1, b: 2 }));
    assert.ok(!sameMeaning([1, 2], [2, 1]));
    assert.ok(!sameMeaning({ a: null }, {}));
  });
  test("empty input, odd names, NaN", () => {
    assert.ok(sameMeaning({}, {}));
    assert.ok(sameMeaning([], []));
    assert.ok(!sameMeaning({}, []));
    assert.ok(sameMeaning({ "é\u0000 ☃ __proto__": 1 }, { "é\u0000 ☃ __proto__": 1 }));
    assert.ok(sameMeaning(NaN, NaN));
    assert.ok(!sameMeaning("1", 1));
  });
  test("a value that can't be stored counts as missing", () => assert.ok(sameMeaning({ a: 1, b: undefined }, { a: 1 })));
});

describe("saveAndCheck", () => {
  test("a normal save is saved, and the write runs once", async () => {
    let store: unknown, writes = 0;
    const want = { on: true, from: 22, to: 7 };
    const r = await saveAndCheck(() => { writes++; store = JSON.parse(JSON.stringify(want)); }, () => store as typeof want, (f) => sameMeaning(f, want));
    assert.deepEqual(r, { state: "saved" });
    assert.equal(sayResult(r, "x"), null);
    assert.equal(writes, 1);
  });
  test("a silently dropped write is not saved, and says so in words", async () => {
    let next = false;
    const r = await saveAndCheck(() => {}, () => undefined, () => true);
    assert.deepEqual(r, { state: "not saved", why: "dropped" });
    const s = sayResult(r, "that approval")!;
    assert.equal(s.ok, false);
    assert.match(s.text, /not saved/);
    if (s.ok) next = true; // the caller only goes on when null
    assert.equal(next, false);
  });
  test("a write that is dropped over an older value is not saved", async () => {
    const r = await saveAndCheck(() => {}, () => ({ v: 1 }), (f) => sameMeaning(f, { v: 2 }), { before: { v: 1 } });
    assert.equal(r.state, "not saved");
    assert.equal((r as { why: string }).why, "dropped");
  });
  test("a read that fails or hangs is could not check", async () => {
    const a = await saveAndCheck(() => {}, () => { throw new Error("db down"); }, () => true);
    assert.equal(a.state, "could not check");
    const b = await saveAndCheck(() => {}, () => new Promise<number>(() => {}), () => true, { readMs: 20 });
    assert.equal(b.state, "could not check");
    assert.match(sayResult(b, "x")!.text, /couldn't check/);
  });
  test("a write that throws is not saved and the read never runs", async () => {
    let read = 0;
    const r = await saveAndCheck(() => { throw new Error("no"); }, () => { read++; return 1; }, () => true);
    assert.deepEqual(r, { state: "not saved", why: "write failed" });
    assert.equal(read, 0);
  });
  test("another person's newer value is reported as theirs, and not overwritten", async () => {
    let store = { v: 1 }, writes = 0;
    const r = await saveAndCheck(() => { writes++; store = { v: 3 }; }, () => store, (f) => sameMeaning(f, { v: 2 }), { before: { v: 1 } });
    assert.equal(r.state, "not saved");
    assert.equal((r as { why: string }).why, "theirs");
    assert.deepEqual(store, { v: 3 });
    assert.equal(writes, 1);
    assert.equal(sayResult(r, "the setting")!.status, 409);
  });
  test("the comparison throwing is could not check", async () => {
    assert.equal((await saveAndCheck(() => {}, () => 1, () => { throw new Error("x"); })).state, "could not check");
  });
  test("two saves at once each read back their own", async () => {
    const store = new Map<string, unknown>();
    const save = (k: string, v: unknown) => saveAndCheck(async () => { await Promise.resolve(); store.set(k, v); }, () => store.get(k), (f) => sameMeaning(f, v));
    const rs = await Promise.all([save("a", { n: 1 }), save("b", { n: 2 })]);
    assert.deepEqual(rs, [{ state: "saved" }, { state: "saved" }]);
  });
});
