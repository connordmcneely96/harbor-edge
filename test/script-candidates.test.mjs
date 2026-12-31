// #424 (runway 171, part 1): find the routines that could be a plain script.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findCandidates, formatReport } from "../scripts/script-candidates.mjs";

const makeRun = (id, routine, steps, extra = {}) => ({
  id,
  routine,
  steps,
  tools: ["fetch"],
  result: "ok",
  cost: 0.1,
  ...extra,
});

test("proof: nine alike and one different is a candidate and shows the different run", () => {
  const runs = [
    ...Array.from({ length: 9 }, (_, i) => makeRun(`r-${i + 1}`, "daily-digest", ["fetch", "parse", "post"])),
    makeRun("r-10", "daily-digest", ["fetch", "retry", "post"]),
  ];
  const report = findCandidates(runs);
  assert.equal(report.status, "ok");
  const r = report.routines[0];
  assert.equal(r.status, "candidate");
  assert.equal(r.matchingRuns, 9);
  assert.equal(r.runs, 10);
  assert.equal(r.ruleCheck, "looks rule-based");
  assert.equal(r.different.length, 1);
  assert.equal(r.different[0].id, "r-10");
  assert.match(formatReport(report), /r-10/);
});

test("proof: nine runs are too few", () => {
  const runs = Array.from({ length: 9 }, (_, i) => makeRun(`r-${i + 1}`, "short-job", ["a", "b"]));
  assert.equal(findCandidates(runs).routines[0].status, "too few");
});

test("proof: same steps in another order do not count as alike", () => {
  const runs = [
    ...Array.from({ length: 5 }, (_, i) => makeRun(`a-${i}`, "reorder", ["read", "write"])),
    ...Array.from({ length: 5 }, (_, i) => makeRun(`b-${i}`, "reorder", ["write", "read"])),
  ];
  const report = findCandidates(runs);
  assert.equal(report.routines[0].status, "not alike enough");
  assert.equal(report.routines[0].matchingRuns, 5);
});

test("proof: no cost on record is cost not known, never 0", () => {
  const runs = Array.from({ length: 10 }, (_, i) =>
    makeRun(`r-${i}`, "no-price", ["step1", "step2"], { cost: undefined }),
  );
  const report = findCandidates(runs);
  assert.equal(report.routines[0].costKnown, false);
  assert.equal(report.routines[0].costPerMonth, "cost not known");
  assert.equal(formatReport(report).includes("$0"), false);
});

test("break cases: empty input, bad input, and odd routine names", () => {
  assert.equal(findCandidates([]).status, "nothing found");
  assert.equal(findCandidates(null).status, "could not read");
  assert.equal(findCandidates([{ routine: "bad" }]).status, "not on record");
  const runs = Array.from({ length: 10 }, (_, i) => makeRun(`r-${i}`, "odd\nname‮", ["x"]));
  const report = findCandidates(runs);
  assert.doesNotMatch(report.routines[0].routine, /[\n‮]/);
});

test("review: runs nobody can read are counted, so ten good ones out of fifty are not 100% alike", () => {
  const runs = [...Array.from({ length: 10 }, () => ({ routine: "d", steps: ["a"] })), ...Array.from({ length: 40 }, () => ({ routine: "d" })), null];
  const rep = findCandidates(runs), r = rep.routines[0];
  assert.deepEqual([r.status, r.unreadableRuns, r.alikeText, rep.unreadableRuns], ["not alike enough", 40, "10/50 (20%)", 41]);
  assert.match(formatReport(rep), /40 that could not be read/);
});
