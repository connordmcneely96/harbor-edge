import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { save, type Store } from "../src/state-writes.ts";

describe("state-writes", () => {
  test("two writers on one version: one wins, other told", () => {
    const s: Store = { version: 1, data: {}, log: [] };
    const a = save(s, { version: 1, value: "a", who: "a", at: 1, source: "s" }) as Store;
    const b = save(a, { version: 1, value: "b", who: "b", at: 2, source: "s" });
    assert.ok("refused" in b);
  });
  test("edges: empty", () => {
    const s: Store = { version: 0, data: {}, log: [] };
    const r = save(s, { version: 0, value: 1, who: "x", at: 1, source: "s" });
    assert.ok(!("refused" in r));
  });
  test("log appends and the input store is untouched", () => {
    const s: Store = { version: 0, data: {}, log: [] };
    const r = save(s, { version: 0, value: 1, who: "x", at: 1, source: "s" }) as Store;
    assert.equal(r.log.length, 1);
    assert.equal(s.log.length, 0);
    assert.equal(r.version, 1);
  });
});
