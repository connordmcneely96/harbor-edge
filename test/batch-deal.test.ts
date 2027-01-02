import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { deal, type DealBuilder, type DealOrder } from "../src/batch-deal.ts";

describe("deal", () => {
  test("rule 1: biggest size first, then lower id", () => {
    const orders: DealOrder[] = [
      { id: 3, files: ["a"], changesExisting: false, size: 1 },
      { id: 1, files: ["b"], changesExisting: false, size: 2 },
      { id: 2, files: ["c"], changesExisting: false, size: 2 },
    ];
    const builders: DealBuilder[] = [
      { name: "A", takes: 1, newFilesOnly: false, away: false },
      { name: "B", takes: 2, newFilesOnly: false, away: false },
    ];
    const r = deal(orders, builders);
    assert.deepEqual(r, {
      ok: true,
      given: [
        { name: "A", orders: [1] },
        { name: "B", orders: [2, 3] },
      ],
      left: [],
    });
  });

  test("rule 2: skips away, full, and newFilesOnly for existing changes", () => {
    const orders: DealOrder[] = [
      { id: 1, files: ["a"], changesExisting: true, size: 1 },
    ];
    const builders: DealBuilder[] = [
      { name: "Away", takes: 2, newFilesOnly: false, away: true },
      { name: "NewOnly", takes: 2, newFilesOnly: true, away: false },
      { name: "Full", takes: 0, newFilesOnly: false, away: false },
      { name: "Ok", takes: 1, newFilesOnly: false, away: false },
    ];
    const r = deal(orders, builders);
    assert.deepEqual(r, {
      ok: true,
      given: [
        { name: "Away", orders: [] },
        { name: "NewOnly", orders: [] },
        { name: "Full", orders: [] },
        { name: "Ok", orders: [1] },
      ],
      left: [],
    });
  });

  test("rule 3: smallest total size, then fewer orders, then list order", () => {
    const orders: DealOrder[] = [
      { id: 1, files: ["a"], changesExisting: false, size: 2 },
      { id: 2, files: ["b"], changesExisting: false, size: 1 },
      { id: 3, files: ["c"], changesExisting: false, size: 1 },
      { id: 4, files: ["d"], changesExisting: false, size: 1 },
    ];
    const builders: DealBuilder[] = [
      { name: "First", takes: 2, newFilesOnly: false, away: false },
      { name: "Second", takes: 2, newFilesOnly: false, away: false },
    ];
    const r = deal(orders, builders);
    assert.deepEqual(r, {
      ok: true,
      given: [
        { name: "First", orders: [1, 4] },
        { name: "Second", orders: [2, 3] },
      ],
      left: [],
    });
  });

  test("rule 4: same file goes to same builder; conflict cases left", () => {
    const orders: DealOrder[] = [
      { id: 1, files: ["shared.ts"], changesExisting: false, size: 2 },
      { id: 2, files: ["shared.ts", "extra.ts"], changesExisting: false, size: 1 },
      { id: 3, files: ["a.ts"], changesExisting: false, size: 3 },
      { id: 4, files: ["a.ts", "b.ts"], changesExisting: false, size: 1 },
      { id: 5, files: ["b.ts"], changesExisting: false, size: 2 },
    ];
    const builders: DealBuilder[] = [
      { name: "Solo", takes: 1, newFilesOnly: false, away: false },
      { name: "Other", takes: 5, newFilesOnly: false, away: false },
    ];
    // deal order: #3(size3), #1(size2), #5(size2), #2(size1), #4(size1)
    // #3 -> Solo (tie, first). Solo full.
    // #1 -> Other. #5 -> Other.
    // #2 shares shared.ts with #1 (owned by Other) -> must go to Other even though Solo was first in list.
    // #4 shares a.ts with #3 (Solo, full) and b.ts with #5 (Other) -> two different builders, left.
    const r = deal(orders, builders);
    assert.deepEqual(r, {
      ok: true,
      given: [
        { name: "Solo", orders: [3] },
        { name: "Other", orders: [1, 2, 5] },
      ],
      left: [
        { id: 4, why: "shares a file with #3" },
      ],
    });
  });

  test("rule 5 reasons: shares a file, no builder is here, only new-files builders have room, every builder is full", () => {
    const orders: DealOrder[] = [
      { id: 10, files: ["x"], changesExisting: false, size: 3 },
      { id: 20, files: ["x"], changesExisting: false, size: 1 },
    ];
    assert.deepEqual(deal(orders, [{ name: "A", takes: 1, newFilesOnly: false, away: false }]), {
      ok: true,
      given: [{ name: "A", orders: [10] }],
      left: [{ id: 20, why: "shares a file with #10" }],
    });

    assert.deepEqual(deal([{ id: 1, files: ["a"], changesExisting: false, size: 1 }], []), {
      ok: true,
      given: [],
      left: [{ id: 1, why: "no builder is here" }],
    });
    assert.deepEqual(deal([{ id: 1, files: ["a"], changesExisting: false, size: 1 }], [{ name: "A", takes: 1, newFilesOnly: false, away: true }]), {
      ok: true,
      given: [{ name: "A", orders: [] }],
      left: [{ id: 1, why: "no builder is here" }],
    });

    assert.deepEqual(
      deal(
        [{ id: 1, files: ["a"], changesExisting: true, size: 1 }],
        [
          { name: "NewOnly", takes: 2, newFilesOnly: true, away: false },
          { name: "Away", takes: 2, newFilesOnly: false, away: true },
        ],
      ),
      {
        ok: true,
        given: [
          { name: "NewOnly", orders: [] },
          { name: "Away", orders: [] },
        ],
        left: [{ id: 1, why: "only builders of new files have room" }],
      },
    );

    assert.deepEqual(
      deal(
        [{ id: 1, files: ["a"], changesExisting: false, size: 1 }],
        [{ name: "A", takes: 0, newFilesOnly: false, away: false }],
      ),
      {
        ok: true,
        given: [{ name: "A", orders: [] }],
        left: [{ id: 1, why: "every builder is full" }],
      },
    );
  });

  test("rule 6: left order holds no files", () => {
    const orders: DealOrder[] = [
      { id: 1, files: ["shared.ts"], changesExisting: false, size: 2 },
      { id: 2, files: ["shared.ts"], changesExisting: false, size: 1 },
      { id: 3, files: ["shared.ts"], changesExisting: false, size: 1 },
    ];
    const builders: DealBuilder[] = [{ name: "A", takes: 1, newFilesOnly: false, away: false }];
    const r = deal(orders, builders);
    assert.deepEqual(r, {
      ok: true,
      given: [{ name: "A", orders: [1] }],
      left: [
        { id: 2, why: "shares a file with #1" },
        { id: 3, why: "shares a file with #1" },
      ],
    });
  });

  test("rule 7: given includes every builder in list order; left/given orders sorted by id", () => {
    const orders: DealOrder[] = [
      { id: 5, files: ["e"], changesExisting: false, size: 1 },
      { id: 2, files: ["b"], changesExisting: false, size: 1 },
    ];
    const builders: DealBuilder[] = [
      { name: "Zed", takes: 2, newFilesOnly: false, away: false },
      { name: "Away", takes: 2, newFilesOnly: false, away: true },
      { name: "Alpha", takes: 0, newFilesOnly: false, away: false },
    ];
    const r = deal(orders, builders);
    assert.deepEqual(r, {
      ok: true,
      given: [
        { name: "Zed", orders: [2, 5] },
        { name: "Away", orders: [] },
        { name: "Alpha", orders: [] },
      ],
      left: [],
    });
  });

  test("rule 8: invalid input returns plain sentence error", () => {
    assert.deepEqual(deal([{ id: 1, files: ["a"], changesExisting: false, size: 1 }, { id: 1, files: ["b"], changesExisting: false, size: 1 }], []), {
      ok: false,
      error: "Order id 1 is listed more than once.",
    });
    assert.deepEqual(deal([], [{ name: "A", takes: 1, newFilesOnly: false, away: false }, { name: "A", takes: 1, newFilesOnly: false, away: false }]), {
      ok: false,
      error: "Builder name A is listed more than once.",
    });
    assert.deepEqual(deal([], [{ name: "A", takes: -1, newFilesOnly: false, away: false }]), {
      ok: false,
      error: "Builder name A has takes that is not a whole number from 0 up.",
    });
    assert.deepEqual(deal([], [{ name: "A", takes: 1.5, newFilesOnly: false, away: false }]), {
      ok: false,
      error: "Builder name A has takes that is not a whole number from 0 up.",
    });
    assert.deepEqual(deal([{ id: 9, files: ["a"], changesExisting: false, size: 4 as 1 }], []), {
      ok: false,
      error: "Order id 9 has a size that is not 1, 2 or 3.",
    });
  });

  test("rule 9: inputs are not changed", () => {
    const orders: DealOrder[] = [{ id: 2, files: ["a"], changesExisting: false, size: 1 }, { id: 1, files: ["b"], changesExisting: false, size: 2 }];
    const builders: DealBuilder[] = [{ name: "A", takes: 2, newFilesOnly: false, away: false }];
    const ordersCopy = structuredClone(orders);
    const buildersCopy = structuredClone(builders);
    deal(orders, builders);
    assert.deepEqual(orders, ordersCopy);
    assert.deepEqual(builders, buildersCopy);
  });

  test("edge cases: no orders, no builders, takes 0, file named by three orders", () => {
    assert.deepEqual(deal([], []), { ok: true, given: [], left: [] });
    assert.deepEqual(deal([], [{ name: "A", takes: 0, newFilesOnly: false, away: false }]), { ok: true, given: [{ name: "A", orders: [] }], left: [] });
    assert.deepEqual(
      deal(
        [
          { id: 1, files: ["same"], changesExisting: false, size: 3 },
          { id: 2, files: ["same"], changesExisting: false, size: 2 },
          { id: 3, files: ["same"], changesExisting: false, size: 1 },
        ],
        [{ name: "A", takes: 3, newFilesOnly: false, away: false }],
      ),
      {
        ok: true,
        given: [{ name: "A", orders: [1, 2, 3] }],
        left: [],
      },
    );
  });
});
