// Runway 178 (part 1): tests for scripts/skill-pins.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NO_LIST_YET,
  NO_TEST_ON_RECORD,
  NOT_APPROVED_FOR_VERSION,
  buildPinList,
  checkPins,
  serializePinList,
} from "../scripts/skill-pins.mjs";

function makeTemp(prefix = "skill-pins-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("two runs produce identical bytes and no proof reads 'no test on record'", () => {
  const dir = makeTemp();
  try {
    mkdirSync(join(dir, "beta"), { recursive: true });
    mkdirSync(join(dir, "alpha"), { recursive: true });
    writeFileSync(join(dir, "beta", "SKILL.md"), "license: MIT\nhello\n");
    writeFileSync(join(dir, "alpha", "SKILL.md"), "alpha skill\n");
    const a = serializePinList(buildPinList(dir, { date: "2026-12-31", approvedBy: "Connor" }));
    const b = serializePinList(buildPinList(dir, { date: "2026-12-31", approvedBy: "Connor" }));
    assert.equal(a, b);
    const parsed = JSON.parse(a);
    assert.deepEqual(parsed.skills.map((s) => s.name), ["alpha", "beta"]);
    assert.equal(parsed.skills[0].proof, NO_TEST_ON_RECORD);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("changing one letter names that skill and file, keeping old approval", () => {
  const dir = makeTemp();
  try {
    const skillsDir = join(dir, "skills");
    const pinsFile = join(dir, "pins.json");
    mkdirSync(join(skillsDir, "my-skill"), { recursive: true });
    writeFileSync(join(skillsDir, "my-skill", "SKILL.md"), "hello world\n");
    const list = buildPinList(skillsDir, { date: "2026-12-31", approvedBy: "Connor" });
    writeFileSync(pinsFile, serializePinList(list));
    assert.equal(checkPins(skillsDir, pinsFile).exitCode, 0);
    writeFileSync(join(skillsDir, "my-skill", "SKILL.md"), "hello worlD\n");
    const res = checkPins(skillsDir, pinsFile);
    assert.equal(res.exitCode, 3);
    assert.equal(res.changedSkills.length, 1);
    assert.equal(res.changedSkills[0].name, "my-skill");
    assert.deepEqual(res.changedSkills[0].changed, ["SKILL.md"]);
    assert.equal(res.changedSkills[0].approval, NOT_APPROVED_FOR_VERSION);
    assert.equal(res.changedSkills[0].previousApproval.approvedBy, "Connor");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renaming a file with the same content is still reported as a change", () => {
  const dir = makeTemp();
  try {
    const skillsDir = join(dir, "skills");
    const pinsFile = join(dir, "pins.json");
    mkdirSync(join(skillsDir, "s1"), { recursive: true });
    writeFileSync(join(skillsDir, "s1", "a.md"), "same bytes\n");
    writeFileSync(pinsFile, serializePinList(buildPinList(skillsDir, { date: "2026-12-31" })));
    renameSync(join(skillsDir, "s1", "a.md"), join(skillsDir, "s1", "b.md"));
    const res = checkPins(skillsDir, pinsFile);
    assert.equal(res.exitCode, 3);
    assert.deepEqual(res.changedSkills[0].added, ["b.md"]);
    assert.deepEqual(res.changedSkills[0].removed, ["a.md"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing list returns 'no list yet' with exitCode 2, never 'all fine'", () => {
  const dir = makeTemp();
  try {
    const res = checkPins(dir, join(dir, "missing.json"));
    assert.equal(res.exitCode, 2);
    assert.equal(res.status, NO_LIST_YET);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("symlink leaving folder and hidden characters in names are flagged", () => {
  const dir = makeTemp();
  try {
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "secret");
    const skillsDir = join(dir, "skills");
    mkdirSync(join(skillsDir, "s1"), { recursive: true });
    symlinkSync(outside, join(skillsDir, "s1", "escape.txt"));
    writeFileSync(join(skillsDir, "s1", "bad​name.md"), "x");
    const list = buildPinList(skillsDir, { date: "2026-12-31" });
    const warnings = list.skills[0].warnings.map((w) => w.kind);
    assert.ok(warnings.includes("symlink-outside"));
    assert.ok(warnings.includes("hidden-char-name"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review: writing the list again never approves a changed skill, and a broken list is not overwritten", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path"), { spawnSync } = await import("node:child_process");
  const d = mkdtempSync(join(tmpdir(), "pins-")), s = join(d, "skills", "a"), list = join(d, "pins.json"), run = (...x) => spawnSync(process.execPath, ["scripts/skill-pins.mjs", ...x, "--dir", join(d, "skills"), "--file", list], { encoding: "utf8" });
  mkdirSync(s, { recursive: true }); writeFileSync(join(s, "SKILL.md"), "---\nname: a\ndescription: x\n---\none\n");
  assert.equal(run("--write", "--approved-by", "Connor", "--date", "2026-12-31").status, 0); assert.equal(run("--check").status, 0);
  writeFileSync(join(s, "SKILL.md"), "---\nname: a\ndescription: x\n---\ntwo\n"); assert.equal(run("--check").status, 3);
  run("--write"); const again = run("--check"); assert.equal(again.status, 3); assert.deepEqual(JSON.parse(again.stdout).notApproved, ["a"]);
  run("--write"); const e = JSON.parse(readFileSync(list, "utf8")).skills[0]; assert.equal(e.approvedBy, "not approved for this version"); assert.equal(e.previousApproval.approvedBy, "Connor");
  run("--write", "--approved-by", "Kurt"); assert.equal(run("--check").status, 0);
  writeFileSync(list, "{ broken"); assert.equal(run("--write").status, 2); assert.equal(readFileSync(list, "utf8"), "{ broken");
});
