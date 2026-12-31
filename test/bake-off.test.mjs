// #493 (runway 43, part 1): bake-off between two set-ups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, formatReport, readJobs, summarizeSetup, validateJobs } from "../scripts/bake-off.mjs";

/** Nine more jobs both sides pass, so that ten are compared. */
const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`same-${i}`, [true]]));

function makeJobs(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i + 1}`,
    request: `SUPER SECRET REQUEST TEXT ${i + 1}`,
    commit: "abc1234",
    checkCommand: "npm test",
    timeLimitMs: 10000,
  }));
}

test("proof: B with two more passes and one broken is not taken", () => {
  const a = summarizeSetup({ name: "A", cost: 1, runs: { j1: [true], j2: [false], j3: [false] } });
  const b = summarizeSetup({ name: "B", cost: 1, runs: { j1: [false], j2: [true], j3: [true] } });
  const d = decide(a, b);
  assert.equal(d.verdict, "stay with A");
  assert.deepEqual(d.broken, ["j1"]);
  assert.deepEqual(d.gained, ["j2", "j3"]);
});

test("proof: a job not run is not a fail and not a pass", () => {
  const a = summarizeSetup({ name: "A", cost: 1, runs: { j1: [true], j2: [] } });
  const b = summarizeSetup({ name: "B", cost: 1, runs: { j1: [true], j2: [true] } });
  assert.equal(a.jobs.j2, "not run");
  assert.equal(a.totalKnown, 1);
  const d = decide(a, b);
  assert.deepEqual(d.notRun, ["j2"]);
  assert.equal(d.gained.length, 0);
});

test("proof: nine jobs are refused and ten valid jobs pass", () => {
  const nine = validateJobs(makeJobs(9));
  assert.equal(nine.ok, false);
  assert.match(nine.errors.join(" "), /at least 10/);
  const ten = validateJobs(makeJobs(10));
  assert.equal(ten.ok, true);
  assert.equal(JSON.stringify(ten).includes("SUPER SECRET"), false);
});

test("proof: a job without a starting commit is refused", () => {
  const jobs = makeJobs(10);
  delete jobs[0].commit;
  const r = validateJobs(jobs);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(" "), /starting commit/);
});

test("proof: readJobs enforces ten jobs and commits from a folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "bake-"));
  try {
    for (const j of makeJobs(10)) writeFileSync(join(dir, `${j.id}.json`), JSON.stringify(j));
    const ok = readJobs(dir);
    assert.equal(ok.ok, true);
    assert.equal(JSON.stringify(ok).includes("SUPER SECRET"), false);
    const j = makeJobs(10)[0];
    delete j.commit;
    writeFileSync(join(dir, "job-1.json"), JSON.stringify(j));
    assert.match(readJobs(dir).errors.join(" "), /starting commit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proof: equal passes with an unknown cost is can't tell", () => {
  const a = summarizeSetup({ name: "A", cost: 2.0, runs: { ...nine, j1: [true] } });
  const b = summarizeSetup({ name: "B", runs: { ...nine, j1: [true] } });
  const d = decide(a, b);
  assert.equal(d.verdict, "can't tell");
  assert.match(d.reason, /cost is not on record/i);
});

test("proof: no request text is in the report", () => {
  const secret = "CONFIDENTIAL_REQUEST_TEXT_XYZ";
  const a = summarizeSetup({ name: "A", cost: 1, request: secret, runs: { ...nine, j1: [true] } });
  const b = summarizeSetup({ name: "B", cost: 0.5, request: secret, runs: { ...nine, j1: [true] } });
  const report = formatReport(a, b, decide(a, b));
  assert.equal(report.includes(secret), false);
  assert.match(report, /Decision: take B/);
});

test("break cases: empty and unreadable inputs", () => {
  assert.equal(decide(null, null).verdict, "can't tell");
  assert.equal(summarizeSetup({}).status, "not on record");
  assert.equal(summarizeSetup({ runs: {} }).status, "nothing found");
});

test("review: fewer than ten jobs run on both sides decides nothing, and costs of different jobs are not compared", () => {
  const S = (name, cost, runs) => summarizeSetup({ name, cost, runs });
  assert.equal(decide(S("A", 1, { j1: [false], j2: [true] }), S("B", 1, { j1: [true] })).verdict, "can't tell");
  assert.equal(decide(S("A", 1, { ...nine, j1: [false] }), S("B", 9, { ...nine, j1: [true] })).verdict, "take B");
  const d = decide(S("A", 5, { ...nine, j1: [true], j2: [true] }), S("B", 1, { ...nine, j1: [true] }));
  assert.equal(d.verdict, "can't tell"); assert.match(d.reason, /same jobs/);
});
