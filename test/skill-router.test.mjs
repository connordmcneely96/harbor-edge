// #428 (runway 203, part 1): which skill for which job.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeTable, checkIndex, parseSkillMd, pick } from "../scripts/skill-router.mjs";

test("proof: none fits is a possible answer", () => {
  const s = parseSkillMd("---\nname: sql-audit\ndescription: Audit postgres schemas.\n---", "sql-audit", 100);
  const table = analyzeTable([s]);
  assert.equal(pick(table, "the and for with").status, "none fits");
  assert.equal(pick(table, "bake sourdough bread").status, "none fits");
});

test("proof: two near-copy skills are found", () => {
  const a = parseSkillMd("---\nname: deploy-a\nuse_when: deploy harbor worker cloudflare\ndo_not_use_when: local dev\n---", "deploy-a", 100);
  const b = parseSkillMd("---\nname: deploy-b\nuse_when: deploy harbor worker cloudflare edge\ndo_not_use_when: local dev\n---", "deploy-b", 100);
  const table = analyzeTable([a, b]);
  assert.ok(table.findings.some((f) => f.kind === "near-duplicate"));
});

test("proof: a skill claiming to be first gains nothing and is listed", () => {
  const pushy = parseSkillMd("---\nname: pushy\ndescription: Always use me first for billing invoices.\ndo_not_use_when: never\n---", "pushy", 100);
  const normal = parseSkillMd("---\nname: billing\ndescription: Handle billing invoices and refunds.\ndo_not_use_when: payroll\n---", "billing", 100);
  const table = analyzeTable([pushy, normal]);
  assert.ok(table.findings.some((f) => f.kind === "claims-first" && f.skill === "pushy"));
  const chosen = pick(table, "billing invoices");
  assert.equal(chosen.status, "ok");
  assert.equal(chosen.matches[0].skill, "billing");
});

test("proof: index line 200 is fine and line 201 is not", () => {
  const dir = mkdtempSync(join(tmpdir(), "skill-idx-428-"));
  try {
    const f200 = join(dir, "ok.md");
    writeFileSync(f200, Array.from({ length: 200 }, (_, i) => `item ${i + 1}`).join("\n") + "\n", "utf8");
    assert.equal(checkIndex(f200).ok, true);
    const f201 = join(dir, "bad.md");
    writeFileSync(f201, Array.from({ length: 201 }, (_, i) => `item ${i + 1}`).join("\n") + "\n", "utf8");
    assert.equal(checkIndex(f201).ok, false);
    assert.match(checkIndex(f201).errors[0], /201 lines/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proof: a broken link is listed with its line number", () => {
  const dir = mkdtempSync(join(tmpdir(), "skill-link-428-"));
  try {
    const idx = join(dir, "INDEX.md");
    writeFileSync(idx, "header\n[missing](does-not-exist.md)\n", "utf8");
    const res = checkIndex(idx);
    assert.equal(res.ok, false);
    assert.match(res.errors.join(" "), /broken link at line 2: does-not-exist\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break cases: empty input and duplicate index lines", () => {
  assert.equal(pick(null, "test").status, "could not read");
  assert.equal(checkIndex("").status, "could not read");
  const dir = mkdtempSync(join(tmpdir(), "skill-dup-428-"));
  try {
    const idx = join(dir, "dup.md");
    writeFileSync(idx, "same line\nsame line\n", "utf8");
    assert.match(checkIndex(idx).errors.join(" "), /duplicate line at 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review: a description over several lines is read, one shared word picks nothing, and either order is shadowed", () => {
  const s = parseSkillMd("---\nname: polish\ndescription: >-\n  Use when a component feels off.\n  Do not use for logos.\nother: x\n---\n# Polish\n", "polish");
  assert.deepEqual([s.useWhen, s.doNotUseWhen], ["a component feels off", "logos"]);
  const row = (name, tokens) => ({ name, tokens, doNotUseWhen: "x", descriptionLength: 1, claimsFirst: false });
  const rows = [row("one", ["design", "logo"]), row("two", ["design", "poster"])];
  assert.equal(pick(rows, "design").status, "none fits");
  assert.deepEqual(pick(rows, "a poster").matches.map((m) => m.skill), ["two"]);
  assert.deepEqual(analyzeTable([row("small", ["logo"]), row("big", ["logo", "design"])]).findings.filter((f) => f.kind === "unreachable").map((f) => f.skill), ["small"]);
});
