import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { proven, checkWords, readout, type Receipt } from "../src/delivery-words.ts";

describe("delivery-words", () => {
  test("green checks on an older commit don't prove the new one", () => {
    const recs: Receipt[] = [
      { kind: "implemented", link: "x", at: 1, commit: "new" },
      { kind: "checks green", link: "old", at: 1, commit: "old" },
    ];
    assert.equal(proven(recs, "new"), "implemented");
    assert.equal(proven(recs, "old"), "checks green");
  });
  test("deployed with no merge stays at last proven is not claimed from nothing", () => {
    const recs: Receipt[] = [{ kind: "implemented", link: "x", at: 1 }];
    assert.equal(proven(recs), "implemented");
  });
  test("not live yet is left alone", () => {
    assert.equal(checkWords("not live yet", "merged").claims.length, 0);
  });
  test("shipped and done are flagged until proven", () => {
    const c = checkWords("shipped and done", "merged");
    assert.deepEqual(c.claims, ["shipped", "done"]);
    assert.equal(checkWords("done", "seen working").claims.length, 0);
    assert.deepEqual(checkWords("shipped", "not known").claims, ["shipped"]);
  });
  test("edges: empty is not known", () => {
    assert.equal(proven([]), "not known");
    assert.equal(readout([]), "nothing");
  });
});
