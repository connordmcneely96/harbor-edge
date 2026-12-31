// #498 (runway 126, part 1): one list of commands agents may run without asking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditSettings, check } from "../scripts/allowed-commands.mjs";

test("proof: git log; rm -rf . is never", () => {
  assert.equal(check("git log; rm -rf .").verdict, "never");
});

test("proof: npm test -- --reporter=x is allowed", () => {
  assert.equal(check("npm test -- --reporter=x").verdict, "allowed");
});

test("proof: cat ../secrets is ask", () => {
  assert.equal(check("cat ../secrets").verdict, "ask");
});

test("proof: a setting that skips permission and a mutating wildcard are named", () => {
  const report = auditSettings({
    dangerouslySkipPermissions: true,
    permissions: { allow: ["Bash(git *)", "Bash(git status)"] },
  });
  assert.equal(report.status, "ok");
  assert.ok(report.findings.some((f) => f.kind === "skip-permissions"));
  assert.ok(report.findings.some((f) => f.kind === "wildcard-mutating"));
});

test("proof: an unreadable settings file is an error, not nothing found", () => {
  const dir = mkdtempSync(join(tmpdir(), "allow-498-"));
  try {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{ not json", "utf8");
    const res = spawnSync(process.execPath, ["scripts/allowed-commands.mjs", "--audit", bad], { encoding: "utf8" });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /could not read/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break cases: empty command, redirect, and substitution", () => {
  assert.equal(check("").verdict, "ask");
  assert.equal(check("git status > out.txt").verdict, "ask");
  assert.equal(check("echo $(rm -rf tmp)").verdict, "never");
});
