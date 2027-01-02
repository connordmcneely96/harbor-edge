// Runway 41: plain orders share a batch of builders, so nobody hands them out by hand.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deal, type DealOrder, type DealBuilder, type DealResult } from "../src/batch-deal.ts";

const o = (id: number, files: string[], changesExisting = false, size: 1 | 2 | 3 = 1): DealOrder => ({ id, files, changesExisting, size });
const b = (name: string, takes: number, opts: { newFilesOnly?: boolean; away?: boolean } = {}): DealBuilder => ({ name, takes, newFilesOnly: opts.newFilesOnly ?? false, away: opts.away ?? false });

const ok = (r: DealResult) => {
  if (r.ok !== true) throw new Error("expected ok");
  return r;
};
const err = (r: DealResult): string => {
  if (r.ok !== false) throw new Error("expected error");
  return r.error;
};

describe("deal", () => {
  test("rejects a duplicate order id", () => {
    assert.equal(err(deal([o(1, []), o(1, [])], [])), "duplicate order id 1");
  });
  test("rejects an order size that is not 1, 2 or 3", () => {
    assert.equal(err(deal([o(1, [], false, 4 as never)], [])), "order 1 has size 4");
  });
  test("rejects a duplicate builder name", () => {
    assert.equal(err(deal([], [b("A", 1), b("A", 1)])), "duplicate builder name A");
  });
  test("rejects a takes that is not a whole number from 0 up", () => {
    assert.equal(err(deal([], [b("A", -1)])), "builder A has takes -1");
    assert.equal(err(deal([], [b("A", 1.5)])), "builder A has takes 1.5");
  });
  test("never changes the arrays and objects passed in", () => {
    const os = [o(1, ["a"]), o(2, ["b"], false, 2)];
    const bs = [b("A", 2)];
    const before = JSON.stringify([os, bs]);
    deal(os, bs);
    assert.equal(JSON.stringify([os, bs]), before);
  });
  test("deals the biggest size first, then the lower id", () => {
    assert.deepEqual(ok(deal([o(1, []), o(2, [], false, 2)], [b("A", 1)])), {
      ok: true,
      given: [{ name: "A", orders: [2] }],
      left: [{ id: 1, why: "every builder is full" }],
    });
    assert.deepEqual(ok(deal([o(2, []), o(1, [])], [b("A", 1)])), {
      ok: true,
      given: [{ name: "A", orders: [1] }],
      left: [{ id: 2, why: "every builder is full" }],
    });
  });
  test("a builder that is away may not take an order", () => {
    assert.deepEqual(ok(deal([o(1, [])], [b("A", 2, { away: true }), b("B", 1)])), {
      ok: true,
      given: [{ name: "A", orders: [] }, { name: "B", orders: [1] }],
      left: [],
    });
    assert.deepEqual(ok(deal([o(1, [])], [b("A", 2, { away: true })])), {
      ok: true,
      given: [{ name: "A", orders: [] }],
      left: [{ id: 1, why: "no builder is here" }],
    });
  });
  test("a new files only builder may not take an order that changes existing files", () => {
    assert.deepEqual(ok(deal([o(1, ["a"], true)], [b("A", 1, { newFilesOnly: true })])), {
      ok: true,
      given: [{ name: "A", orders: [] }],
      left: [{ id: 1, why: "only builders of new files have room" }],
    });
    assert.deepEqual(ok(deal([o(1, ["a"])], [b("A", 1, { newFilesOnly: true })])), {
      ok: true,
      given: [{ name: "A", orders: [1] }],
      left: [],
    });
  });
  test("gives the order to the builder with the smallest total size, then fewer orders, then list order", () => {
    assert.deepEqual(ok(deal([o(1, []), o(2, []), o(3, [])], [b("A", 3), b("B", 3)])), {
      ok: true,
      given: [{ name: "A", orders: [1, 3] }, { name: "B", orders: [2] }],
      left: [],
    });
    assert.deepEqual(ok(deal([o(1, [], false, 2), o(2, []), o(3, []), o(4, [])], [b("A", 5), b("B", 5)])), {
      ok: true,
      given: [{ name: "A", orders: [1, 4] }, { name: "B", orders: [2, 3] }],
      left: [],
    });
  });
  test("two orders that name the same file go to the same builder", () => {
    assert.deepEqual(ok(deal([o(1, ["a"]), o(2, ["a"])], [b("A", 2)])), {
      ok: true,
      given: [{ name: "A", orders: [1, 2] }],
      left: [],
    });
  });
  test("an order whose files are held by two different builders is left", () => {
    assert.deepEqual(ok(deal([o(1, ["a"]), o(2, ["b"]), o(3, ["a", "b"])], [b("A", 2), b("B", 2)])), {
      ok: true,
      given: [{ name: "A", orders: [1] }, { name: "B", orders: [2] }],
      left: [{ id: 3, why: "shares a file with #1" }],
    });
  });
  test("an order the file holder may not take is left", () => {
    assert.deepEqual(ok(deal([o(1, ["a"]), o(2, ["a"])], [b("A", 1)])), {
      ok: true,
      given: [{ name: "A", orders: [1] }],
      left: [{ id: 2, why: "shares a file with #1" }],
    });
  });
  test("a takes of 0 leaves every order left", () => {
    assert.deepEqual(ok(deal([o(1, [])], [b("A", 0)])), {
      ok: true,
      given: [{ name: "A", orders: [] }],
      left: [{ id: 1, why: "every builder is full" }],
    });
  });
  test("no orders and no builders are fine", () => {
    assert.deepEqual(ok(deal([], [b("A", 1)])), { ok: true, given: [{ name: "A", orders: [] }], left: [] });
    assert.deepEqual(ok(deal([], [])), { ok: true, given: [], left: [] });
  });
  test("a file named by three orders goes to one builder while it may take them", () => {
    assert.deepEqual(ok(deal([o(1, ["a"]), o(2, ["a"]), o(3, ["a"])], [b("A", 3)])), {
      ok: true,
      given: [{ name: "A", orders: [1, 2, 3] }],
      left: [],
    });
    assert.deepEqual(ok(deal([o(1, ["a"]), o(2, ["a"]), o(3, ["a"])], [b("A", 2)])), {
      ok: true,
      given: [{ name: "A", orders: [1, 2] }],
      left: [{ id: 3, why: "shares a file with #1" }],
    });
  });
  test("a left order holds no files", () => {
    assert.deepEqual(ok(deal([o(1, ["a"]), o(2, ["a"])], [])), {
      ok: true,
      given: [],
      left: [{ id: 1, why: "no builder is here" }, { id: 2, why: "shares a file with #1" }],
    });
  });
  test("the orders of a builder are listed from low to high, and left is by id from low to high", () => {
    assert.deepEqual(ok(deal([o(5, [], false, 2), o(2, [])], [b("A", 2)])), {
      ok: true,
      given: [{ name: "A", orders: [2, 5] }],
      left: [],
    });
    assert.deepEqual(ok(deal([o(9, [], false, 3), o(2, [])], [b("A", 0)])), {
      ok: true,
      given: [{ name: "A", orders: [] }],
      left: [{ id: 2, why: "every builder is full" }, { id: 9, why: "every builder is full" }],
    });
  });
});
