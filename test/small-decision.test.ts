// Runway 163: small questions, their checked answers and how a model did.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { question, read, decide, mayUse, score, type DecisionRecord as Tally } from "../src/small-decision.ts";

const opts = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Bravo" },
  { id: "c", label: "Charlie" },
];
const q = (kind = "sort", sure = 0.7, safe = "b") => question("q1", "Which one?", opts, { kind, sure, safe });

describe("question and mayUse", () => {
  test("needs two to eight options with ids and labels, and a safe option on the list", () => {
    assert.throws(() => question("q", "t", [opts[0]!], { kind: "sort", sure: 0.7, safe: "a" }));
    assert.throws(() => question("q", "t", Array.from({ length: 9 }, (_, i) => ({ id: `o${i}`, label: `O${i}` })), { kind: "sort", sure: 0.7, safe: "o0" }));
    assert.throws(() => question("q", "t", [opts[0]!, opts[0]!], { kind: "sort", sure: 0.7, safe: "a" }));
    assert.throws(() => question("q", "t", opts, { kind: "sort", sure: 0.7, safe: "z" }));
    assert.throws(() => question("q", "t", opts, { kind: "sort", sure: 1.1, safe: "a" }));
    assert.equal(q().options.length, 3);
  });
  test("only sort, route, label and order are allowed", () => {
    for (const k of ["sort", "route", "label", "order", " Sort ", "ORDER"]) assert.equal(mayUse(q(k)), true, k);
    for (const k of ["approve", "merge", "deploy", "pay", "sign-in", "delete", "number", "engineering-number", "cost", "sort\u200b"]) {
      assert.equal(mayUse(q(k)), false, k);
    }
    for (const k of ["", "   "]) {
      assert.equal(mayUse({ ...q(), rule: { ...q().rule, kind: k } }), false, JSON.stringify(k));
    }
    assert.equal(mayUse(null as never), false);
  });
});

describe("read", () => {
  test("accepts object and JSON text with every option once and within 0.02 of 1", () => {
    assert.deepEqual(read(q(), { a: 0.9, b: 0.1, c: 0 }), { valid: true, scores: { a: 0.9, b: 0.1, c: 0 } });
    assert.deepEqual(read(q(), '{"a":0.8,"b":0.1,"c":0.1}'), { valid: true, scores: { a: 0.8, b: 0.1, c: 0.1 } });
    assert.equal(read(q(), { a: 0.98, b: 0.01, c: 0.01 }).valid, true);
    assert.equal(read(q(), { a: 1.01, b: -0.01, c: 0 }).valid, false);
    assert.equal(read(q(), { a: 1.02, b: 0.01, c: -0.01 }).valid, false);
  });
  test("refuses a total far from 1, unknown, missing, repeated or bad scores without repairing", () => {
    const bad: unknown[] = [
      { a: 1.1, b: 0.2, c: 0 },
      { a: 0.5, b: 0.5, z: 0 },
      { a: 0.5, b: 0.5 },
      { a: 0.5, b: 0.6, c: 0 },
      { a: -0.1, b: 1.1, c: 0 },
      { a: 1.2, b: -0.2, c: 0 },
      { a: "0.9", b: 0.1, c: 0 },
      { a: Number.NaN, b: 0.5, c: 0.5 },
      '{"a":0.5,"a":0.5,"b":0.5}',
      '{"a":0.9,"b":0.1,"c":0',
      "[0.5,0.5,0]",
      null,
      undefined,
      42,
    ];
    for (const a of bad) {
      const r = read(q(), a);
      assert.equal(r.valid, false, JSON.stringify(a));
      if (!r.valid) assert.ok(r.reason.length > 0);
    }
    assert.equal(read(q(), { a: 1.1, b: 0.2, c: 0 }).valid, false);
  });
});

describe("decide", () => {
  test("picks the winner when sure and at least 0.1 ahead", () => {
    assert.deepEqual(decide(q(), { a: 0.9, b: 0.1, c: 0 }), { option: "a", sure: true, decidedByModel: true, reason: null });
    assert.equal(decide(q("sort", 0.5), { a: 0.55, b: 0.45, c: 0 }).option, "a");
    assert.equal(decide(q("sort", 0.7), { a: 0.7, b: 0.2, c: 0.1 }).option, "a");
  });
  test("gives the safe option with the reason when not sure, tied or too close", () => {
    assert.deepEqual(decide(q(), { a: 0.55, b: 0.45, c: 0 }), {
      option: "b", sure: false, decidedByModel: false, reason: "not sure: 0.55, needs 0.7",
    });
    const tie = decide(q("sort", 0.5), { a: 0.5, b: 0.5, c: 0 });
    assert.equal(tie.option, "b");
    assert.equal(tie.sure, false);
    assert.match(tie.reason!, /^not sure: 0\.5/);
    const close = decide(q("sort", 0.5), { a: 0.54, b: 0.46, c: 0 });
    assert.equal(close.option, "b");
    assert.equal(close.sure, false);
    assert.match(close.reason!, /0\.1 ahead/);
  });
  test("missing or broken answers go to the safe option, not decided by the model", () => {
    const missing = decide(q(), undefined);
    assert.equal(missing.option, "b");
    assert.equal(missing.sure, false);
    assert.equal(missing.decidedByModel, false);
    assert.equal(missing.reason, "answer is not an object of option scores");
    const broken = decide(q(), { a: 0.7, b: 0.6, c: 0 });
    assert.equal(broken.option, "b");
    assert.equal(broken.decidedByModel, false);
    assert.match(broken.reason!, /add up to 1\.3/);
    assert.equal(decide(q(), { a: 0.9, b: 0.1, z: 0 }).option, "b");
  });
});

describe("score", () => {
  const rec = (option: string, sure: boolean, chosen: string): Tally => ({ option, sure, chosen });
  test("fewer than 20 records is too few to say", () => {
    assert.deepEqual(score([]), { status: "too few to say", count: 0, need: 20 });
    const nineteen = Array.from({ length: 19 }, () => rec("a", true, "a"));
    assert.deepEqual(score(nineteen), { status: "too few to say", count: 19, need: 20 });
  });
  test("reports right when sure, not sure, and sure and wrong", () => {
    const records: Tally[] = [
      ...Array.from({ length: 10 }, () => rec("a", true, "a")),
      ...Array.from({ length: 4 }, () => rec("b", false, "a")),
      ...Array.from({ length: 4 }, () => rec("a", true, "b")),
      ...Array.from({ length: 2 }, () => rec("b", false, "b")),
    ];
    const s = score(records);
    assert.equal(s.status, "scored");
    if (s.status !== "scored") return;
    assert.equal(s.count, 20);
    assert.equal(s.rightWhenSure, 10);
    assert.equal(s.notSure, 6);
    assert.equal(s.sureAndWrong, 4);
    assert.equal(s.sure, 14);
    assert.equal(s.rightWhenSureRate, 10 / 14);
    assert.equal(s.notSureRate, 6 / 20);
    assert.equal(s.sureAndWrongRate, 4 / 20);
  });
  test("never sure gives a null right-when-sure rate, and bad records throw", () => {
    const s = score(Array.from({ length: 20 }, () => rec("b", false, "a")));
    assert.equal(s.status, "scored");
    if (s.status === "scored") assert.equal(s.rightWhenSureRate, null);
    assert.throws(() => score([{ option: "a", sure: "yes", chosen: "a" } as never]));
    assert.throws(() => score("nope" as never));
  });
});

test("a big question is never decided by a model, however sure it is (review)", () => {
  for (const kind of ["merge", "approve", "deploy", "pay", "engineering number", "something new"]) {
    const q = question("q", "Do it?", [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], { kind, sure: 0.7, safe: "no" });
    const d = decide(q, { yes: 1, no: 0 });
    assert.deepEqual([d.option, d.decidedByModel], ["no", false]); assert.match(d.reason!, /a person decides this/);
  }
});
