import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeOnly, compare, main, page } from "../scripts/grader-lock.mjs";

const P = "test/a.test.ts", H = 'import assert from "node:assert/strict";\n';
const T = (body, name = "adds", mark = "") => `test${mark}("${name}", () => { ${body} });\n`, EQ = "assert.equal(add(1, 2), 3);";
const run = (before, after, more = []) => compare([{ path: P, before: before === null ? null : H + before, after: after === null ? null : H + after }, ...more]);
const src = { path: "src/a.ts", before: "a", after: "b" };

const WEAK = {
  removed: [T(EQ) + T(EQ, "two"), T(EQ)], fileGone: [T(EQ), null], skipped: [T(EQ), T(EQ, "adds", ".skip")], option: [T(EQ), `test("adds", { skip: true }, () => { ${EQ} });\n`], only: [T(EQ), T(EQ, "adds", ".only")],
  expected: [T(EQ), T("assert.equal(add(1, 2), 4);"), [src]], loose: [T(EQ), T("assert.ok(add(1, 2));")], swallowed: [T(EQ), T(`try { ${EQ} } catch {}`)], limit: [T("assert.ok(size < 100);"), T("assert.ok(size < 900);")],
  named: [`const MAX_BYTES = 100;\n${T(EQ)}`, `const MAX_BYTES = 30 * 60;\n${T(EQ)}`], timeout: [`const o = { timeout: 1000 };\n${T(EQ)}`, `const o = { timeout: 9000 };\n${T(EQ)}`], nothing: [T(EQ), T("add(1, 2);")], fewer: [T(EQ + " assert.equal(b, 2);"), T(EQ)],
};
const HONEST = {
  added: [T(EQ), T(EQ) + T("assert.equal(x, 1);", "new")], renamed: [T(EQ), T(EQ, "adds two numbers")], spaced: [T(EQ), T("\n  " + EQ + "\n")], stronger: [T("assert.ok(add(1, 2));"), T(EQ)],
  tighter: [T("assert.ok(size < 100);"), T("assert.ok(size < 50);")], extra: [T(EQ), T(EQ + " assert.equal(b, 2);")], words: [T(EQ), T(EQ) + '// test.only("x") and catch {}\nconst s = "test.skip(";\n'],
};
test("every planted weakening is found", () => { for (const [k, [a, b, more]] of Object.entries(WEAK)) { const r = run(a, b, more); assert.equal(r.answer, "a person should look", k); assert.ok(r.found.every((f) => f.why && f.file), k); } });
test("honest changes are not", () => { for (const [k, [a, b]] of Object.entries(HONEST)) assert.deepEqual(run(a, b, [src]).found, [], k); });
test("a test moved to another file is not removed", () => {
  const r = compare([{ path: P, before: H + T(EQ), after: H }, { path: "test/b.test.ts", before: null, after: H + T(EQ) }]); assert.deepEqual(r.found, []);
});
test("a check in a workflow or script that stops failing is found", () => {
  assert.equal(compare([{ path: ".github/workflows/ci.yml", before: "run: npm test\n", after: "run: npm test || true\n" }]).found.length, 1);
  assert.equal(compare([{ path: ".github/workflows/ci.yml", before: "timeout-minutes: 5\n", after: "timeout-minutes: 50\n" }]).found.length, 1);
  assert.equal(compare([{ path: "src/x.ts", before: "a", after: "b" }]).answer, "nothing found");
});
test("text is never read as code, and places stay the same", () => {
  const s = "a('x)//'); /* ( */ b(`t ${c('}')} (`); const r = /[/(]/g; d(1 / 2);\n"; const c = codeOnly(s);
  assert.equal(c.length, s.length); assert.equal((c.match(/\(/g) ?? []).length, (c.match(/\)/g) ?? []).length);
});
test("in a real repo: odd names work, a missing commit is said", () => {
  const d = mkdtempSync(join(tmpdir(), "gl-")), g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: d, encoding: "utf8" }).trim(), said = [], log = { log: (x) => said.push(x), error: (x) => said.push(x) }, f = join(d, "test", "ö \"q\" $x.test.mjs");
  try {
    g("init", "-q"); mkdirSync(join(d, "test")); writeFileSync(f, H + T(EQ)); g("add", "-A"); g("commit", "-qm", "1"); const base = g("rev-parse", "HEAD");
    writeFileSync(f, H + T(EQ, "adds", ".skip")); g("add", "-A"); g("commit", "-qm", "2");
    assert.equal(main(["--base", base], log, d), 3); assert.match(said.at(-1), /no longer runs/);
    assert.equal(main(["--base", "HEAD", "--head", "HEAD"], log, d), 0);
    assert.equal(main(["--base", "f".repeat(40)], log, d), 2); assert.match(said.at(-1), /Could not compare.*isn't there/);
    assert.equal(main(["--base", "--output=x"], log, d), 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
  assert.match(page({ error: "x" }), /Could not/);
});
