// Dollars per build that passed (runway 202, part 1, #347).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { costPerPass, costLines, plainName, FEW } from "../src/cost-per-pass.ts";

const run = (o: Record<string, unknown>) => ({ agent: "grok", kind: "code", ...o });

describe("dollars per build that passed", () => {
  test("$6 on three tries with one merge is $6.00", () => {
    const rows = costPerPass([
      run({ cost: 2, build: "b1", outcome: "failed" }),
      run({ cost: 1.5, build: "b1", outcome: "dropped" }),
      run({ cost: 2.5, build: "b1", merged: true }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.spent, 6);
    assert.equal(rows[0]!.merged, 1);
    assert.equal(rows[0]!.perPass, 6);
    assert.match(rows[0]!.text, /\$6\.00/);
    assert.match(costLines(rows)[0]!, /\$6\.00/);
  });

  test("failed and dropped tries count in the cost", () => {
    const rows = costPerPass([
      run({ cost: 4, build: "ok", merged: true }),
      run({ cost: 2, build: "bad", outcome: "failed" }),
      run({ cost: 3, build: "gone", outcome: "dropped" }),
    ]);
    assert.equal(rows[0]!.spent, 9);
    assert.equal(rows[0]!.merged, 1);
    assert.equal(rows[0]!.perPass, 9);
  });

  test("plan runs never show $0", () => {
    const rows = costPerPass([
      run({ agent: "claude", plan: true, cost: 0, merged: true, build: "p1" }),
      run({ agent: "claude", billing: "subscription", merged: true, build: "p2" }),
    ]);
    assert.equal(rows[0]!.planRuns, 2);
    assert.equal(rows[0]!.spent, null);
    assert.match(rows[0]!.text, /on the plan, 2 runs/);
    assert.doesNotMatch(rows[0]!.text, /\$0/);
    assert.doesNotMatch(costLines(rows).join("\n"), /\$0/);
  });

  test("two unrecorded runs are named", () => {
    const rows = costPerPass([
      run({ cost: 6, merged: true, build: "a" }),
      run({ build: "b", outcome: "failed" }),
      run({ cost: null, build: "c", outcome: "dropped" }),
    ]);
    assert.equal(rows[0]!.unrecorded, 2);
    assert.equal(rows[0]!.spent, 6);
    assert.match(rows[0]!.text, /2 runs cost not recorded/);
    assert.doesNotMatch(rows[0]!.text, /\$0\.00 spent/);
  });

  test("four merges say too few", () => {
    const rows = costPerPass([1, 2, 3, 4].map((n) => run({ cost: 1, merged: true, build: "m" + n })));
    assert.equal(rows[0]!.merged, 4);
    assert.equal(FEW, 5);
    assert.match(rows[0]!.text, /too few to compare/);
  });

  test("five merges are enough to compare", () => {
    const rows = costPerPass([1, 2, 3, 4, 5].map((n) => run({ cost: 2, merged: true, build: "m" + n })));
    assert.equal(rows[0]!.merged, 5);
    assert.equal(rows[0]!.perPass, 2);
    assert.doesNotMatch(rows[0]!.text, /too few to compare/);
    assert.match(rows[0]!.text, /\$2\.00 per build that passed/);
  });

  test("none merged says none passed, with what was spent", () => {
    const rows = costPerPass([
      run({ cost: 3, outcome: "failed", build: "a" }),
      run({ cost: 3, outcome: "dropped", build: "b" }),
    ]);
    assert.equal(rows[0]!.merged, 0);
    assert.equal(rows[0]!.perPass, null);
    assert.match(rows[0]!.text, /none passed/);
    assert.match(rows[0]!.text, /\$6\.00 spent/);
    assert.doesNotMatch(rows[0]!.text, /Infinity|NaN/);
  });

  test("mixed work shows the price and the plan apart", () => {
    const rows = costPerPass([
      run({ cost: 6, merged: true, build: "a" }),
      run({ plan: true, cost: 0, merged: true, build: "b" }),
    ]);
    assert.match(rows[0]!.text, /\$6\.00 per build that passed/);
    assert.match(rows[0]!.text, /on the plan, 1 run/);
    assert.doesNotMatch(rows[0]!.text, /\$0/);
  });

  test("groups by agent and kind of work", () => {
    const rows = costPerPass([
      run({ kind: "code", cost: 2, merged: true, build: "1" }),
      run({ kind: "review", cost: 8, merged: true, build: "2" }),
      run({ agent: "claude", kind: "code", cost: 1, merged: true, build: "3" }),
    ]);
    assert.deepEqual(rows.map((r) => r.agent + "/" + r.kind), ["claude/code", "grok/code", "grok/review"]);
  });

  test("costLines is one line per agent, highest total first", () => {
    const lines = costLines([
      run({ agent: "grok", cost: 2, merged: true, build: "1" }),
      run({ agent: "grok", kind: "review", cost: 3, merged: true, build: "2" }),
      run({ agent: "claude", cost: 9, merged: true, build: "3" }),
      run({ agent: "gemini", plan: true, merged: true, build: "4" }),
    ]);
    assert.equal(lines.length, 3);
    assert.match(lines[0]!, /^claude /);
    assert.match(lines[1]!, /^grok /);
    assert.match(lines[1]!, /code:/);
    assert.match(lines[1]!, /review:/);
    assert.match(lines[2]!, /^gemini /);
    assert.match(lines[2]!, /on the plan/);
    assert.doesNotMatch(lines[2]!, /\$0/);
  });
});

describe("break cases", () => {
  test("empty input", () => {
    assert.deepEqual(costPerPass([]), []);
    assert.deepEqual(costLines([]), []);
    assert.deepEqual(costPerPass(null), []);
    assert.deepEqual(costPerPass(undefined), []);
    assert.deepEqual(costLines(null), []);
  });

  test("two events at once do not share state", async () => {
    const a = [run({ cost: 6, merged: true, build: "a" })];
    const b = [run({ agent: "claude", plan: true, merged: true, build: "b" })];
    const [ra, rb] = await Promise.all([
      Promise.resolve().then(() => costPerPass(a)),
      Promise.resolve().then(() => costPerPass(b)),
    ]);
    assert.equal(ra[0]!.agent, "grok");
    assert.equal(rb[0]!.agent, "claude");
    assert.match(rb[0]!.text, /on the plan/);
    assert.deepEqual(costPerPass(a), ra);
  });

  test("a restart in the middle: the same runs give the same lines, and the input is not changed", () => {
    const runs = [run({ cost: 6, merged: true, build: "a" }), run({ cost: 1, outcome: "failed", build: "b" })];
    const before = JSON.stringify(runs);
    const first = costLines(runs);
    const again = costLines(JSON.parse(before));
    assert.deepEqual(again, first);
    assert.equal(JSON.stringify(runs), before);
  });

  test("a clock at the edge of the five-merge limit", () => {
    const four = costPerPass([1, 2, 3, 4].map((n) => run({ cost: 1, merged: true, build: "e" + n })));
    const five = costPerPass([1, 2, 3, 4, 5].map((n) => run({ cost: 1, merged: true, build: "e" + n })));
    assert.match(four[0]!.text, /too few to compare/);
    assert.doesNotMatch(five[0]!.text, /too few to compare/);
  });

  test("a name with odd characters stays one plain name", () => {
    const odd = "grok\u0000@everyone<script>‮";
    const rows = costPerPass([run({ agent: odd, kind: "co\nde", cost: 1, merged: true, build: "x" })]);
    assert.equal(rows.length, 1);
    assert.doesNotMatch(rows[0]!.agent, /[@<>\u0000‮]/);
    assert.doesNotMatch(costLines(rows)[0]!, /@everyone|<script>/);
    assert.equal(plainName(""), "unknown");
    assert.equal(plainName(null), "unknown");
  });

  test("never divides by zero", () => {
    const rows = costPerPass([run({ cost: 1, outcome: "failed" })]);
    assert.equal(rows[0]!.perPass, null);
    assert.ok(Number.isFinite(rows[0]!.spent ?? 0));
    assert.doesNotMatch(rows[0]!.text, /Infinity/);
  });
});

test("many tiny costs add up instead of rounding away", () => {
  const runs = Array.from({ length: 100 }, (_, i) => ({ agent: "scout", kind: "digest", cost: 0.004, merged: i < 5, build: i }));
  assert.equal(costPerPass(runs)[0]!.spent!.toFixed(2), "0.40");
});
