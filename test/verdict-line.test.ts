import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFirstLine, mustAsk } from "../src/verdict-line.ts";

describe("verdict-line", () => {
  test("PASS, but one problem is not a pass", () => {
    assert.equal(readFirstLine("PASS, but one problem", "review"), "not a verdict");
  });
  test("new package in package.json asks even when all pass", () => {
    assert.equal(mustAsk(["package.json"], {}).ask, true);
  });
  test("empty review is not a pass", () => {
    assert.equal(readFirstLine("", "review"), "not a verdict");
  });
  test("edges: odd", () => {
    assert.equal(readFirstLine("pass​", "review"), "not a verdict");
  });
});
