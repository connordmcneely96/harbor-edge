import { test } from "node:test";
import assert from "node:assert/strict";
import { compare } from "../scripts/grader-lock.mjs";

test("base missing is could not compare", () => {
  assert.equal(compare("", "head").answer, "could not compare");
});

test("base present with nothing different is nothing found", () => {
  assert.equal(compare("base", "head").answer, "nothing found");
});
