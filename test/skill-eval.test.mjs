// Skill check with held-out examples tests (runway 159, part 1, issue #350).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERDICT_HARMS,
  VERDICT_HELPS,
  VERDICT_NOT_VALID,
  VERDICT_NO_DIFF,
  VERDICT_TOO_FEW,
  evaluateSkill,
  formatEvalSummary,
  loadResultsFolder,
} from "../scripts/skill-eval.mjs";

function heldTask(id, withoutRuns, withRuns, prompt = `Unique held task text for ${id}`) {
  return { id, set: "held-out", prompt, withoutRuns, withRuns };
}

test("proof: a skill that only helps on practice tasks is 'no difference'", async () => {
  const res = await evaluateSkill({
    k: 2,
    tasks: [
      { id: "p1", set: "practice", withoutRuns: [false, false], withRuns: [true, true] },
      heldTask("h1", [true, true], [true, true]),
      heldTask("h2", [true, true], [true, true]),
      heldTask("h3", [false, false], [false, false]),
      heldTask("h4", [false, false], [false, false]),
      heldTask("h5", [true, true], [true, true]),
    ],
  });
  assert.equal(res.verdict, VERDICT_NO_DIFF);
  assert.equal(res.practiceTotal, 1);
  assert.equal(res.heldOutTotal, 5);
});

test("proof: a skill that breaks a passing task is named even when total goes up", async () => {
  const res = await evaluateSkill({
    k: 1,
    tasks: [
      heldTask("regressed-one", [true], [false]),
      heldTask("h2", [false], [true]),
      heldTask("h3", [false], [true]),
      heldTask("h4", [true], [true]),
      heldTask("h5", [true], [true]),
    ],
  });
  assert.equal(res.verdict, VERDICT_HELPS);
  assert.deepEqual(res.harmed, ["regressed-one"]);
  assert.match(formatEvalSummary(res), /regressed-one/);
});

test("proof: four held-out tasks are 'too few'", async () => {
  const res = await evaluateSkill({
    k: 1,
    tasks: [
      heldTask("h1", [false], [true]),
      heldTask("h2", [false], [true]),
      heldTask("h3", [false], [true]),
      heldTask("h4", [false], [true]),
    ],
  });
  assert.equal(res.verdict, VERDICT_TOO_FEW);
});

test("proof: a held-out task copied into SKILL.md makes it 'not valid'", async () => {
  const dir = mkdtempSync(join(tmpdir(), "se-"));
  try {
    mkdirSync(join(dir, "skill"), { recursive: true });
    const secretPrompt = "Calculate the quarterly invoice variance for customer Alpha.";
    writeFileSync(join(dir, "skill", "SKILL.md"), `# Skill\nExample: ${secretPrompt}\n`, "utf8");
    writeFileSync(
      join(dir, "results.json"),
      JSON.stringify({
        k: 1,
        tasks: [
          heldTask("h1", [false], [true], secretPrompt),
          heldTask("h2", [false], [true]),
          heldTask("h3", [false], [true]),
          heldTask("h4", [false], [true]),
          heldTask("h5", [false], [true]),
        ],
      }),
      "utf8",
    );
    const { data, skillFiles } = loadResultsFolder(dir);
    const res = await evaluateSkill(data, skillFiles);
    assert.equal(res.verdict, VERDICT_NOT_VALID);
    assert.equal(res.leaks.length, 1);
    assert.equal(res.leaks[0].file, "SKILL.md");
    assert.equal(res.leaks[0].taskId, "h1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proof: a missing run is not a pass", async () => {
  const res = await evaluateSkill({
    k: 2,
    tasks: [
      heldTask("h1", [true, true], [true]), // run 2 missing -> fail
      heldTask("h2", [true, true], [true, true]),
      heldTask("h3", [true, true], [true, true]),
      heldTask("h4", [true, true], [true, true]),
      heldTask("h5", [true, true], [true, true]),
    ],
  });
  assert.equal(res.verdict, VERDICT_HARMS);
  assert.equal(res.withPassed, 4);
  assert.deepEqual(res.harmed, ["h1"]);
});

test("break: empty input and concurrent evaluations", async () => {
  const [a, b] = await Promise.all([
    evaluateSkill({ tasks: [] }),
    evaluateSkill({ k: 1, tasks: [heldTask("only-1", [true], [true])] }),
  ]);
  assert.equal(a.verdict, VERDICT_TOO_FEW);
  assert.equal(b.verdict, VERDICT_TOO_FEW);
});

test("review: a missing baseline run never flatters the skill, a stated k hides nothing, bad lists stop", async () => {
  const task = (id, without, w, set = "held-out") => ({ id, set, prompt: `do the thing number ${id}`, without, with: w });
  const five = [1, 2, 3, 4, 5].map((n) => task(`t-${n}`, [true, true], [true, true]));
  const gap = await evaluateSkill({ tasks: [...five, task("gap", [true], [true, true])] });
  assert.equal(gap.verdict, "no difference");
  assert.deepEqual(gap.noBaseline, ["gap"]);
  assert.equal(gap.leakChecked, false);
  assert.match(formatEvalSummary(gap), /Not checked/);
  const late = await evaluateSkill({ k: 1, tasks: [...five.slice(1), task("t-1", [true, true], [true, false])] });
  assert.deepEqual(late.harmed, ["t-1"]);
  await assert.rejects(() => evaluateSkill({ tasks: [five[0], five[0]] }), /twice/);
  await assert.rejects(() => evaluateSkill({ tasks: [task("x", [true], [true], "held-uot")] }), /unknown set/);
});
