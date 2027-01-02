// Runway 41: a batch of orders shared between builders.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deal, type DealBuilder, type DealOrder } from "../src/batch-deal.ts";

const order = (id: number, files: string[], o: Partial<DealOrder> = {}): DealOrder => ({ id, files, changesExisting: false, size: 1, ...o });
const builder = (name: string, o: Partial<DealBuilder> = {}): DealBuilder => ({ name, takes: 1, newFilesOnly: false, away: false, ...o });

describe("deal", () => {
  test("rule 1: biggest size first, then the lower id", () => {
    // Input order is 1, 5, 3: size 2 comes before size 1, and id 3 before id 5.
    const r = deal([order(1, ["a"], { size: 1 }), order(5, ["b"], { size: 2 }), order(3, ["c"], { size: 2 })], [builder("A", { takes: 2 }), builder("B", { takes: 1 })]);
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [1, 3] }, { name: "B", orders: [5] }], left: [] });
  });

  test("rule 2: a builder may take it only when it is here, has room, and takes new files or the order changes none", () => {
    const r = deal(
      [order(1, ["a"], { size: 3, changesExisting: true }), order(2, ["b"], { size: 2 }), order(3, ["c"], { size: 1 })],
      [builder("off", { away: true, takes: 3 }), builder("new", { newFilesOnly: true, takes: 3 }), builder("here", { takes: 1 })],
    );
    // "off" is away; "new" has room but refuses the order that changes existing files, and takes the two that do not.
    assert.deepEqual(r, { ok: true, given: [{ name: "off", orders: [] }, { name: "new", orders: [2, 3] }, { name: "here", orders: [1] }], left: [] });
  });

  test("rule 3: the smallest total gets it, then fewer orders, then the one first in the list", () => {
    const r = deal(
      [order(1, ["a"], { size: 3 }), order(4, ["b"], { size: 2 }), order(2, ["c"], { size: 1 }), order(3, ["d"], { size: 1 }), order(5, ["e"], { size: 1 })],
      [builder("A", { takes: 3 }), builder("B", { takes: 3 })],
    );
    // id1: both empty, so the first in the list. id3: totals 3-3, so the one with fewer orders (A).
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [1, 3] }, { name: "B", orders: [2, 4, 5] }], left: [] });
  });

  test("rule 4: a shared file follows the one builder that holds it, even past a smaller total", () => {
    const r = deal([order(1, ["x"], { size: 3 }), order(2, ["x", "y"], { size: 2 }), order(3, ["y"], { size: 1 })], [builder("A", { takes: 3 }), builder("B", { takes: 3 })]);
    // B is emptier when id2 is dealt, but only A holds x; id3 then follows y into A.
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [1, 2, 3] }, { name: "B", orders: [] }], left: [] });
  });

  test("rule 4: files held by two different builders, or by one that may not take it, leave the order", () => {
    const two = deal([order(1, ["x"], { size: 3 }), order(2, ["y"], { size: 2 }), order(3, ["x", "y"], { size: 1 })], [builder("A", { takes: 2 }), builder("B", { takes: 2 })]);
    assert.deepEqual(two, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [2] }], left: [{ id: 3, why: "shares a file with #1" }] });
    const full = deal([order(1, ["x"], { size: 3 }), order(2, ["x"], { size: 2, changesExisting: true })], [builder("A", { takes: 1 }), builder("B", { takes: 2, newFilesOnly: true })]);
    // B has room, but only A may get id2, and A is full.
    assert.deepEqual(full, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [] }], left: [{ id: 2, why: "shares a file with #1" }] });
  });

  test("rule 5: shares a file with #N, N the lowest id of the dealt orders it shares a file with", () => {
    const r = deal([order(5, ["x"], { size: 3 }), order(9, ["x"], { size: 2 })], [builder("A", { takes: 1 })]);
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [5] }], left: [{ id: 9, why: "shares a file with #5" }] });
    const both = deal([order(4, ["x"], { size: 3 }), order(7, ["y"], { size: 2 }), order(9, ["x", "y"], { size: 1 })], [builder("A", { takes: 2 }), builder("B", { takes: 2 })]);
    // Shares with #4 and #7: the lower id is named, even though the two hold different builders.
    assert.deepEqual(both.left, [{ id: 9, why: "shares a file with #4" }]);
  });

  test("rule 5: no builder is here", () => {
    assert.deepEqual(deal([order(1, ["a"])], []), { ok: true, given: [], left: [{ id: 1, why: "no builder is here" }] });
    const away = deal([order(1, ["a"]), order(2, ["b"])], [builder("A", { away: true }), builder("B", { away: true, takes: 3 })]);
    assert.deepEqual(away, { ok: true, given: [{ name: "A", orders: [] }, { name: "B", orders: [] }], left: [{ id: 1, why: "no builder is here" }, { id: 2, why: "no builder is here" }] });
  });

  test("rule 5: only builders of new files have room", () => {
    const r = deal([order(1, ["a"], { changesExisting: true })], [builder("new", { newFilesOnly: true, takes: 2 }), builder("gone", { away: true, takes: 2 })]);
    assert.deepEqual(r, { ok: true, given: [{ name: "new", orders: [] }, { name: "gone", orders: [] }], left: [{ id: 1, why: "only builders of new files have room" }] });
  });

  test("rule 5: every builder is full", () => {
    // B has room but is away, so no builder that is here has room.
    const r = deal([order(1, ["a"], { size: 2 }), order(2, ["b"])], [builder("A", { takes: 1 }), builder("B", { away: true, takes: 5 })]);
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [] }], left: [{ id: 2, why: "every builder is full" }] });
  });

  test("rule 6: an order that was left holds no files", () => {
    const r = deal(
      [order(1, ["x"], { size: 3, changesExisting: true }), order(2, ["y"], { size: 2, changesExisting: true }), order(3, ["y"], { size: 1 })],
      [builder("A", { takes: 1 }), builder("B", { takes: 1, newFilesOnly: true })],
    );
    // id2 is left, so id3 is free to take y to B; if id2 held y, id3 would be stuck with it.
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [3] }], left: [{ id: 2, why: "only builders of new files have room" }] });
  });

  test("rule 7: every builder named in list order, away ones with []; orders and left both low to high", () => {
    const r = deal(
      [order(6, ["x"], { size: 3 }), order(4, ["y"], { size: 3 }), order(9, ["x"], { size: 2 }), order(2, ["y"], { size: 1 }), order(5, ["z"], { size: 1 })],
      [builder("off", { away: true, takes: 3 }), builder("A", { takes: 2 }), builder("B", { takes: 1 })],
    );
    // A is dealt 4 then 2 and shows [2, 4]; left is dealt 9 then 5 and shows [5, 9].
    assert.deepEqual(r, {
      ok: true,
      given: [{ name: "off", orders: [] }, { name: "A", orders: [2, 4] }, { name: "B", orders: [6] }],
      left: [{ id: 5, why: "every builder is full" }, { id: 9, why: "shares a file with #6" }],
    });
  });

  test("rule 8: a wrong id, name, takes or size is one plain sentence naming it", () => {
    assert.deepEqual(deal([order(3, ["a"]), order(3, ["b"])], []), { ok: false, error: "two orders have id 3" });
    assert.deepEqual(deal([], [builder("Ann"), builder("Ann")]), { ok: false, error: "two builders are named Ann" });
    for (const takes of [1.5, -1, NaN, "2" as never]) {
      const r = deal([], [builder("Ann", { takes })]);
      assert.deepEqual(r, { ok: false, error: "builder Ann has a takes that is not a whole number from 0 up" });
    }
    for (const size of [0, 4, 1.5, "2" as never]) {
      const r = deal([order(7, ["a"], { size: size as DealOrder["size"] })], []);
      assert.deepEqual(r, { ok: false, error: "order 7 has a size other than 1, 2 or 3" });
    }
  });

  test("rule 9: the arrays and objects passed in are never changed", () => {
    const orders = [order(9, ["a"], { size: 1 }), order(1, ["b", "c"], { size: 3, changesExisting: true })];
    const builders = [builder("A", { takes: 2 }), builder("B", { away: true })];
    const ordersCopy = JSON.parse(JSON.stringify(orders)), buildersCopy = JSON.parse(JSON.stringify(builders));
    deal(orders, builders);
    assert.deepEqual(orders, ordersCopy);
    assert.deepEqual(builders, buildersCopy);
  });
});

describe("checks", () => {
  test("no orders: every builder stands with an empty list", () => {
    assert.deepEqual(deal([], [builder("A"), builder("B", { away: true })]), { ok: true, given: [{ name: "A", orders: [] }, { name: "B", orders: [] }], left: [] });
  });

  test("no builders: every order is left, saying so", () => {
    assert.deepEqual(deal([order(1, ["a"]), order(2, ["b"])], []), { ok: true, given: [], left: [{ id: 1, why: "no builder is here" }, { id: 2, why: "no builder is here" }] });
  });

  test("takes: 0 never takes anything", () => {
    assert.deepEqual(deal([order(1, ["a"])], [builder("A", { takes: 0 })]), { ok: true, given: [{ name: "A", orders: [] }], left: [{ id: 1, why: "every builder is full" }] });
  });

  test("a file named by three orders goes down one chain", () => {
    const room = deal([order(1, ["f"], { size: 3 }), order(2, ["f"], { size: 2 }), order(3, ["f"], { size: 1 })], [builder("A", { takes: 3 }), builder("B", { takes: 3 })]);
    assert.deepEqual(room, { ok: true, given: [{ name: "A", orders: [1, 2, 3] }, { name: "B", orders: [] }], left: [] });
    const tight = deal([order(1, ["f"], { size: 3 }), order(2, ["f"], { size: 2 }), order(3, ["f"], { size: 1 })], [builder("A", { takes: 2 })]);
    assert.deepEqual(tight, { ok: true, given: [{ name: "A", orders: [1, 2] }], left: [{ id: 3, why: "shares a file with #1" }] });
  });

  test("rule 5: the order named is the lowest id of all that share the file, not the one dealt first", () => {
    const r = deal([order(9, ["a"], { size: 3 }), order(4, ["a"], { size: 2 }), order(7, ["a"])], [builder("A", { takes: 2 })]);
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [4, 9] }], left: [{ id: 7, why: "shares a file with #4" }] });
  });
});
