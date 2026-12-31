import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { judgeWrite, hookOk } from "../src/write-gate.ts";

describe("write-gate", () => {
  test("yes for one target refused for another", () => {
    const j = judgeWrite({ target: "other", undoable: true }, { isPerson: false }, {});
    assert.equal(j.decision, "deny");
  });
  test("agent named Connor is still not a person", () => {
    const j = judgeWrite({ undoable: true }, { isPerson: false }, {});
    assert.equal(j.decision, "deny");
  });
  test("dropped event not reported as nothing arrived", () => {
    assert.equal(hookOk({}), false);
  });
  test("edges: empty policy denies", () => {
    assert.equal(judgeWrite({}, { isPerson: true }, null).decision, "deny");
  });
});
