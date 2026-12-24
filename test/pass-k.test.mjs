import test from "node:test";
import assert from "node:assert/strict";
import { passK, formatReport } from "../scripts/pass-k.mjs";

const cases = [{ id: "a", input: 1 }, { id: "b", input: 2 }];
const steady = () => true;
const flaky = (input, { run }) => !(input === 2 && run === 3);

test("a case passes only if all k runs pass", async () => {
  const r = await passK({ candidates: { steady, flaky }, cases, k: 5 });
  assert.equal(r.steady.passK, 1);
  assert.equal(r.flaky.passK, 0.5);
  assert.deepEqual(r.flaky.cases[1].failedRuns, [3]);
  assert.equal(r.flaky.cases[1].firstFailedRun, 3);
});

test("each run gets a fresh session; throws count as failures", async () => {
  const seen = new Set();
  const r = await passK({
    candidates: { c: (_i, { session }) => { assert.ok(!seen.has(session)); seen.add(session); if (seen.size === 2) throw new Error("x"); return true; } },
    cases: [{ id: "a" }], k: 3,
  });
  assert.equal(seen.size, 3);
  assert.deepEqual(r.c.cases[0].failedRuns, [2]);
});

test("report names pass^k and the failing run; bad k rejected", async () => {
  const text = formatReport(await passK({ candidates: { steady, flaky }, cases, k: 4 }));
  console.log(text);
  assert.match(text, /steady: pass\^4 = 1\.00/);
  assert.match(text, /flaky: pass\^4 = 0\.50/);
  assert.match(text, /FAIL b: run 3 of 4/);
  await assert.rejects(passK({ candidates: {}, cases, k: 0 }), RangeError);
});

test("only true or { pass: true } passes; an error reply or a word does not", async () => {
  const replies = [{ error: "timeout" }, "fail", { pass: "false" }, 1, null, undefined, { pass: false }];
  for (const reply of replies) {
    const r = await passK({ candidates: { c: () => reply }, cases: [{ id: "a" }], k: 1 });
    assert.equal(r.c.passK, 0, JSON.stringify(reply));
  }
  const good = await passK({ candidates: { c: async () => ({ pass: true }) }, cases: [{ id: "a" }], k: 2 });
  assert.equal(good.c.passK, 1);
});

test("a run that changes its input does not change the next run's", async () => {
  const once = (input) => input.items.pop() === "x";
  const r = await passK({ candidates: { once }, cases: [{ id: "a", input: { items: ["x"] } }], k: 3 });
  assert.equal(r.once.passK, 1);
});

test("1.00 is never shown while a case fails", async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, input: i }));
  const text = formatReport(await passK({ candidates: { near: (i) => i !== 7 }, cases: many, k: 1 }));
  assert.match(text, /pass\^1 = 0\.99 \(299\/300 cases\)/);
});
