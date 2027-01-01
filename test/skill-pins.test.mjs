// Runway 178 (part 1): tests for scripts/skill-pins.mjs.
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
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
  explainCheck,
  planWrite,
  readRegistryFacts,
  DEFAULT_DIRS,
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
  // Part 2: --write with no name for the changed skill is refused and writes nothing.
  const before = readFileSync(list, "utf8"); const refused = run("--write"); assert.equal(refused.status, 2); assert.match(refused.stderr, /\ba\b/); assert.equal(readFileSync(list, "utf8"), before);
  assert.equal(run("--check").status, 3);
  run("--write", "--approved-by", "Kurt"); assert.equal(run("--check").status, 0);
  writeFileSync(list, "{ broken"); assert.equal(run("--write").status, 2); assert.equal(readFileSync(list, "utf8"), "{ broken");
});

// ---- Runway 178 part 2 ----
const ROOT = new URL("..", import.meta.url).pathname;
const skillTree = (files) => {
  const dir = makeTemp();
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(dir, "skills", p.split("/")[0]), { recursive: true });
    writeFileSync(join(dir, "skills", p), body);
  }
  return { dir, skills: join(dir, "skills"), pins: join(dir, "pins.json") };
};

test("the real skill folders match skills-pins.json (a changed, added or removed skill fails with its name and file)", () => {
  assert.ok(existsSync(join(ROOT, "skills-pins.json")), "skills-pins.json is missing");
  const dirs = DEFAULT_DIRS.map((d) => join(ROOT, d));
  const res = checkPins(dirs, join(ROOT, "skills-pins.json"));
  assert.equal(res.exitCode, 0, explainCheck({ ...res, changedSkills: res.changedSkills.map((s) => ({ ...s, folder: s.folder?.replace(ROOT, "") })) }, DEFAULT_DIRS));
  const saved = JSON.parse(readFileSync(join(ROOT, "skills-pins.json"), "utf8"));
  const reg = readRegistryFacts(join(ROOT, "skills/registry.json"));
  assert.equal(saved.skills.length, Object.keys(reg).length, "every registry skill has a pin");
  for (const p of saved.skills) {
    assert.equal(p.licence, reg[p.name].license || "not on record", p.name);
    assert.ok(typeof p.approvedBy === "string" && p.approvedBy.trim(), `${p.name}: says who approved it, or "not on record"`); // a person's approval must not turn this red
  }
});

test("a changed letter is explained with the skill, the file and how to approve; put back, green", () => {
  const t = skillTree({ "a/SKILL.md": "hello\n", "a/notes.md": "x\n" });
  try {
    assert.equal(planWrite(t.skills, t.pins).ok, true);
    writeFileSync(t.pins, serializePinList(planWrite(t.skills, t.pins).list));
    writeFileSync(join(t.skills, "a", "notes.md"), "y\n");
    const text = explainCheck(checkPins(t.skills, t.pins), [t.skills]);
    assert.match(text, /a changed since checked/);
    assert.match(text, /notes\.md/);
    assert.match(text, /--approve a=<their name>/);
    writeFileSync(join(t.skills, "a", "notes.md"), "x\n");
    assert.equal(checkPins(t.skills, t.pins).exitCode, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("CRLF and LF give the same fingerprint", () => {
  const lf = skillTree({ "a/SKILL.md": "one\ntwo\n" });
  const crlf = skillTree({ "a/SKILL.md": "one\r\ntwo\r\n" });
  try {
    const a = buildPinList(lf.skills).skills[0], b = buildPinList(crlf.skills).skills[0];
    assert.equal(a.fingerprint, b.fingerprint);
    assert.deepEqual(a.files, b.files);
    writeFileSync(lf.pins, serializePinList(buildPinList(lf.skills)));
    assert.equal(checkPins(crlf.skills, lf.pins).exitCode, 0);
    writeFileSync(join(crlf.skills, "a", "SKILL.md"), "one\r\ntwo\r\nthree\r\n");
    assert.equal(checkPins(crlf.skills, lf.pins).exitCode, 3);
  } finally { rmSync(lf.dir, { recursive: true, force: true }); rmSync(crlf.dir, { recursive: true, force: true }); }
});

test("--write names each changed skill: one name for many is refused and lists them; nothing is written", () => {
  const t = skillTree({ "a/SKILL.md": "a\n", "b/SKILL.md": "b\n", "c/SKILL.md": "c\n" });
  try {
    writeFileSync(t.pins, serializePinList(planWrite(t.skills, t.pins).list));
    writeFileSync(join(t.skills, "a", "SKILL.md"), "a2\n");
    writeFileSync(join(t.skills, "b", "SKILL.md"), "b2\n");
    const before = readFileSync(t.pins, "utf8");
    const one = planWrite(t.skills, t.pins, { approvedBy: "Kurt" });
    assert.equal(one.ok, false); assert.match(one.message, /a, b/);
    const half = planWrite(t.skills, t.pins, { approvals: { a: "Kurt" } });
    assert.equal(half.ok, false); assert.match(half.message, /\bb\b/); assert.match(half.message.split("\n")[0], /name before the list is written: b\./);
    assert.equal(planWrite(t.skills, t.pins, { approvals: { c: "Kurt" } }).ok, false, "an unchanged skill cannot be approved");
    assert.equal(planWrite(t.skills, t.pins, { approvals: { a: "  ", b: "Kurt" } }).ok, false, "blank name");
    assert.equal(planWrite(t.skills, t.pins, { approvals: { a: "not on record", b: "Kurt" } }).ok, false);
    assert.equal(planWrite(t.skills, t.pins, { approvals: { a: "Kurt\u202e", b: "Kurt" } }).ok, false, "hidden character in a name");
    assert.equal(readFileSync(t.pins, "utf8"), before);
    const both = planWrite(t.skills, t.pins, { approvals: { a: "Kurt", b: "Connor" }, date: "2027-01-01" });
    assert.equal(both.ok, true);
    const byName = Object.fromEntries(both.list.skills.map((s) => [s.name, s]));
    assert.equal(byName.a.approvedBy, "Kurt"); assert.equal(byName.a.date, "2027-01-01");
    assert.equal(byName.c.date, "not on record", "date stays on the skills nobody approved");
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a new skill needs its own name too; a removed one is listed", () => {
  const t = skillTree({ "a/SKILL.md": "a\n", "b/SKILL.md": "b\n" });
  try {
    writeFileSync(t.pins, serializePinList(planWrite(t.skills, t.pins).list));
    mkdirSync(join(t.skills, "new"), { recursive: true }); writeFileSync(join(t.skills, "new", "SKILL.md"), "n\n");
    rmSync(join(t.skills, "b"), { recursive: true });
    const r = planWrite(t.skills, t.pins);
    assert.equal(r.ok, false); assert.match(r.message, /\bnew\b/);
    const ok = planWrite(t.skills, t.pins, { approvedBy: "Kurt" });
    assert.equal(ok.ok, true); assert.deepEqual(ok.removed, ["b"]); assert.deepEqual(ok.approved, ["new"]);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("odd names, an empty folder, and a name used in two folders", () => {
  const t = skillTree({ "weird name é/SKILL.md": "w\n" });
  try {
    mkdirSync(join(t.skills, "empty"));
    const list = buildPinList(t.skills);
    assert.deepEqual(list.skills.map((s) => s.name), ["empty", "weird name é"]);
    assert.equal(list.skills[0].fileCount, 0);
    const other = join(t.dir, "other"); mkdirSync(join(other, "empty"), { recursive: true });
    assert.throws(() => buildPinList([t.skills, other]), /used twice/);
    writeFileSync(t.pins, serializePinList(list));
    assert.equal(checkPins([t.skills, other], t.pins).status, "could not read");
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("an unreadable skill is 'could not read', never 'same'", { skip: typeof process.getuid === "function" && process.getuid() === 0 }, async () => {
  const { chmodSync } = await import("node:fs");
  const t = skillTree({ "a/SKILL.md": "a\n" });
  try {
    writeFileSync(t.pins, serializePinList(buildPinList(t.skills)));
    chmodSync(join(t.skills, "a", "SKILL.md"), 0o000);
    const res = checkPins(t.skills, t.pins);
    assert.equal(res.status, "could not read"); assert.match(res.detail, /\ba\b/); assert.notEqual(res.exitCode, 0);
    assert.match(explainCheck(res), /could not read/);
  } finally { try { (await import("node:fs")).chmodSync(join(t.skills, "a", "SKILL.md"), 0o644); } catch {} rmSync(t.dir, { recursive: true, force: true }); }
});

test("an unreadable or broken pin list is never overwritten by --write and never 'same'", () => {
  const t = skillTree({ "a/SKILL.md": "a\n" });
  try {
    writeFileSync(t.pins, "{ broken");
    assert.equal(checkPins(t.skills, t.pins).status, "could not read");
    assert.equal(planWrite(t.skills, t.pins).ok, false);
    assert.equal(readFileSync(t.pins, "utf8"), "{ broken");
    const none = spawnSync(process.execPath, ["scripts/skill-pins.mjs", "--check", "--dir", t.skills, "--file", join(t.dir, "nope.json")], { encoding: "utf8", cwd: ROOT });
    assert.equal(none.status, 2);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});
