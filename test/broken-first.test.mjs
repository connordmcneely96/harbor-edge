import { test } from "node:test";
import assert from "node:assert/strict";
import { proofFor } from "../scripts/broken-first.mjs";

test("bug needs failing test", () => {
  assert.equal(proofFor("bug"), "failing test");
});
