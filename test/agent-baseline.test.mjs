import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { controls } = JSON.parse(readFileSync(new URL("../docs/agent-baseline.json", import.meta.url), "utf8"));

test("controls exist", () => {
  assert.equal(controls.length, 3);
});
