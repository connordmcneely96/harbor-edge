// #493 (runway 43, part 1): bake-off between two set-ups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentView, configFor, judgeView, makeJobs as pickJobs } from "../scripts/bake-off-jobs.mjs";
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
  const a = summarizeSetup({ name: "A", cost: 1, runs: { ...nine, j1: [true], j2: [false], j3: [false] } });
  const b = summarizeSetup({ name: "B", cost: 1, runs: { ...nine, j1: [false], j2: [true], j3: [true] } });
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

// ---- part 2 (#618) ----
const cand = (n, extra = {}) => ({
  number: n, request: `order ${n}`, baseCommit: "abcdef" + String(n).padStart(2, "0"),
  mergeCommit: "fedcba12", testFiles: [`test/t${n}.test.mjs`], checkCommand: "npm test", ...extra,
});
const many = (n) => Array.from({ length: n }, (_, i) => cand(i + 1));
const pair = (model, setup, runs, extra = {}) => ({ model, setup, cost: 1, config: configFor(pickJobs(many(10), () => false).jobs), runs, ...extra });
const ten = (v) => Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`j${i}`, v(i)]));
const P = (cost = 0.1) => ({ result: "pass", cost, timeMs: 1000 });

test("proof: a job whose test already passes on old code is refused, and the reason is printed", () => {
  const r = pickJobs(many(12), (c) => c.number === 3 ? true : c.number === 4 ? null : false);
  assert.equal(r.jobs.length, 10);
  assert.equal(r.jobs.some((j) => j.id === "pr-3" || j.id === "pr-4"), false);
  assert.deepEqual(r.leftOut.filter((l) => l.id === "pr-3" || l.id === "pr-4").map((l) => l.reason),
    ["tests already pass on the old code", "could not run the tests on the old code"]);
});

test("proof: the job list is the same when made twice, whatever the input order", () => {
  const a = pickJobs(many(14), () => false);
  const b = pickJobs([...many(14)].reverse(), () => false);
  assert.deepEqual(a, b);
});

test("break: empty, odd and private inputs to makeJobs", () => {
  assert.equal(pickJobs([], () => false).status, "nothing found");
  assert.equal(pickJobs(null, () => false).status, "could not read");
  const r = pickJobs([null, cand("../x|y"), cand(5, { private: true }), cand(6, { testFiles: [] }), cand(7, { baseCommit: "" }), cand(7), cand(7)], () => false);
  assert.equal(r.jobs.length, 1);
  assert.equal(r.leftOut.length, 6);
  assert.equal(pickJobs([cand(1)], () => { throw new Error("x"); }).jobs.length, 0);
});

test("proof: the agent's view has no tests and no fix", () => {
  const j = pickJobs(many(1), () => false).jobs[0];
  const view = JSON.stringify(agentView(j));
  assert.equal(view.includes("fedcba12"), false);
  assert.equal(view.includes("t1.test"), false);
  assert.equal(view.includes("npm test"), false);
  assert.match(JSON.stringify(judgeView(j)), /t1\.test/);
});

test("proof: a result with another model in the middle is not counted", () => {
  const runs = ten((i) => (i === 0 ? { result: "pass", model: "other-model" } : P()));
  const a = summarizeSetup(pair("m1", "s1", runs));
  assert.equal(a.jobs.j0, "not counted");
  assert.equal(a.passedCount, 9);
  const b = summarizeSetup(pair("m1", "s2", ten(() => P())));
  const d = decide(a, b);
  assert.equal(d.verdict, "can't tell");
  assert.deepEqual(d.notCounted, ["j0"]);
});

test("proof: a tie says tie", () => {
  const a = summarizeSetup(pair("m1", "s1", ten(() => P())));
  const b = summarizeSetup(pair("m1", "s2", ten(() => P())));
  assert.equal(decide(a, b).verdict, "tie");
});

test("proof: a crash is no score, not zero and not a fail; fewer than ten gives no winner", () => {
  const runs = ten((i) => (i === 0 ? { result: "crash" } : P()));
  const a = summarizeSetup(pair("m1", "s1", runs));
  const b = summarizeSetup(pair("m1", "s2", ten((i) => (i === 0 ? { result: "fail", failure: "tests failed" } : P()))));
  assert.deepEqual(a.noScoreIds, ["j0"]);
  assert.equal(a.failedIds.length, 0);
  const d = decide(a, b);
  assert.equal(d.verdict, "can't tell");
  assert.deepEqual(d.noScore, ["j0"]);
  const rep = formatReport(a, b, d);
  assert.match(rep, /crashed: no score/);
  assert.match(rep, /tests failed/);
});

test("proof: different time limit or machine is not compared; one side missing it is not on record", () => {
  const a = summarizeSetup(pair("m1", "s1", ten(() => P())));
  const b = summarizeSetup(pair("m1", "s2", ten(() => P()), { config: { ...a.config, machine: "big" } }));
  assert.match(decide(a, b).reason, /machine differs/);
  const c = summarizeSetup(pair("m1", "s2", ten(() => P()), { config: { ...a.config, seed: undefined } }));
  assert.match(decide(a, c).reason, /seed is not on record/);
});

test("break: a result naming only a model, an unknown result word, and missing cost", () => {
  const half = summarizeSetup({ model: "m1", runs: ten(() => P()) });
  assert.equal(decide(half, half).verdict, "can't tell");
  const odd = summarizeSetup(pair("m1", "s1", { j0: { result: "banana" }, j1: 7 }));
  assert.deepEqual(odd.unreadableIds, ["j0", "j1"]);
  const noCost = summarizeSetup({ model: "m", setup: "s", runs: { j0: { result: "pass" } } });
  assert.equal(noCost.cost, null);
  assert.equal(noCost.costPerPass, null);
  const sum = summarizeSetup({ model: "m", setup: "s", runs: { j0: P(0.25), j1: P(0.5) } });
  assert.equal(sum.cost, 0.75);
});

test("review: a job counts only when its test fails on the old code and passes on the fix", async () => {
  const { checkOnOldCode } = await import("../scripts/bake-off-jobs.mjs");
  const { execFileSync } = await import("node:child_process"), fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bo-test-")), g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: d, encoding: "utf8" }).trim();
  try {
    g("init", "-q"); fs.writeFileSync(path.join(d, "v"), "old"); g("add", "-A"); g("commit", "-qm", "1"); const base = g("rev-parse", "HEAD");
    fs.writeFileSync(path.join(d, "v"), "new"); fs.writeFileSync(path.join(d, "t.sh"), "grep -q new v"); g("add", "-A"); g("commit", "-qm", "2"); const fix = g("rev-parse", "HEAD");
    const c = (checkCommand) => checkOnOldCode(d)({ number: 1, baseCommit: base, mergeCommit: fix, testFiles: ["t.sh"], checkCommand });
    assert.deepEqual([c("sh t.sh"), c("true"), c("exit 1"), c("no-such-cmd-x")], [false, true, "broken", null]);
    assert.equal(g("worktree", "list").split("\n").length, 1); assert.equal(g("status", "--porcelain"), "");
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
