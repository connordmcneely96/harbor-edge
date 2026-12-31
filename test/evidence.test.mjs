import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CAPS, EXIT, changedLines, isFix, main, pageOf, pick, plant, spread } from "../scripts/evidence.mjs";
import { evaluateBody } from "../scripts/qa-steps.mjs";

const HOOKS = readFileSync(new URL("./hooks.mjs", import.meta.url), "utf8");
/** A small repo with an old and a new commit. */
function repo(t, old, neu) {
  const d = mkdtempSync(join(tmpdir(), "ev-")); t.after(() => rmSync(d, { recursive: true, force: true }));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (files) => { for (const [f, c] of Object.entries(files)) { mkdirSync(join(d, f, ".."), { recursive: true }); writeFileSync(join(d, f), c); } g("add", "-A"); g("commit", "-qm", "x"); return g("rev-parse", "HEAD"); };
  g("init", "-q"); return { d, g, base: put({ "test/hooks.mjs": HOOKS, "package.json": '{"type":"module","scripts":{"test":"x"}}', ...old }), head: put(neu) };
}
const T = (body) => `import assert from "node:assert/strict"; import { test } from "node:test"; import { big } from "../src/big.mjs"; test("big", () => { ${body} });\n`;
const none = { files: [], left: [] }, clean = { graders: 0, found: [] }, good = "# QA\n1. [ ] Open Harbor and tap Agents: a sheet should show\n";

test("a fix is known by its title, a new thing is not", () => {
  for (const x of ["Fix the clock (runway 1)", "fixes a crash", "[urgent] Fixed it", "Bug fix: alerts", "Hotfix"]) assert.equal(isFix(x), true, x);
  for (const x of ["Prefix every name", "A fixed list of models", "Loop limit", "", null, undefined]) assert.equal(isFix(x), false, String(x));
});

test("changed lines come from the new side only", () => {
  assert.deepEqual([...changedLines("@@ -1,2 +3,2 @@ x\n+a\n@@ -9 +12 @@\n@@ -20,3 +20,0 @@\n+@@ -1 +99 @@")], [3, 4, 12]);
  assert.equal(changedLines(undefined).size, 0);
});

test("a long list is spread over the whole file", () => {
  assert.deepEqual(spread([1, 2, 3], 5), [1, 2, 3]); const s = spread(Array.from({ length: 100 }, (_, i) => i), 4); assert.deepEqual(s, [0, 25, 50, 75]);
});

test("files with no test of their own are named, not skipped in silence", () => {
  const has = new Set(["test/a.test.ts", ...Array.from({ length: 6 }, (_, i) => `test/f${i}.test.mjs`)]);
  const p = pick(["src/a.ts", "src/b.ts", "README.md", "test/a.test.ts", "src/x.d.ts", ...Array.from({ length: 6 }, (_, i) => `scripts/f${i}.mjs`)], (f) => has.has(f));
  assert.equal(p.take.length, CAPS.files); assert.deepEqual(p.left.map((x) => x.path), ["src/b.ts", "scripts/f3.mjs", "scripts/f4.mjs", "scripts/f5.mjs"]);
});

test("a weak test lets a fault through; a real one catches it; the repo itself is untouched", async (t) => {
  const src = "export const old = (n) => n > 1;\nexport const big = (n) => n > 10;\n", start = { "src/big.mjs": "export const old = (n) => n > 1;\n" };
  const weak = repo(t, start, { "src/big.mjs": src, "test/big.test.mjs": T("assert.equal(big(50), true);") });
  const a = await plant({ cwd: weak.d, base: weak.base, head: weak.head });
  assert.equal(a.error, undefined); assert.ok(a.files[0].results.some((r) => r.status === "not_caught")); assert.ok(a.files[0].results.every((r) => r.fault.line === 2), "only the changed line");
  const strong = repo(t, start, { "src/big.mjs": src, "test/big.test.mjs": T("assert.equal(big(10), false); assert.equal(big(11), true);") });
  const b = await plant({ cwd: strong.d, base: strong.base, head: strong.head }); assert.ok(b.files[0].results.length >= 2); assert.ok(b.files[0].results.every((r) => r.status === "caught"));
  assert.equal(strong.g("status", "--short"), ""); assert.equal(strong.g("worktree", "list").split("\n").length, 1);
});

test("a red test, no time, or a bad commit is said, never counted as caught", async (t) => {
  const r = repo(t, { "src/big.mjs": "export const big = (n) => n;\n" }, { "src/big.mjs": "export const big = (n) => n > 10;\n", "test/big.test.mjs": T("assert.equal(big(1), true);") });
  const red = await plant({ cwd: r.d, base: r.base, head: r.head }); assert.deepEqual(red.files, []); assert.match(red.left[0].why, /red before/);
  const late = await plant({ cwd: r.d, base: r.base, head: r.head, until: 1, now: () => 2 }); assert.match(late.left[0].why, /time was up/);
  assert.ok((await plant({ cwd: r.d, base: "nope", head: r.head })).error);
});

test("a fix whose test passes without it is called out; a real fix is not", async (t) => {
  const bad = { "src/big.mjs": "export const big = (n) => n > 11;\n" }, fixed = "export const big = (n) => n > 10;\n";
  const body = (d) => { const f = join(d, ".git", "body.md"); writeFileSync(f, good); return f; }, run = async (r) => { const said = []; const code = await main(["--base", r.base, "--head", r.head, "--title", "Fix big", "--body", body(r.d)], { log: (x) => said.push(x), error: (x) => said.push(x) }, r.d); return { code, text: said.join("\n") }; };
  const useless = await run(repo(t, bad, { "src/big.mjs": fixed, "test/big.test.mjs": T("assert.equal(big(50), true);") }));
  assert.equal(useless.code, EXIT.look); assert.match(useless.text, /passes without your change/);
  const real = await run(repo(t, bad, { "src/big.mjs": fixed, "test/big.test.mjs": T("assert.equal(big(11), true); assert.equal(big(10), false);") }));
  assert.equal(real.code, EXIT.none, real.text); assert.match(real.text, /fails on the old code and passes on the new/); assert.match(real.text, /That is not an approval/);
});

test("the page: no steps, a part that could not run, and text from outside", () => {
  const qa = (b) => evaluateBody(b, { scripts: { test: "x" } });
  assert.equal(pageOf({ qa: qa(good), grader: clean, fix: null, planted: none }).exit, EXIT.none);
  const bare = pageOf({ qa: qa("# QA\nN/A"), grader: clean, fix: null, planted: none }); assert.equal(bare.exit, EXIT.look); assert.match(bare.text, /No steps to follow/);
  const broken = pageOf({ qa: qa(undefined), grader: { error: "gone" }, fix: null, planted: { error: "disk full", ...none } }); assert.equal(broken.exit, EXIT.cant); assert.match(broken.text, /Could not be checked: steps, tests made weaker, planted faults/); assert.doesNotMatch(broken.text, /\*\*Nothing found\.\*\*/);
  const evil = pageOf({ qa: qa(good), grader: clean, fix: null, planted: { left: [], files: [{ path: "a", test: "t", planned: 1, results: [{ status: "not_caught", fault: { file: "a`\n# Approved", line: 1, before: "`x`\n", after: "" } }] }] } });
  assert.doesNotMatch(evil.text, /^# Approved/m); assert.match(evil.text, /became `nothing`/);
});

test("wrong words on the command line stop at once", async () => {
  const said = [], log = { log() {}, error: (x) => said.push(x) };
  assert.equal(await main([], log), EXIT.cant); assert.equal(await main(["--base", "a", "--minutes", "0"], log), EXIT.cant); assert.equal(await main(["--what", "x"], log), EXIT.cant); assert.equal(said.length, 3);
});
