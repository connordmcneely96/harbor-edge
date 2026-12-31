import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, main, proofFor, words } from "../scripts/broken-first.mjs";

const H = 'import test from "node:test"; import assert from "node:assert/strict"; import * as m from "../src/m.mjs";\n';
const GOOD = H + 'test("adds", () => assert.equal(m.add(1, 2), 3));\n', OLD = "export const add = (a, b) => a - b;\nexport const two = () => 2;\n", FIX = OLD.replace("a - b", "a + b");
const left = () => readdirSync(tmpdir()).filter((x) => x.startsWith("broken-first-")), atStart = left();
/** A small repo: a bug in add, one neighbour test. `files` is the change. */
async function planted(files, opts = {}) {
  const d = mkdtempSync(join(tmpdir(), "bf-test-")), g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd: d, encoding: "utf8" }).trim();
  const put = (o) => { for (const [f, v] of Object.entries(o)) writeFileSync(join(d, f), v); g("add", "-A"); g("commit", "-qm", "x", "--allow-empty"); };
  try {
    g("init", "-q"); mkdirSync(join(d, "src")); mkdirSync(join(d, "test")); put({ "src/m.mjs": OLD, "test/two.test.mjs": H + 'test("two", () => assert.equal(m.two(), 2));\n' });
    const base = g("rev-parse", "HEAD"); put(files); const was = g("rev-parse", "HEAD");
    const r = await check({ cwd: d, base, test: `"${process.execPath}" --test {files}`, all: `"${process.execPath}" --test`, timeoutMs: 20_000, ...opts });
    assert.equal(g("status", "--porcelain"), ""); assert.equal(g("rev-parse", "HEAD"), was); assert.equal(g("worktree", "list").split("\n").length, 1);
    return r;
  } finally { rmSync(d, { recursive: true, force: true }); }
}
const T = "test/add.test.mjs";
test("four planted changes, four answers, and the repo is left as it was", async () => {
  const real = await planted({ "src/m.mjs": FIX, [T]: GOOD }); assert.deepEqual([real.exit, real.name], [0, "real fix"]);
  const none = await planted({ [T]: GOOD }); assert.equal(none.name, "still fails"); assert.ok(none.line && none.last.length > 0 && none.last.length <= 20);
  assert.equal((await planted({ "src/m.mjs": FIX.replace("=> 2", "=> 3"), [T]: GOOD })).name, "broke another test");
  assert.equal((await planted({ "src/m.mjs": FIX, [T]: H + 'test("lazy", () => assert.ok(m.add));\n' })).name, "passes without your change");
});
test("red because a file or function is missing is not proof of a bug", async () => {
  const r = await planted({ "src/n.mjs": "export const n = 1;\n", [T]: H.replace("m.mjs", "n.mjs") + 'test("n", () => assert.equal(m.n, 1));\n' });
  assert.deepEqual([r.exit, r.name], [3, "red for another reason"]);
});
test("a test that never ends is stopped and named", async () => {
  const r = await planted({ "src/m.mjs": FIX, [T]: H + 'test("x", async () => { setInterval(() => {}, 1000); await new Promise(() => {}); });\n' }, { timeoutMs: 1500 });
  assert.equal(r.name, "never ends");
});
test("no test, no command, no commit and no suite are four different answers", async () => {
  assert.equal((await planted({ "src/m.mjs": FIX })).name, "no test");
  assert.match((await planted({ [T]: GOOD }, { base: "f".repeat(40) })).why, /old commit isn't there/);
  assert.match((await planted({ [T]: GOOD }, { test: "no-such-command-x {files}" })).why, /no command/);
  assert.match((await planted({ [T]: GOOD }, { test: "node --test" })).why, /\{files\}/);
  assert.equal((await planted({ "src/m.mjs": FIX, [T]: GOOD }, { all: undefined })).name, "neighbours not checked");
});
test("a file name can't become a command, and each kind of change has its proof", async () => {
  assert.deepEqual(words('node --test {files}', ["a b; rm -rf x.test.mjs", "-e.test.mjs"]), ["node", "--test", "a b; rm -rf x.test.mjs", "./-e.test.mjs"]);
  assert.match(proofFor("speed"), /ten times/); assert.equal(proofFor("constructor"), null);
  const s = [], log = { log: (x) => s.push(x), error: (x) => s.push(x) }; assert.equal(await main(["--proof", "bug"], log), 0); assert.equal(await main(["--nope", "1"], log), 2);
});
test("nothing is left behind in the temp folder", () => assert.deepEqual(left().filter((x) => !atStart.includes(x)), []));
