// Deal shares one batch of orders between builders. Each test below shows one
// rule, and each reason in rule 5 appears once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deal, type DealOrder, type DealBuilder } from "../src/batch-deal.ts";

const order = (id: number, files: string[], changesExisting = false, size: 1 | 2 | 3 = 1): DealOrder => ({ id, files, changesExisting, size });
const builder = (name: string, takes = 1, newFilesOnly = false, away = false): DealBuilder => ({ name, takes, newFilesOnly, away });

test("rule 1: biggest size first, then the lower id", () => {
  const builders = [builder("A", 1), builder("B", 1)];
  const r1 = deal([
    order(1, ["a"], true, 1),
    order(2, ["b"], true, 2),
  ], builders);
  assert.deepEqual(r1, { ok: true, given: [{ name: "A", orders: [2] }, { name: "B", orders: [1] }], left: [] });

  const r2 = deal([
    order(5, ["c"], false, 2),
    order(3, ["d"], false, 2),
  ], builders);
  assert.deepEqual(r2, { ok: true, given: [{ name: "A", orders: [3] }, { name: "B", orders: [5] }], left: [] });
});

test("rule 2: a builder may take only when present, with room, and allowed to touch existing files", () => {
  const builders = [builder("A", 5, false, true), builder("B", 1), builder("C", 1, true)];
  const r = deal([
    order(1, ["a"], false, 1),
    order(2, ["b"], false, 1),
    order(3, ["c"], false, 1),
  ], builders);
  assert.deepEqual(r, {
    ok: true,
    given: [{ name: "A", orders: [] }, { name: "B", orders: [1] }, { name: "C", orders: [2] }],
    left: [{ id: 3, why: "every builder is full" }],
  });
});

test("rule 3: smallest total size, then fewer orders, then first in the list", () => {
  const builders = [builder("A", 3), builder("B", 3)];
  const r1 = deal([
    order(1, ["a"], false, 3),
    order(2, ["b"], false, 1),
    order(6, ["f"], false, 1),
  ], builders);
  assert.deepEqual(r1, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [2, 6] }], left: [] });

  const r2 = deal([
    order(1, ["a"], false, 2),
    order(2, ["b"], false, 1),
    order(3, ["c"], false, 1),
    order(4, ["d"], false, 1),
  ], builders);
  assert.deepEqual(r2, { ok: true, given: [{ name: "A", orders: [1, 4] }, { name: "B", orders: [2, 3] }], left: [] });

  const r3 = deal([order(1, ["a"], false, 1)], builders);
  assert.deepEqual(r3, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [] }], left: [] });
});

test("rule 4: two orders naming a file go to the same builder", () => {
  const r1 = deal([
    order(1, ["a"], false, 1),
    order(2, ["a"], false, 1),
  ], [builder("A", 5), builder("B", 5)]);
  assert.deepEqual(r1, { ok: true, given: [{ name: "A", orders: [1, 2] }, { name: "B", orders: [] }], left: [] });

  const r2 = deal([
    order(1, ["a"], false, 1),
    order(2, ["a"], false, 1),
  ], [builder("A", 1), builder("B", 5)]);
  assert.deepEqual(r2, { ok: true, given: [{ name: "A", orders: [1] }, { name: "B", orders: [] }], left: [{ id: 2, why: "shares a file with #1" }] });

  const r3 = deal([
    order(1, ["z"], false, 1),
    order(2, ["z"], false, 1),
    order(3, ["z"], false, 1),
  ], [builder("A", 5)]);
  assert.deepEqual(r3, { ok: true, given: [{ name: "A", orders: [1, 2, 3] }], left: [] });
});

test("rule 5: shares a file with #N", () => {
  const r = deal([
    order(1, ["a"], false, 1),
    order(2, ["a"], false, 1),
  ], [builder("A", 1)]);
  assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [1] }], left: [{ id: 2, why: "shares a file with #1" }] });
});

test("rule 5: no builder is here", () => {
  const r1 = deal([order(1, ["a"], false, 1)], []);
  assert.deepEqual(r1, { ok: true, given: [], left: [{ id: 1, why: "no builder is here" }] });

  const r2 = deal([order(1, ["a"], false, 1)], [builder("A", 1, false, true)]);
  assert.deepEqual(r2, { ok: true, given: [{ name: "A", orders: [] }], left: [{ id: 1, why: "no builder is here" }] });
});

test("rule 5: only builders of new files have room", () => {
  const r = deal([order(1, ["a"], true, 1)], [builder("A", 1, true)]);
  assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [] }], left: [{ id: 1, why: "only builders of new files have room" }] });
});

test("rule 5: every builder is full", () => {
  const r1 = deal([order(1, ["a"], false, 1), order(2, ["b"], false, 1)], [builder("A", 1)]);
  assert.deepEqual(r1, { ok: true, given: [{ name: "A", orders: [1] }], left: [{ id: 2, why: "every builder is full" }] });

  const r2 = deal([order(9, ["a"], false, 1), order(2, ["b"], false, 1)], [builder("A", 0)]);
  assert.deepEqual(r2, { ok: true, given: [{ name: "A", orders: [] }], left: [
    { id: 2, why: "every builder is full" },
    { id: 9, why: "every builder is full" },
  ] });
});

test("rule 6: a left order holds no files", () => {
  const r = deal([
    order(1, ["x"], true, 1),
    order(2, ["x"], false, 1),
  ], [builder("A", 1, true)]);
  assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [2] }], left: [{ id: 1, why: "only builders of new files have room" }] });
});

test("rule 7: given names every builder in list order; orders and left sorted by id", () => {
  const r = deal([
    order(5, ["a"], false, 1),
    order(2, ["b"], false, 1),
    order(9, ["c"], false, 1),
  ], [builder("A", 5, false, true), builder("B", 5), builder("C", 5)]);
  assert.deepEqual(r, {
    ok: true,
    given: [{ name: "A", orders: [] }, { name: "B", orders: [2, 9] }, { name: "C", orders: [5] }],
    left: [],
  });
});

test("rule 8: bad input is one plain sentence naming the id or the name", () => {
  const dupId = deal([order(1, ["a"], false, 1), order(1, ["b"], false, 1)], [builder("A", 1)]);
  assert.equal(dupId.ok, false);
  assert.match(dupId.error, /id 1/);

  const dupName = deal([order(1, ["a"], false, 1)], [builder("A", 1), builder("A", 2)]);
  assert.equal(dupName.ok, false);
  assert.match(dupName.error, /Builder A/);

  const badTakes = deal([order(1, ["a"], false, 1)], [builder("A", -1)]);
  assert.equal(badTakes.ok, false);
  assert.match(badTakes.error, /Builder A/);
  const badTakes2 = deal([order(1, ["a"], false, 1)], [builder("A", 1.5)]);
  assert.equal(badTakes2.ok, false);

  const badSize = deal([order(1, ["a"], false, 4 as 1 | 2 | 3)], [builder("A", 1)]);
  assert.equal(badSize.ok, false);
  assert.match(badSize.error, /Order 1/);
  const badSize2 = deal([order(1, ["a"], false, 0 as 1 | 2 | 3)], [builder("A", 1)]);
  assert.equal(badSize2.ok, false);
});

test("rule 9: the arrays and objects passed in are never changed", () => {
  const orders = [order(1, ["a"], true, 2), order(2, ["b"], false, 1)];
  const builders = [builder("A", 1), builder("B", 1)];
  const before = [JSON.stringify(orders), JSON.stringify(builders)];
  deal(orders, builders);
  assert.deepEqual([JSON.stringify(orders), JSON.stringify(builders)], before);
});

test("checks: no orders, and takes: 0", () => {
  const r1 = deal([], [builder("A", 1), builder("B", 2)]);
  assert.deepEqual(r1, { ok: true, given: [{ name: "A", orders: [] }, { name: "B", orders: [] }], left: [] });

  const r2 = deal([order(1, ["a"], false, 1)], [builder("A", 0)]);
  assert.deepEqual(r2, { ok: true, given: [{ name: "A", orders: [] }], left: [{ id: 1, why: "every builder is full" }] });
});
