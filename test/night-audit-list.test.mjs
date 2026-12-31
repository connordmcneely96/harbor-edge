import { test } from "node:test";
import assert from "node:assert/strict";
import { audit } from "../scripts/night-audit-list.mjs";

test("no record", () => {
  assert.deepEqual(audit([]), ["no record"]);
});

test("findings", () => {
  assert.ok(audit([{ who: "bot" }]).length > 0);
});
