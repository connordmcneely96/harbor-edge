// Runway 41: plain code shares a batch of orders between builders.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deal } from "../src/batch-deal.ts";
import type { DealBuilder, DealOrder, DealResult } from "../src/batch-deal.ts";

const ord = (id: number, size: DealOrder["size"], files: string[] = [], changesExisting = false): DealOrder =>
  ({ id, size, files, changesExisting });
const bld = (name: string, takes: number, newFilesOnly = false, away = false): DealBuilder =>
  ({ name, takes, newFilesOnly, away });
const given = (r: DealResult) => {
  if (!r.ok) assert.fail(r.error);
  return r;
};
const oneSentence = (error: string) => {
  assert.ok(error.endsWith("."), error);
  assert.equal((error.match(/\./g) ?? []).length, 1, error);
};

describe("rule 1: biggest size first, then lower id", () => {
  test("a big order takes the only slot before a small one", () => {
    const r = given(deal([ord(1, 1), ord(2, 3)], [bld("A", 1)]));
    assert.deepEqual(r.given, [{ name: "A", orders: [2] }]);
    assert.deepEqual(r.left, [{ id: 1, why: "every builder is full" }]);
  });
  test("same size: the lower id goes first", () => {
    const r = given(deal([ord(5, 2), ord(3, 2)], [bld("A", 1)]));
    assert.deepEqual(r.given, [{ name: "A", orders: [3] }]);
    assert.deepEqual(r.left, [{ id: 5, why: "every builder is full" }]);
  });
});

describe("rule 2: who may take an order", () => {
  test("away, full and new-files-only builders are skipped", () => {
    const builders = [bld("Away", 5, false, true), bld("New", 1, true), bld("Any", 5)];
    const r = given(deal([ord(1, 1, [], true), ord(2, 1), ord(3, 1)], builders));
    // 1 changes existing files: only Any may take it. 2: New (emptiest). 3: New is full, so Any.
    assert.deepEqual(r.given, [
      { name: "Away", orders: [] },
      { name: "New", orders: [2] },
      { name: "Any", orders: [1, 3] },
    ]);
    assert.deepEqual(r.left, []);
  });
});

describe("rule 3: smallest total size, then fewer orders, then list order", () => {
  test("the emptiest builder gets it, and a tie goes to the first in the list", () => {
    const r = given(deal([ord(1, 3), ord(2, 1), ord(3, 1)], [bld("A", 10), bld("B", 10)]));
    assert.deepEqual(r.given, [{ name: "A", orders: [1] }, { name: "B", orders: [2, 3] }]);
  });
  test("equal totals: fewer orders wins, even against the first in the list", () => {
    // A is new-files-only, so the changing order 1 must go to B. Orders 2 and 3 pile onto A
    // (total 2, two orders) while B sits at total 2 with one order, so order 4 goes to B.
    const r = given(deal(
      [ord(1, 2, [], true), ord(2, 1), ord(3, 1), ord(4, 1)],
      [bld("A", 10, true), bld("B", 10)],
    ));
    assert.deepEqual(r.given, [{ name: "A", orders: [2, 3] }, { name: "B", orders: [1, 4] }]);
  });
});

describe("rule 4: orders sharing a file go to the same builder", () => {
  test("a shared file forces the same builder, through a chain of files", () => {
    const r = given(deal(
      [ord(1, 3, ["x"]), ord(2, 2, ["x", "y"]), ord(3, 1, ["y"])],
      [bld("A", 10), bld("B", 10)],
    ));
    assert.deepEqual(r.given, [{ name: "A", orders: [1, 2, 3] }, { name: "B", orders: [] }]);
    assert.deepEqual(r.left, []);
  });
  test("three orders naming one file: the third is left when that builder fills", () => {
    const r = given(deal(
      [ord(1, 3, ["x"]), ord(2, 2, ["x"]), ord(3, 1, ["x"])],
      [bld("A", 2), bld("B", 10)],
    ));
    assert.deepEqual(r.given, [{ name: "A", orders: [1, 2] }, { name: "B", orders: [] }]);
    assert.deepEqual(r.left, [{ id: 3, why: "shares a file with #1" }]);
  });
  test("a sole holder who may not take it leaves it, even with room elsewhere", () => {
    const r = given(deal(
      [ord(1, 3, ["x"]), ord(2, 1, ["x"], true)],
      [bld("A", 10, true), bld("B", 10)],
    ));
    assert.deepEqual(r.given, [{ name: "A", orders: [1] }, { name: "B", orders: [] }]);
    assert.deepEqual(r.left, [{ id: 2, why: "shares a file with #1" }]);
  });
});

describe("rule 5: why an order is left", () => {
  test("shares a file with #N: its files are held by two builders, N the lowest sharing id", () => {
    // Dealt in size order: 9 (A, file a), 2 (forced to A by a), 3 (B, file b). Order 4
    // shares with 9, 2 and 3, so N is 2, not the first dealt sharer 9.
    const r = given(deal(
      [ord(9, 3, ["a"]), ord(2, 2, ["a"]), ord(3, 2, ["b"]), ord(4, 1, ["a", "b"])],
      [bld("A", 10), bld("B", 10)],
    ));
    assert.deepEqual(r.given, [{ name: "A", orders: [2, 9] }, { name: "B", orders: [3] }]);
    assert.deepEqual(r.left, [{ id: 4, why: "shares a file with #2" }]);
  });
  test("no builder is here: no builders, and none given", () => {
    const r = given(deal([ord(2, 1), ord(1, 3)], []));
    assert.deepEqual(r.given, []);
    assert.deepEqual(r.left, [
      { id: 1, why: "no builder is here" },
      { id: 2, why: "no builder is here" },
    ]);
  });
  test("no builder is here: every builder is away", () => {
    const r = given(deal([ord(1, 1)], [bld("A", 5, false, true), bld("B", 5, false, true)]));
    assert.deepEqual(r.given, [{ name: "A", orders: [] }, { name: "B", orders: [] }]);
    assert.deepEqual(r.left, [{ id: 1, why: "no builder is here" }]);
  });
  test("only builders of new files have room", () => {
    const builders = [bld("Nina", 5, true), bld("Omar", 0)];
    const r = given(deal([ord(1, 1, [], true)], builders));
    assert.deepEqual(r.left, [{ id: 1, why: "only builders of new files have room" }]);
    // The same builder can take an order that changes no existing file.
    assert.deepEqual(given(deal([ord(1, 1)], builders)).given, [
      { name: "Nina", orders: [1] },
      { name: "Omar", orders: [] },
    ]);
    // With no room anywhere, the reason is fullness instead.
    const full = given(deal([ord(1, 1, [], true)], [bld("Nina", 0, true)]));
    assert.deepEqual(full.left, [{ id: 1, why: "every builder is full" }]);
  });
  test("every builder is full", () => {
    const r = given(deal([ord(1, 1), ord(2, 1), ord(3, 1)], [bld("A", 1), bld("B", 1)]));
    assert.deepEqual(r.given, [{ name: "A", orders: [1] }, { name: "B", orders: [2] }]);
    assert.deepEqual(r.left, [{ id: 3, why: "every builder is full" }]);
  });
});

describe("rule 6: a left order holds no files", () => {
  test("a later order sharing only a left order's file goes elsewhere", () => {
    const r = given(deal(
      [ord(1, 3, ["a"]), ord(2, 2, ["a", "b"]), ord(3, 1, ["b"])],
      [bld("A", 1), bld("B", 2)],
    ));
    assert.deepEqual(r.given, [{ name: "A", orders: [1] }, { name: "B", orders: [3] }]);
    assert.deepEqual(r.left, [{ id: 2, why: "shares a file with #1" }]);
  });
});

describe("rule 7: the shape of the answer", () => {
  test("every builder is named in list order, away ones too", () => {
    const r = given(deal([ord(4, 1), ord(7, 1), ord(9, 1)], [bld("A", 10), bld("Away", 10, false, true), bld("B", 10)]));
    assert.deepEqual(r.given, [
      { name: "A", orders: [4, 9] },
      { name: "Away", orders: [] },
      { name: "B", orders: [7] },
    ]);
  });
  test("orders per builder rise by id, not by the order they were dealt", () => {
    const r = given(deal([ord(9, 3, ["x"]), ord(2, 1, ["x"])], [bld("A", 10), bld("B", 10)]));
    assert.deepEqual(r.given, [{ name: "A", orders: [2, 9] }, { name: "B", orders: [] }]);
  });
  test("no orders: every builder gets none and nothing is left", () => {
    const r = given(deal([], [bld("A", 3), bld("B", 0)]));
    assert.deepEqual(r, { ok: true, given: [{ name: "A", orders: [] }, { name: "B", orders: [] }], left: [] });
  });
});

describe("rule 8: bad input is one plain sentence", () => {
  test("two orders with the same id", () => {
    const r = deal([ord(4, 1), ord(4, 2)], [bld("A", 1)]);
    assert.equal(r.ok, false);
    if (!r.ok) { assert.match(r.error, /4/); oneSentence(r.error); }
  });
  test("two builders with the same name", () => {
    const r = deal([ord(1, 1)], [bld("Ada", 1), bld("Ada", 2)]);
    assert.equal(r.ok, false);
    if (!r.ok) { assert.match(r.error, /Ada/); oneSentence(r.error); }
  });
  test("a takes that is not a whole number from 0 up", () => {
    for (const takes of [-1, 1.5, NaN, Infinity]) {
      const r = deal([ord(1, 1)], [bld("Ada", takes)]);
      assert.equal(r.ok, false, String(takes));
      if (!r.ok) { assert.match(r.error, /Ada/); oneSentence(r.error); }
    }
    assert.equal(deal([ord(1, 1)], [bld("Ada", 0)]).ok, true);
  });
  test("a size other than 1, 2 or 3", () => {
    for (const size of [0, 4, 2.5]) {
      const bad: DealOrder = { ...ord(7, 1), size: size as unknown as DealOrder["size"] };
      const r = deal([bad], [bld("A", 1)]);
      assert.equal(r.ok, false, String(size));
      if (!r.ok) { assert.match(r.error, /7/); oneSentence(r.error); }
    }
  });
});

describe("rule 9: the inputs are never changed", () => {
  test("arrays, objects and file lists come back as they went in", () => {
    const orders = [ord(2, 1, ["b"]), ord(1, 3, ["a", "b"]), ord(3, 2, ["a"])];
    const builders = [bld("B", 10), bld("A", 10, true)];
    const before = JSON.stringify({ orders, builders });
    given(deal(orders, builders));
    assert.equal(JSON.stringify({ orders, builders }), before);
    assert.deepEqual(orders.map((o) => o.id), [2, 1, 3]);
  });
});
