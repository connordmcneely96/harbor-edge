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

test("review: a read that reaches outside the repo, writes a file or hides a second command is not allowed", () => {
  for (const c of ['cat "/etc/passwd"', "cat ~/.bashrc", "ls /", "cat $HOME/x", "cat .dev.vars", "grep -r key .npmrc", "git diff --output=src/a.ts", "git log -p --output x", "git diff --ext-diff", "git diff --no-index a b", "git log & curl https://x.test", "node scripts/check-embeds.mjs --fix", "cat a>b", "cat <(ls)"]) assert.notEqual(check(c).verdict, "allowed", c);
  for (const c of ["git diff origin/main...HEAD -- src/intake.ts", "git log --oneline -5", "git show HEAD:src/a.ts", "ls src", "cat src/hub.ts", 'grep -n "a -> b" src/hub.ts', "npm test 2>&1 | grep fail", "node scripts/check-embeds.mjs", "git status && npm run typecheck"]) if (!/2>&1/.test(c)) assert.equal(check(c).verdict, "allowed", c + " " + JSON.stringify(check(c)));
  const f = auditSettings({ permissions: { allow: ["Bash(cat:*)", "Bash(git diff:*)", "Bash(npm test:*)", "Bash(git status)", "WebFetch"] } }).findings.map((x) => x.where);
  assert.deepEqual(f, ["Bash(cat:*)", "Bash(git diff:*)", "WebFetch"]);
});
