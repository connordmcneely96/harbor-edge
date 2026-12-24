// T20 · stage ladder (src/stage-ladder.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { START, block, checkResult, markMerged, stageLabel, unblock, type Stage } from "../src/stage-ladder.ts";

describe("stage ladder", () => {
  test("one build walks the ladder: Working → Watching 1/3 → 2/3 → Ready → Done", () => {
    const seen: string[] = [stageLabel(START)];
    let s: Stage = START;
    for (let i = 0; i < 3; i++) { s = checkResult(s, true); seen.push(stageLabel(s)); }
    s = markMerged(s, "connordmcneely96");
    seen.push(stageLabel(s));
    assert.deepEqual(seen, ["Working", "Watching 1/3", "Watching 2/3", "Ready for review", "Done"]);
  });

  test("a failed check returns to Working, from watching and from ready", () => {
    assert.deepEqual(checkResult(checkResult(START, true), false), START);
    const ready = checkResult(checkResult(checkResult(START, true), true), true);
    assert.equal(ready.kind, "ready");
    assert.deepEqual(checkResult(ready, false), START);
    assert.equal(checkResult(ready, true).kind, "ready");
  });

  test("a blocked build shows its question and ignores checks", () => {
    const b = block(checkResult(START, true), "  Which repo should this land in?  ");
    assert.equal(stageLabel(b), "Blocked");
    assert.equal(b.kind === "blocked" && b.question, "Which repo should this land in?");
    assert.equal(checkResult(b, true), b);
    assert.equal(checkResult(b, false), b);
    assert.deepEqual(unblock(b), START);
  });

  test("an empty question is refused", () => {
    for (const q of ["", "   ", "\n"]) assert.throws(() => block(START, q), /question/);
    assert.throws(() => block(START, undefined as unknown as string), /question/);
  });

  test("a check can never reach Done; only a person's merge does", () => {
    let s: Stage = START;
    for (let i = 0; i < 10; i++) { s = checkResult(s, true); assert.notEqual(s.kind, "done"); }
    assert.throws(() => markMerged(s, "claude[bot]"), /not a bot/);
    assert.throws(() => markMerged(s, ""), /merged it/);
    const done = markMerged(s, "kurt");
    assert.equal(checkResult(done, false), done);
    assert.throws(() => block(done, "why?"), /merged/);
  });

  test("a merge a person made early is still Done, and the first merge stands", () => {
    for (const from of [START, checkResult(START, true), block(START, "why?")]) {
      assert.equal(stageLabel(markMerged(from, "kurt")), "Done");
    }
    const done = markMerged(START, "kurt");
    assert.equal(markMerged(done, "someone-else"), done);
  });

  test("only a true check counts as clean", () => {
    const watching = checkResult(START, true);
    for (const v of ["failure", "false", 1, null, undefined]) {
      assert.deepEqual(checkResult(watching, v as unknown as boolean), START);
    }
  });
});
