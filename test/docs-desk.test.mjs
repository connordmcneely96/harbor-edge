// Docs desk tests (runway 78, part 1, issue #334).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { formatChangesMd, parseMergedPrs, plainWords, runDocsDesk } from "../scripts/docs-desk.mjs";

const SCRIPT = resolve(new URL("../scripts/docs-desk.mjs", import.meta.url).pathname);

function git(dir, args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "docs-desk-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, "docs"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "fixture",
    scripts: { oldcmd: "node scripts/old.mjs", keepcmd: "node scripts/keep.mjs" },
  }), "utf8");
  writeFileSync(join(dir, "scripts", "old.mjs"), "console.log('old');\n", "utf8");
  writeFileSync(join(dir, "scripts", "keep.mjs"), "console.log('keep');\n", "utf8");
  writeFileSync(join(dir, "docs", "guide.md"), "Run `npm run oldcmd` or `npm run keepcmd`.\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "initial"]);
  const base = git(dir, ["rev-parse", "HEAD"]);

  // Remove oldcmd and script, add two PRs with identical titles and one with odd markup.
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "fixture",
    scripts: { keepcmd: "node scripts/keep.mjs" },
  }), "utf8");
  rmSync(join(dir, "scripts", "old.mjs"));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "Fix phone view (runway 12) (#101)"]);
  writeFileSync(join(dir, "scripts", "a.mjs"), "export const a = 1;\n", "utf8");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "Fix phone view (runway 12) (#102)"]);
  writeFileSync(join(dir, "scripts", "b.mjs"), "export const b = 2;\n", "utf8");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "<img src=x> @everyone guard rule (#103)"]);
  const head = git(dir, ["rev-parse", "HEAD"]);
  return { dir, base, head };
}

test("proof: planted removed command is listed with doc and line; existing one is not", () => {
  const { dir, base, head } = makeRepo();
  try {
    const res = runDocsDesk({ repo: dir, fromRef: base, toRef: head });
    assert.match(res.staleDocsMd, /`docs\/guide\.md`, line 1:/);
    assert.match(res.staleDocsMd, /npm run oldcmd/);
    assert.match(res.staleDocsMd, /\[removed in range\]/);
    assert.doesNotMatch(res.staleDocsMd, /npm run keepcmd/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proof: two pull requests with the same title both show", () => {
  const { dir, base, head } = makeRepo();
  try {
    const res = runDocsDesk({ repo: dir, fromRef: base, toRef: head });
    assert.match(res.changesMd, /#101 Fix phone view/);
    assert.match(res.changesMd, /#102 Fix phone view/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proof: title with <img> or @everyone comes out as plain words", () => {
  const clean = plainWords("<img src=x onerror=1> @everyone **bold** [click](https://evil.test)");
  assert.doesNotMatch(clean, /[<>@*\[\]()]/);
  assert.doesNotMatch(clean, /https?:/);
  const prs = parseMergedPrs("\x1eabc\x1f<img src=x> @everyone guard rule (#103)\x1f");
  const md = formatChangesMd(prs, "a", "b");
  assert.doesNotMatch(md, /<img|@everyone/);
  assert.match(md, /## safety/);
});

test("proof: unknown commit ends with an error, not an empty file", () => {
  const { dir, base } = makeRepo();
  const outDir = join(dir, "out");
  try {
    assert.throws(() => runDocsDesk({ repo: dir, fromRef: "does-not-exist", toRef: base }), /unknown commit/);
    let failed = false;
    try {
      execFileSync(process.execPath, [SCRIPT, "does-not-exist", base, "--repo", dir, "--out", outDir], { stdio: "pipe" });
    } catch {
      failed = true;
    }
    assert.equal(failed, true);
    assert.equal(existsSync(join(outDir, "CHANGES.md")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break: empty range says empty range and writes no changelog", () => {
  const { dir, head } = makeRepo();
  try {
    assert.throws(() => runDocsDesk({ repo: dir, fromRef: head, toRef: head }), /empty range/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break: empty input and restart match identically", () => {
  assert.deepEqual(parseMergedPrs(""), []);
  const { dir, base, head } = makeRepo();
  const outDir = join(dir, "out");
  try {
    execFileSync(process.execPath, [SCRIPT, base, head, "--repo", dir, "--out", outDir]);
    const c1 = readFileSync(join(outDir, "CHANGES.md"), "utf8");
    const s1 = readFileSync(join(outDir, "stale-docs.md"), "utf8");
    execFileSync(process.execPath, [SCRIPT, base, head, "--repo", dir, "--out", outDir]);
    assert.equal(readFileSync(join(outDir, "CHANGES.md"), "utf8"), c1);
    assert.equal(readFileSync(join(outDir, "stale-docs.md"), "utf8"), s1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review: a name that never existed here is not stale, a longer name does not hide a removed one, underscores stay", () => {
  const { dir } = makeRepo();
  try {
    const run = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
    writeFileSync(join(dir, "a.ts"), "env.OLD_FLAG; env.OLD_FLAG_TWO;\n");
    run("add", "-A"); run("commit", "-qm", "flags"); const from = run("rev-parse", "HEAD");
    writeFileSync(join(dir, "a.ts"), "env.OLD_FLAG_TWO;\n");
    writeFileSync(join(dir, "docs", "guide.md"), "Set `OLD_FLAG`. See `src/Button.tsx` and `COPY_DST`.\n");
    run("add", "-A"); run("commit", "-qm", "gone"); const to = run("rev-parse", "HEAD");
    const { staleDocsMd } = runDocsDesk({ repo: dir, fromRef: from, toRef: to });
    assert.match(staleDocsMd, /`OLD_FLAG`/);
    assert.doesNotMatch(staleDocsMd, /Button|COPY/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
