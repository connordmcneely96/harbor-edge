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

// ---- runway 159, part 2: results folders, the start question, verdicts in the registry ----
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluateTriggers, readRecord, TRIGGERS_MISFIRES, TRIGGERS_NOT_TRIED, TRIGGERS_RIGHT, TRIGGERS_TOO_FEW } from "../scripts/skill-eval.mjs";
import { buildRegistry, evalFacts } from "../scripts/build-registry.mjs";
import { fingerprintOf } from "../scripts/skill-pins.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const asks = (prefix, n, started) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i + 1}`, started }));

test("triggers: none is 'not tried'; fewer than three each is 'too few'; a miss and a wrong start are named", () => {
  assert.equal(evaluateTriggers(undefined).status, TRIGGERS_NOT_TRIED);
  assert.equal(evaluateTriggers({}).status, TRIGGERS_NOT_TRIED);
  assert.equal(evaluateTriggers({ shouldStart: asks("s", 3, true), shouldNotStart: asks("n", 2, false) }).status, TRIGGERS_TOO_FEW);
  assert.equal(evaluateTriggers({ shouldStart: asks("s", 3, true), shouldNotStart: asks("n", 3, false) }).status, TRIGGERS_RIGHT);
  const bad = evaluateTriggers({
    shouldStart: [...asks("s", 2, true), { id: "s3", started: false }],
    shouldNotStart: [{ id: "n1", started: true }, ...asks("m", 2, false)],
  });
  assert.equal(bad.status, TRIGGERS_MISFIRES);
  assert.deepEqual(bad.missed, ["s3"]);
  assert.deepEqual(bad.wrongStart, ["n1"]);
});

test("triggers: a list that cannot be read throws; it is never 'not tried' or 'fine'", () => {
  assert.throws(() => evaluateTriggers("yes"), /object/);
  assert.throws(() => evaluateTriggers({ shouldStart: "x" }), /list/);
  assert.throws(() => evaluateTriggers({ shouldStart: [{ id: "a", started: "true" }] }), /true or false/);
  assert.throws(() => evaluateTriggers({ shouldStart: [{ started: true }] }), /no id/);
  assert.throws(() => evaluateTriggers({ shouldStart: [{ id: "a", started: true }], shouldNotStart: [{ id: "a", started: false }] }), /twice/);
});

test("evaluateSkill carries the start question and the summary says it", async () => {
  const held = ["h1", "h2", "h3", "h4", "h5"].map((id) => heldTask(id, [true], [true]));
  const res = await evaluateSkill({ tasks: held, triggers: { shouldStart: asks("s", 3, true), shouldNotStart: asks("n", 3, false) } });
  assert.equal(res.triggers.status, TRIGGERS_RIGHT);
  assert.match(formatEvalSummary(res), /Starts when it should: starts when it should/);
  assert.equal((await evaluateSkill({ tasks: held })).triggers.status, TRIGGERS_NOT_TRIED);
});

test("record: fingerprint, who and model must all be on record", () => {
  const fp = "a".repeat(64);
  assert.deepEqual(readRecord({ fingerprint: fp.toUpperCase(), ranBy: " Ann ", model: "m1" }), { fingerprint: fp, ranBy: "Ann", model: "m1" });
  assert.throws(() => readRecord({ ranBy: "a", model: "m" }), /fingerprint/);
  assert.throws(() => readRecord({ fingerprint: "abc", ranBy: "a", model: "m" }), /fingerprint/);
  assert.throws(() => readRecord({ fingerprint: fp, model: "m" }), /ranBy/);
  assert.throws(() => readRecord({ fingerprint: fp, ranBy: "a" }), /model/);
});

// A made-up root with one made-up skill and made-up results: every verdict, a changed skill, a bad folder.
function fakeRoot(results, skillText = "A made-up skill.") {
  const root = mkdtempSync(join(tmpdir(), "skill-evals-"));
  mkdirSync(join(root, "skills/made-up"), { recursive: true });
  writeFileSync(join(root, "skills/made-up/SKILL.md"), `---\nname: made-up\ndescription: ${skillText}\n---\n`);
  mkdirSync(join(root, "docs/skill-evals/made-up"), { recursive: true });
  if (results !== undefined) writeFileSync(join(root, "docs/skill-evals/made-up/results.json"), typeof results === "string" ? results : JSON.stringify(results));
  return root;
}
const tasksFor = (pairs) => pairs.map(([w, x], i) => heldTask(`h${i + 1}`, [w], [x]));
const T = true, F = false;

test("proof: a made-up results folder gives each verdict in the registry build", async () => {
  const cases = {
    helps: tasksFor([[F, T], [T, T], [T, T], [T, T], [T, T]]),
    "no difference": tasksFor([[T, T], [T, T], [T, T], [T, T], [T, T]]),
    harms: tasksFor([[T, F], [T, T], [T, T], [T, T], [T, T]]),
    "too few": tasksFor([[T, T], [T, T]]),
  };
  for (const [want, tasks] of Object.entries(cases)) {
    const root = fakeRoot(undefined);
    try {
      writeFileSync(join(root, "docs/skill-evals/made-up/results.json"), JSON.stringify({ fingerprint: fingerprintOf(join(root, "skills/made-up")), ranBy: "Ann", model: "m1", tasks }));
      const f = await evalFacts("skills", "made-up", root);
      assert.equal(f.evalVerdict, want);
      assert.equal(f.evalTriggers, "not tried");
      assert.equal(f.evalRanBy, "Ann");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // not valid: a held-out task copied into the skill
  const root = fakeRoot(undefined, "Unique held task text for h1 copied here");
  try {
    writeFileSync(join(root, "docs/skill-evals/made-up/results.json"), JSON.stringify({ fingerprint: fingerprintOf(join(root, "skills/made-up")), ranBy: "Ann", model: "m1", tasks: cases.helps }));
    assert.equal((await evalFacts("skills", "made-up", root)).evalVerdict, "not valid");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("proof: a results folder that cannot be read is an error, not 'not tested' and not a verdict", async () => {
  for (const bad of [undefined, "{not json", { ranBy: "a", model: "m", tasks: [] }, { skill: "other", fingerprint: "a".repeat(64), ranBy: "a", model: "m", tasks: [] }]) {
    const root = fakeRoot(bad);
    try {
      const f = await evalFacts("skills", "made-up", root);
      assert.equal(f.evalVerdict, undefined);
      assert.ok(f.evalError, JSON.stringify(bad));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  assert.deepEqual(await evalFacts("skills", "no-such-skill", ROOT), {});
});

test("npm test: every results folder can be read and names a skill that exists", async () => {
  const dir = join(ROOT, "docs/skill-evals");
  const reg = await buildRegistry();
  const ids = new Set(reg.skills.map((s) => s.id));
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.isFile() && d.name === "README.md") continue;
    assert.ok(d.isDirectory(), `docs/skill-evals/${d.name} is not a results folder`);
    assert.ok(ids.has(d.name), `docs/skill-evals/${d.name} is for a skill that is gone: ${d.name}`);
    assert.ok(existsSync(join(dir, d.name, "results.json")), `docs/skill-evals/${d.name} has no results.json`);
    const entry = reg.skills.find((s) => s.id === d.name);
    assert.equal(entry.evalError, undefined, `docs/skill-evals/${d.name}: ${entry.evalError}`);
    assert.ok(entry.evalVerdict, d.name);
  }
  assert.ok(readFileSync(join(dir, "README.md"), "utf8").split("\n").length < 60);
});
