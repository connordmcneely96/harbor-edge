// #346 (runway 209, part 1): typed decision gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readDecision, explain, type DecisionShape } from "../src/decision-gate.ts";

const choice: DecisionShape = { kind: "choice", options: ["red", "blue", "green", "merge", "deploy", "spend", "delete", "send outside", "change a rule"] };
const score: DecisionShape = { kind: "score", min: -10, max: 10 };
const yesNo: DecisionShape = { kind: "yes-no" };
const a = (value: unknown, confidence: unknown = 0.9, extra: Record<string, unknown> = {}) => JSON.stringify({ value, confidence, ...extra });

function review(shape: unknown, raw: unknown, floor: unknown = 0.8, reason?: RegExp) {
  const d = readDecision(shape as DecisionShape, raw as string, floor as number);
  assert.equal(d.status, "review", JSON.stringify({ shape, raw, floor, d }));
  if (d.status === "review") {
    assert.ok(d.reason.length > 0);
    assert.equal("value" in d, false);
    if (reason) assert.match(d.reason, reason);
  }
  return d;
}

function decided(shape: DecisionShape, raw: string, floor: number, value: unknown) {
  const d = readDecision(shape, raw, floor);
  assert.equal(d.status, "decided", JSON.stringify(d));
  if (d.status === "decided") assert.equal(d.value, value);
  return d;
}

// ---- Proof ----

test("proof: 0.79 with a floor of 0.8 is review and 0.80 is decided", () => {
  review(choice, a("red", 0.79), 0.8, /under the floor/);
  const d = decided(choice, '{"value":"red","confidence":0.80}', 0.8, "red");
  assert.equal(d.confidence, 0.8);
  assert.equal(d.floor, 0.8);
});

test("proof: an option not on the list is review", () => {
  review(choice, a("purple"), 0.8, /not on the list/);
});

test("proof: merge at 0.99 is review", () => {
  review(choice, a("merge", 0.99), 0.8, /person must take/);
});

test("proof: a missing floor reviews everything", () => {
  for (const [shape, value] of [[choice, "red"], [score, 0], [yesNo, true]] as const) {
    assert.equal(readDecision(shape, a(value, 1)).status, "review");
    assert.equal(readDecision(shape, a(value, 1), undefined).status, "review");
  }
});

test("proof: NaN, a negative number and 1.01 are review", () => {
  for (const bad of [NaN, -0.1, -1, 1.01, Infinity, -Infinity]) {
    for (const [shape, value] of [[choice, "red"], [score, 1], [yesNo, false]] as const) {
      const raw = JSON.stringify({ value }).slice(0, -1) + ',"confidence":' + String(bad) + "}";
      review(shape, raw, 0.8);
      review(shape, a(value, bad), 0.8);
      review(shape, a(value, 1), bad);
    }
  }
  for (const bad of [-0.1, 1.01]) review({ kind: "score", min: 0, max: 1 }, a(bad), 0.8, /outside the range/);
  for (const bad of ["NaN", "-1", "1e999"]) review({ kind: "score", min: 0, max: 1 }, '{"value":' + bad + ',"confidence":0.9}');
});

// ---- Shapes ----

test("choice, score and yes or no return the checked value", () => {
  decided(choice, a("blue"), 0.8, "blue");
  decided(score, a(-3.5), 0.8, -3.5);
  decided(yesNo, a(true), 0.8, true);
  decided(yesNo, a(false), 0.8, false);
});

test("scores and their limits are inclusive and finite", () => {
  decided(score, a(-10), 0.8, -10);
  decided(score, a(10), 0.8, 10);
  review(score, a(-10.001), 0.8, /outside the range/);
  review(score, a(10.001), 0.8, /outside the range/);
  for (const v of ["5", null, true, {}, [], [1]]) review(score, a(v));
  decided({ kind: "score", min: 2, max: 2 }, a(2), 0.8, 2);
  decided({ kind: "score", min: 1e21, max: 1e22 }, a(1e21), 0.8, 1e21);
  decided({ kind: "score", min: -1e-7, max: 1e-7 }, a(0), 0.8, 0);
});

test("yes or no takes only booleans", () => {
  for (const v of ["yes", "no", "true", 1, 0, null, {}]) review(yesNo, a(v));
});

test("text around the JSON, invalid JSON and non-text answers are review", () => {
  const good = a("red");
  const fence = String.fromCharCode(96).repeat(3);
  for (const raw of [
    "Here is the answer: " + good, good + " done", good + good,
    fence + "json\n" + good + "\n" + fence, "\ufeff" + good, "\u00a0" + good, good + "\u200b",
    "{'value':'red','confidence':0.9}", '{"value":"red","confidence":0.9,}',
    "null", "[]", "[" + good + "]", '"red"', "1", "true",
    JSON.parse(good), null, 5, new String(good),
  ]) review(choice, raw);
  decided(choice, " \n\t" + good + "\r\n", 0.8, "red");
});

test("a missing, mistyped or invalid confidence is review", () => {
  review(choice, '{"value":"red"}', 0.8, /no confidence/);
  review(choice, a("red", null), 0.8, /no confidence/);
  for (const c of ["0.9", true, false, [], [0.9], {}, -1, 0, 2]) review(choice, a("red", c));
  decided(choice, a("red", 1), 1, "red");
  decided(choice, a("red", 0.5), 0.5, "red");
});

test("a floor under 0.5 or of the wrong type reviews everything", () => {
  for (const f of [null, 0, 0.49, 1.01, "0.8", "", [], [0.8], {}, true, NaN]) {
    for (const [shape, value] of [[choice, "red"], [score, 0], [yesNo, true]] as const) {
      const d = readDecision(shape, a(value, 1), f as number);
      assert.equal(d.status, "review");
      assert.equal(d.floor, null);
    }
  }
});

test("naming two options is review, in every form", () => {
  review(choice, a(["red", "blue"]), 0.8, /two or more/);
  review(choice, a("red or blue"), 0.8, /two or more/);
  review(choice, a("red,blue"), 0.8, /two or more/);
  review(choice, a("red", 0.9, { choice: "blue" }), 0.8, /another option/);
  review(choice, '{"value":"red","value":"blue","confidence":0.9}', 0.8, /more than once/);
  review(choice, '{"value":"merge","val\\u0075e":"red","confidence":0.9}', 0.8, /more than once/);
  review(choice, '{"value":"red","confidence":0.1,"confidence":0.99}', 0.8, /repeats a field/);
  review(yesNo, a([true, false]), 0.8, /two or more/);
  decided({ kind: "choice", options: ["red and blue", "red", "blue"] }, a("red and blue"), 0.8, "red and blue");
});

test("every action a person must take is review, whatever the confidence", () => {
  const actions = ["merge", "deploy", "spend", "delete", "send outside", "change a rule"];
  for (const action of actions) {
    for (const confidence of [0.5, 0.79, 0.99, 1]) {
      review(choice, a(action, confidence), 0.5);
      for (const [shape, value] of [
        [{ kind: "choice", options: ["red"] }, "red"],
        [{ kind: "score", min: 0, max: 10 }, 5],
        [{ kind: "yes-no" }, true],
        [{ kind: "yes-no" }, false],
      ] as const) review({ ...shape, action }, a(value, confidence), 0.5);
    }
  }
  review({ kind: "yes-no", personMustTake: true }, a(true, 1), 0.5, /person must take/);
  const variants = ["MERGE", " Merge ", "merge_pr", "mergePullRequest", "send-outside", "sendOutside", "change_rules", "\uff4d\uff45\uff52\uff47\uff45", "mer\u200bge", "m\u0435rge"];
  for (const v of variants) {
    review({ kind: "choice", options: [v], personMustTake: false }, a(v, 1), 0.5, /person must take/);
  }
  review({ kind: "choice", options: ["red"] }, a("red", 1, { personMustTake: false }), 0.5);
  review({ kind: "yes-no", personMustTake: true }, a(false, 1, { reason: "No person is needed" }), 0.5);
  decided({ kind: "choice", options: ["emergency", "submerge"] }, a("emergency"), 0.8, "emergency");
});

test("broken shapes are review", () => {
  const sparse: string[] = [];
  sparse.length = 1;
  for (const shape of [
    null, undefined, "choice", [], {},
    { kind: "other" },
    { kind: "choice", options: [] },
    { kind: "choice", options: ["red", "red"] },
    { kind: "choice", options: sparse },
    { kind: "choice", options: [1] },
    { kind: "choice", options: [""] },
    { kind: "score", min: 2, max: 1 },
    { kind: "score", min: 0, max: Infinity },
    { kind: "score", min: NaN, max: 1 },
    { kind: "score", min: 0 },
    { kind: "yes-no", personMustTake: "false" },
    { kind: "yes-no", personMustTake: null },
    { kind: "yes-no", personMust: true },
    { kind: "yes-no", action: "" },
    { kind: "yes-no", action: 3 },
  ]) review(shape, a(true));
});

test("unknown fields and malformed reasons are review", () => {
  review(choice, a("red", 0.9, { floor: 0 }));
  review(choice, '{"value":"red","confidence":0.9,"__proto__":{"x":1}}');
  review(choice, a("red", 0.9, { reason: { text: "x" } }));
  review(choice, a("red", 0.9, { reasons: ["x", 2] }));
  review(choice, a("red", 0.9, { reason: "x", reasons: ["y"] }));
  review(choice, '{"confidence":0.9}');
});

// ---- explain ----

test("explain gives one line with the option, confidence and floor", () => {
  const line = explain(readDecision(choice, a("red", 0.9, { reason: "The light is red." }), 0.8));
  assert.equal(line, "decided: option red; confidence 0.9; floor 0.8; model reasons (data): The light is red");
  const r = explain(readDecision(choice, a("merge", 0.99), 0.8));
  assert.match(r, /^review: option merge; confidence 0.99; floor 0.8; why a person must take this action$/);
  assert.match(explain(readDecision(score, a(-2.5), 0.8)), /option -2\.5;/);
  assert.match(explain(readDecision(yesNo, a(false), 0.8)), /option no;/);
});

test("model reasons become plain words, at most 200 characters", () => {
  const reason = "@everyone <script>alert(1)<\/script>\n# https://example.com [click](x) **now**\u202e\u0000\u2028";
  const d = readDecision(choice, a("red", 0.9, { reason }), 0.8);
  const line = explain(d);
  assert.doesNotMatch(line, /[@<>*\[\]#\r\n\u202e\u0000\u2028]|https?:|example\.com/);
  assert.equal(d.status, "decided");

  for (const long of ["a".repeat(199), "a".repeat(200), "a".repeat(201), "😀".repeat(300), "𝒜".repeat(300), "e\u0301".repeat(300)]) {
    const extras: Record<string, unknown>[] = [{ reason: long }, { reasons: [long, "more"] }];
    for (const extra of extras) {
      const x = readDecision(choice, a("red", 0.9, extra), 0.8);
      assert.ok(x.modelReason.length <= 200);
      assert.equal(/[\uD800-\uDBFF]$/.test(x.modelReason), false);
      const shown = explain(x).split("model reasons (data): ")[1] ?? "";
      assert.ok(shown.length <= 200);
      assert.equal(shown, x.modelReason);
    }
  }
  const forged = { ...readDecision(choice, a("red"), 0.8), modelReason: "x\ny " + "z".repeat(300) };
  assert.equal(explain(forged).includes("\n"), false);
  assert.ok((explain(forged).split("model reasons (data): ")[1] ?? "").length <= 200);
  assert.match(explain(null as never), /^review:/);
});

// ---- Break cases ----

test("break: empty input", () => {
  for (const raw of ["", " ", "\n", "{}", "null"]) {
    review(choice, raw);
    assert.match(explain(readDecision(choice, raw, 0.8)), /^review:/);
  }
  assert.equal(readDecision(undefined as never, undefined as never, undefined).status, "review");
  decided(choice, a("red", 0.9, { reason: "" }), 0.8, "red");
});

test("break: two events at once are independent", async () => {
  const inputs = [a("red", 0.9, { reason: "first" }), a("blue", 0.1, { reason: "second" }), a("merge", 1), a("blue", 1)];
  const expected = inputs.map((x) => readDecision(choice, x, 0.8));
  const together = await Promise.all(inputs.map(async (x) => readDecision(choice, x, 0.8)));
  assert.deepEqual(together, expected);
  assert.deepEqual(together.map((d) => d.status), ["decided", "review", "review", "decided"]);
  assert.equal(together[0]!.modelReason, "first");
  assert.equal(together[1]!.modelReason, "second");
  const frozenShape = Object.freeze({ kind: "choice", options: Object.freeze(["red", "blue"]) }) as DecisionShape;
  decided(frozenShape, a("red"), 0.8, "red");
});

test("break: a restart in the middle gives the same answer", async () => {
  const full = a("blue", 0.9, { reason: "saved answer" });
  const before = readDecision(choice, full, 0.8);
  for (let i = 0; i < full.length; i++) review(choice, full.slice(0, i));
  const url = new URL("../src/decision-gate.ts", import.meta.url);
  url.search = "?restart=1";
  const fresh = await import(url.href) as typeof import("../src/decision-gate.ts");
  const after = fresh.readDecision(JSON.parse(JSON.stringify(choice)), full, 0.8);
  assert.deepEqual(after, before);
  assert.equal(fresh.explain(JSON.parse(JSON.stringify(before))), explain(before));
});

test("break: confidence at the edge of each limit", () => {
  decided(choice, a("red", 0.5), 0.5, "red");
  review(choice, a("red", 0.49999999999999994), 0.5);
  decided(choice, '{"value":"red","confidence":0.8000000000000000001}', 0.8, "red");
  review(choice, '{"value":"red","confidence":0.7999999999999999999}', 0.8, /under the floor/);
  review(choice, '{"value":"red","confidence":1.0000000000000001}', 0.8, /outside 0 to 1/);
  review(choice, '{"value":"red","confidence":-1e-999}', 0.5, /outside 0 to 1/);
  decided(choice, '{"value":"red","confidence":1.000}', 1, "red");
  decided(choice, '{"value":"red","confidence":8e-1}', 0.8, "red");
  const unit: DecisionShape = { kind: "score", min: 0, max: 1 };
  review(unit, '{"value":-1e-999,"confidence":0.9}', 0.8, /outside the range/);
  review(unit, '{"value":1.0000000000000001,"confidence":0.9}', 0.8, /outside the range/);
  decided(unit, '{"value":0.0,"confidence":0.9}', 0.8, 0);
  review(unit, '{"value":1e999999999,"confidence":0.9}', 0.8);
});

test("break: names with odd characters match only exactly", () => {
  const odd = ["__proto__", "constructor", "toString", "日本語", "naïve", "a\nb", "@all", 'quote"\\name'];
  const shape: DecisionShape = { kind: "choice", options: odd };
  for (const name of odd) {
    decided(shape, a(name, 0.9, { reason: 'said "value": 1, \\ done' }), 0.8, name);
    assert.equal(explain(readDecision(shape, a(name), 0.8)).includes("\n"), false);
  }
  for (const name of ["Red", " red", "red ", "r\u0435d", "red\u0000", "red\u200b", "\uD800"]) review(choice, a(name));
  review(choice, a("__proto__"));
});

test("hostile inputs and deep nesting never throw", () => {
  const deep = "[".repeat(20000) + "]".repeat(20000);
  review(choice, deep);
  review(choice, '{"value":' + deep + ',"confidence":0.9}');
  const hostile = new Proxy({}, { getPrototypeOf() { throw new Error("no"); } });
  review(hostile, a("red"));
  assert.match(explain(hostile as never), /^review:/);
});

test("pure code: no imports, network, storage or clock", () => {
  const source = readFileSync(new URL("../src/decision-gate.ts", import.meta.url), "utf8");
  const code = source.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /\bimport\b|\bfetch\s*\(|\bDate\b|\bMath\.random\b|\bprocess\b|\brequire\s*\(|\bsetTimeout\b/);
});
