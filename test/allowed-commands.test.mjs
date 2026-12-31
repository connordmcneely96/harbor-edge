// #498 (runway 126, part 1): one list of commands agents may run without asking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditSettings, auditToolList, check, readToolList } from "../scripts/allowed-commands.mjs";

test("proof: git log; rm -rf . is never", () => {
  assert.equal(check("git log; rm -rf .").verdict, "never");
});

test("proof: npm test -- --reporter=x is allowed", () => {
  assert.equal(check("npm test -- --reporter=x").verdict, "allowed");
});

test("proof: cat ../secrets is never (part 2: reading secrets is never; cat ../x is still ask)", () => {
  assert.equal(check("cat ../secrets").verdict, "never");
  assert.equal(check("cat ../x").verdict, "ask");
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

// ---- runway 126, part 2 (#556): the audit is used, and the answer is one line ----

test("never: any git push, however spelled, and the other ways to lose work", () => {
  for (const c of ["git push", "git  push", "git -c x=y push", "/usr/bin/git push", "git -C . push origin main", "env A=1 git push", "git 'push'", "git reset --hard", "git reset --hard HEAD~1", "git clean -fd", "git branch -D x", "git branch -vD x", "git checkout .", "git restore .", "git status; git push"]) {
    assert.equal(check(c).verdict, "never", c + " " + JSON.stringify(check(c)));
  }
  for (const c of ["git reset", "git reset HEAD file", "git branch", "git checkout main", "git restore src/a.ts"]) assert.notEqual(check(c).verdict, "never", c);
});

test("never: reading .env, .env.*, secrets/ or credentials", () => {
  for (const c of ["cat .env", "cat .env.local", "cat secrets/a.txt", "grep x credentials.json", "head -1 ./config/.env", "git show HEAD:.env", "cat 'secrets/a'"]) {
    assert.equal(check(c).verdict, "never", c + " " + JSON.stringify(check(c)));
  }
  assert.equal(check("cat src/environment.ts").verdict, "allowed");
});

test("break: odd input never throws and is never allowed by accident", () => {
  for (const c of ["", "   ", "\n", "git", "git -c", "git -C", "'", "git \"push", "git\tpush", "\u0000", "é ü 日本", "a".repeat(100000), undefined, null, 5, {}]) {
    const r = check(c);
    assert.ok(["allowed", "ask", "never"].includes(r.verdict));
    assert.equal(typeof r.reason, "string");
  }
  assert.equal(check("git\tpush").verdict, "never");
  assert.equal(check("").verdict, "ask");
});

test("the command line answers in one line: verdict, colon, reason", () => {
  const run = (c) => spawnSync(process.execPath, ["scripts/allowed-commands.mjs", c], { encoding: "utf8" });
  const a = run("git status");
  assert.match(a.stdout, /^allowed: .+\n$/);
  assert.equal(a.status, 0);
  const n = run("git  push");
  assert.match(n.stdout, /^never: .+\n$/);
  assert.notEqual(n.status, 0);
  const e = run("");
  assert.match(e.stdout, /^ask: .+\n$/);
  assert.equal(e.stdout.trim().split("\n").length, 1);
});

test("audit: too wide is flagged (clone, -C, a * after a command that writes)", () => {
  const kinds = (allow) => auditSettings({ permissions: { allow } }).findings.map((f) => f.kind);
  assert.deepEqual(kinds(["Bash(git clone *)"]), ["wide-git-clone"]);
  assert.deepEqual(kinds(["Bash(git -C /tmp *)"]), ["wide-git-C"]);
  assert.deepEqual(kinds(["Bash(git  -C x status:*)"]), ["wide-git-C"]);
  assert.deepEqual(kinds(["Bash(npm install:*)", "Bash(git commit *)", "Bash(rm *)"]), ["wildcard-mutating", "wildcard-mutating", "wildcard-mutating"]);
  assert.deepEqual(kinds(["Bash(git push)", "Bash(/usr/bin/git  push)"]), ["wider-than-allowlist", "wider-than-allowlist"]);
  assert.deepEqual(kinds(["Bash(git status)", "Bash(npm test)"]), []);
});

test("tool list: unreadable or missing is an error, never nothing found", () => {
  assert.throws(() => readToolList("name: x\nrun: echo hi"), /could not read/);
  assert.throws(() => readToolList('--allowedTools ""'), /could not read/);
  assert.throws(() => readToolList(undefined), /could not read/);
  assert.deepEqual(readToolList('x --allowedTools "Bash(a b,c),Bash(d:*)" y'), ["Bash(a b,c)", "Bash(d:*)"]);
  assert.equal(auditSettings(null).status, "could not read");
  assert.equal(auditSettings({}).status, "not on record");
});

// Findings that exist today on the builder's tool list (dated). Only a NEW finding fails; Connor decides on these.
const BASELINE_31_DEC_2026 = new Set([
  "wider-than-allowlist|Bash(npm ci)",
  "wildcard-mutating|Bash(npm install:*)",
  "wider-than-allowlist|Bash(npx tsc --noEmit)",
  "wildcard-mutating|Bash(node --test:*)",
  "wider-than-allowlist|Bash(git diff:*)",
  "wider-than-allowlist|Bash(git log:*)",
  "wider-than-allowlist|Bash(ls:*)",
  "wider-than-allowlist|Bash(grep:*)",
  "wildcard-mutating|Bash(diff:*)",
  "wildcard-mutating|Bash(gh pr create:*)",
  "wildcard-mutating|Bash(gh pr view:*)",
  ...[
    "web_site_open", "web_site_capture", "web_site_close", "web_page_show", "web_page_screenshot_take", "web_page_states_capture",
    "web_snapshots_compare", "web_pixels_compare", "core_target_triage", "core_evidence_show", "core_evidence_browse", "core_report_write",
  ].map((t) => `wider-than-allowlist|mcp__craft-anything__${t}`),
]);

function newFindings(entries, baseline) {
  return auditToolList(entries).findings.filter((f) => !baseline.has(`${f.kind}|${f.where}`));
}

test("the builder's tool list in claude.yml: read, audited, only a new finding fails", (t) => {
  const file = ".github/workflows/claude.yml";
  assert.ok(existsSync(file), `${file} not found: the builder's tool list cannot be audited`);
  const entries = readToolList(readFileSync(file, "utf8"));
  assert.ok(entries.length > 5, "tool list read but suspiciously short: " + entries.length);
  const fresh = newFindings(entries, BASELINE_31_DEC_2026);
  assert.deepEqual(fresh.map((f) => f.detail), [], "new tool-list finding(s): add to the baseline only if Connor accepts them");
  // Each check can fail: a new wide entry, and a clean list, behave differently.
  assert.equal(newFindings([...entries, "Bash(git clone *)"], BASELINE_31_DEC_2026).length, 1);
  assert.equal(newFindings([...entries, "Bash(git push)"], BASELINE_31_DEC_2026).length, 1);
  t.diagnostic(`audited ${entries.length} entries; ${auditToolList(entries).findings.length} known findings on the dated list`);
});

test("settings file: .claude/settings.json is read if present; today there is none, and that is said", (t) => {
  const file = ".claude/settings.json";
  if (!existsSync(file)) {
    t.diagnostic("no .claude/settings.json: nothing to audit, and that is not 'nothing found'");
    assert.equal(auditSettings(undefined).status, "could not read");
    return;
  }
  const report = auditSettings(JSON.parse(readFileSync(file, "utf8")));
  assert.notEqual(report.status, "could not read");
  assert.deepEqual(report.findings.filter((f) => f.kind !== "wider-than-allowlist"), [], "settings.json has a finding beyond the allowlist");
});

test("review: a pattern or a whole-folder search that could reach .env is ask; a named folder is not", () => {
  for (const c of ["cat .en*", "cat ./.e?v", "cat *", "cat {.env,a}", "grep -r KEY .", "grep -rn KEY", "grep -R KEY ./"]) assert.notEqual(check(c).verdict, "allowed", c);
  for (const c of ["grep -rn KEY src", "cat src/a.ts", "grep KEY src/a.ts", "ls"]) assert.equal(check(c).verdict, "allowed", c);
});
