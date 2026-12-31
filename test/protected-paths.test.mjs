// Protected files detector tests (runway 186, part 1, issue #351).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXIT_CANT_TELL,
  EXIT_FOUND,
  EXIT_NONE,
  checkProtectedPaths,
  matchProtected,
} from "../scripts/protected-paths.mjs";

function git(dir, args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "prot-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  mkdirSync(join(dir, "skills", "demo"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "AGENTS.md"), "# Rules\n", "utf8");
  writeFileSync(join(dir, "skills", "demo", "SKILL.md"), "# Skill\n", "utf8");
  writeFileSync(join(dir, "src", "normal.ts"), "export const x = 1;\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  return { dir, base };
}

function withRepo(fn) {
  const { dir, base } = makeRepo();
  try {
    fn(dir, base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function commit(dir, msg) {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", msg]);
  return git(dir, ["rev-parse", "HEAD"]);
}

test("proof: normal change exits 0", () => {
  withRepo((dir, base) => {
    writeFileSync(join(dir, "src", "normal.ts"), "export const x = 2;\n", "utf8");
    const head = commit(dir, "normal");
    const res = checkProtectedPaths({ repo: dir, base, head });
    assert.equal(res.exitCode, EXIT_NONE);
    assert.deepEqual(res.findings, []);
  });
});

test("proof: deleted AGENTS.md is found and exits 3", () => {
  withRepo((dir, base) => {
    rmSync(join(dir, "AGENTS.md"));
    const head = commit(dir, "delete agents");
    const res = checkProtectedPaths({ repo: dir, base, head });
    assert.equal(res.exitCode, EXIT_FOUND);
    assert.equal(res.findings.some((f) => f.path === "AGENTS.md" && f.action === "deleted"), true);
  });
});

test("proof: rename out of a protected folder is found", () => {
  withRepo((dir, base) => {
    git(dir, ["mv", "skills/demo/SKILL.md", "src/moved.md"]);
    git(dir, ["commit", "-m", "move skill out"]);
    const head = git(dir, ["rev-parse", "HEAD"]);
    const res = checkProtectedPaths({ repo: dir, base, head });
    assert.equal(res.exitCode, EXIT_FOUND);
    assert.equal(res.findings.some((f) => f.action.startsWith("renamed")), true);
  });
});

test("proof: symlink to a protected file is found", () => {
  withRepo((dir, base) => {
    symlinkSync("AGENTS.md", join(dir, "link-to-rules.md"));
    const head = commit(dir, "symlink");
    const res = checkProtectedPaths({ repo: dir, base, head });
    assert.equal(res.exitCode, EXIT_FOUND);
    assert.equal(res.findings.some((f) => f.action === "symlink to protected file"), true);
  });
});

test("proof: new nested AGENTS.md or CLAUDE.md is found", () => {
  withRepo((dir, base) => {
    mkdirSync(join(dir, "packages", "sub"), { recursive: true });
    writeFileSync(join(dir, "packages", "sub", "CLAUDE.md"), "# Nested\n", "utf8");
    const head = commit(dir, "nested claude");
    const res = checkProtectedPaths({ repo: dir, base, head });
    assert.equal(res.exitCode, EXIT_FOUND);
    assert.equal(res.findings.some((f) => f.path === "packages/sub/CLAUDE.md"), true);
  });
});

test("proof: file mode change on a protected file is found", () => {
  withRepo((dir, base) => {
    chmodSync(join(dir, "AGENTS.md"), 0o755);
    git(dir, ["add", "AGENTS.md"]);
    git(dir, ["commit", "-m", "chmod"]);
    const head = git(dir, ["rev-parse", "HEAD"]);
    const res = checkProtectedPaths({ repo: dir, base, head });
    assert.equal(res.exitCode, EXIT_FOUND);
    assert.equal(res.findings.some((f) => f.action.includes("mode changed")), true);
  });
});

test("proof: path in other letter case matches protected list", () => {
  assert.ok(matchProtected("agents.md"));
  assert.ok(matchProtected(".GITHUB/workflows/ci.yml"));
  assert.ok(matchProtected("SKILLS/demo/SKILL.md"));
  assert.ok(matchProtected("HARBOR.CONFIG.ENV"));
  assert.equal(matchProtected("src/ordinary.ts"), null);
});

test("proof: unknown commit and empty input exit 2 (can't tell)", () => {
  withRepo((dir, base) => {
    assert.equal(checkProtectedPaths({ repo: dir, base: "missing", head: base }).exitCode, EXIT_CANT_TELL);
    assert.equal(checkProtectedPaths({ repo: dir, base: "", head: "" }).exitCode, EXIT_CANT_TELL);
  });
});

test("review: a folder with an accent is still seen, and what landed on main since is not blamed on the change", () => {
  withRepo((dir, base) => {
    git(dir, ["checkout", "-q", "-b", "work"]);
    mkdirSync(join(dir, "caf\u00e9"));
    writeFileSync(join(dir, "caf\u00e9", "AGENTS.md"), "x\n");
    const head = commit(dir, "nested");
    git(dir, ["checkout", "-q", "main"]);
    writeFileSync(join(dir, "skills", "demo", "SKILL.md"), "# changed on main\n");
    const main = commit(dir, "main moved");
    const res = checkProtectedPaths({ repo: dir, base: main, head });
    assert.deepEqual(res.findings.map((f) => f.path), ["caf\u00e9/AGENTS.md"]);
    assert.equal(base.length, 40);
  });
});
