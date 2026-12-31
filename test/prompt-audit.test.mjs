// #429 (runway 208, part 1): when a new model arrives, which prompts need a look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditFolder, diffReports, formatReport } from "../scripts/prompt-audit.mjs";

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "prompt-audit-429-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("proof: a model version name is found with its line", () => {
  withTmp((dir) => {
    writeFileSync(join(dir, "AGENTS.md"), "line one\nUse claude-3-5-sonnet for reviews.\n", "utf8");
    const report = auditFolder(dir);
    const f = report.findings.find((x) => x.kind === "model-version");
    assert.ok(f);
    assert.equal(f.places[0].file, "AGENTS.md");
    assert.equal(f.places[0].line, 2);
    assert.match(f.suggestion, /^propose only:/);
  });
});

test("proof: same rule in two files is one finding with both places", () => {
  withTmp((dir) => {
    writeFileSync(join(dir, "AGENTS.md"), "- Keep every pull request small and clear.\n", "utf8");
    writeFileSync(join(dir, "CLAUDE.md"), "- Keep every pull request small and clear.\n", "utf8");
    const report = auditFolder(dir);
    const dups = report.findings.filter((x) => x.kind === "duplicate-rule");
    assert.equal(dups.length, 1);
    assert.equal(dups[0].places.length, 2);
  });
});

test("proof: never push and always push after tests are a maybe contradiction", () => {
  withTmp((dir) => {
    writeFileSync(join(dir, "AGENTS.md"), "Never push directly.\nAlways push after tests pass.\n", "utf8");
    const report = auditFolder(dir);
    const c = report.findings.find((x) => x.kind === "maybe-contradiction");
    assert.ok(c);
    assert.match(c.detail, /^maybe contradicts:/);
    assert.equal(c.places.length, 2);
  });
});

test("proof: a clean folder says nothing found", () => {
  withTmp((dir) => {
    writeFileSync(join(dir, "AGENTS.md"), "Write clear notes.\n", "utf8");
    const report = auditFolder(dir);
    assert.equal(report.status, "nothing found");
    assert.equal(formatReport(report).trim(), "nothing found");
  });
});

test("proof: a missing old report is an error", () => {
  withTmp((dir) => {
    writeFileSync(join(dir, "AGENTS.md"), "Write clear notes.\n", "utf8");
    const res = spawnSync(
      process.execPath,
      ["scripts/prompt-audit.mjs", dir, "--since", join(dir, "missing.json")],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 1);
    assert.match(res.stderr, /could not read old report/i);
  });
});

test("finds limit advice, shouting, prompt comments, and missing Gotchas", () => {
  withTmp((dir) => {
    writeFileSync(join(dir, "SKILL.md"), "# Helper\nDO NOT ignore this.\nLimit is 32k tokens.\n", "utf8");
    writeFileSync(join(dir, "bot.js"), "// prompt: model can't see images\n", "utf8");
    const report = auditFolder(dir);
    const kinds = report.findings.map((f) => f.kind);
    assert.ok(kinds.includes("missing-gotchas"));
    assert.ok(kinds.includes("limit-advice"));
    assert.ok(report.findings.some((f) => f.kind === "limit-advice" && f.places[0].file === "bot.js"));
  });
});

test("diffReports shows new and resolved findings", () => {
  const oldR = { findings: [{ kind: "model-version", places: [{ file: "A.md", line: 1 }], detail: "old" }] };
  const newR = { findings: [{ kind: "model-version", places: [{ file: "B.md", line: 2 }], detail: "new" }] };
  const d = diffReports(oldR, newR);
  assert.equal(d.added.length, 1);
  assert.equal(d.resolved.length, 1);
});

test("review: always and never are compared by what they are about, line numbers don't make a finding new, and an empty folder was not checked", () => {
  const dir = mkdtempSync(join(tmpdir(), "prompt-audit-r-"));
  const kinds = (r, k) => r.findings.filter((f) => f.kind === k).length;
  try {
    assert.equal(auditFolder(dir).status, "not on record");
    const f = join(dir, "AGENTS.md");
    writeFileSync(f, "- Never remove the focus outline of a button.\n- Always keep the user in the thread when a button is pressed.\n- never push\n- always push after tests\n- use claude-fable-5 or grok-4\n");
    const a = auditFolder(dir);
    assert.equal(kinds(a, "maybe-contradiction"), 1);
    assert.equal(kinds(a, "model-version"), 1);
    writeFileSync(f, "a new first line\n" + readFileSync(f, "utf8"));
    const d = diffReports(a, auditFolder(dir));
    assert.deepEqual([d.added.length, d.resolved.length], [0, 0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
