import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_TESTS, changedFiles, forMoment, main } from "../scripts/after-edit-hook.mjs";

function repo(t) {
  const d = mkdtempSync(join(tmpdir(), "hook-")); t.after(() => rmSync(d, { recursive: true, force: true }));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q"); mkdirSync(join(d, "test")); writeFileSync(join(d, ".gitignore"), "node_modules\n"); writeFileSync(join(d, "test/hooks.mjs"), ""); writeFileSync(join(d, "old.mjs"), "export const a = 1;\n"); g("add", "-A"); g("commit", "-qm", "x");
  return d;
}
const run = async (mode, e, exec) => { const said = []; const code = await main(mode, typeof e === "string" ? e : JSON.stringify(e), { error: (x) => said.push(x) }, exec); return { code, said: said.join("\n") }; };

test("after an edit: broken JSON and broken script are told at once, with the line", async (t) => {
  const d = repo(t), edit = (f, c) => { writeFileSync(join(d, f), c); return run("edit", { cwd: d, tool_input: { file_path: join(d, f) } }); };
  assert.deepEqual(await edit("a.json", "{}"), { code: 0, said: "" });
  const j = await edit("a.json", '{\n"a": 1,\n}'); assert.equal(j.code, 2); assert.match(j.said, /a\.json, line 3/);
  assert.equal((await edit("b.mjs", "export const a = ;")).code, 2); assert.equal((await edit("b.mjs", "export const a = 1;")).code, 0);
  assert.equal((await edit("c.sh", "if true; then")).code, 2);
});

test("after an edit of TypeScript nothing runs: half a change is always red", async (t) => {
  const d = repo(t); writeFileSync(join(d, "a.ts"), "const a: number = 'x'");
  assert.deepEqual(await run("edit", { cwd: d, tool_input: { file_path: join(d, "a.ts") } }, () => { throw new Error("must not run"); }), { code: 0, said: "" });
});

test("a file outside the repo, or no file, is left alone", async (t) => {
  const d = repo(t), out = mkdtempSync(join(tmpdir(), "out-")); t.after(() => rmSync(out, { recursive: true, force: true })); writeFileSync(join(out, "x.json"), "{");
  assert.equal((await run("edit", { cwd: d, tool_input: { file_path: join(out, "x.json") } })).code, 0); assert.equal((await run("edit", { cwd: d, tool_input: {} })).code, 0);
});

test("before it stops: the matching test runs, and red is told once", async (t) => {
  const d = repo(t); mkdirSync(join(d, "node_modules"));
  writeFileSync(join(d, "big.mjs"), "export const big = (n) => n > 11;\n"); writeFileSync(join(d, "test/big.test.mjs"), 'import assert from "node:assert/strict"; import { test } from "node:test"; import { big } from "../big.mjs"; test("big", () => assert.equal(big(11), true));\n');
  const red = await run("stop", { cwd: d }); assert.equal(red.code, 2); assert.match(red.said, /test-file on test\/big\.test\.mjs/);
  assert.deepEqual(await run("stop", { cwd: d, stop_hook_active: true }), { code: 0, said: "" });
  writeFileSync(join(d, "big.mjs"), "export const big = (n) => n > 10;\n"); assert.deepEqual(await run("stop", { cwd: d }), { code: 0, said: "" });
});

test("nothing changed, a removed file, or no packages", async (t) => {
  const d = repo(t); assert.equal((await run("stop", { cwd: d })).code, 0);
  unlinkSync(join(d, "old.mjs")); assert.deepEqual(changedFiles(d), [{ path: "old.mjs", status: "deleted" }]); assert.equal((await run("stop", { cwd: d })).code, 0);
  writeFileSync(join(d, "a.ts"), "export const a = 1;"); const r = await run("stop", { cwd: d }); assert.equal(r.code, 1); assert.match(r.said, /aren't installed/);
});

test("a check that can't run is said, never fine", async (t) => {
  const d = repo(t); writeFileSync(join(d, "b.mjs"), "1");
  const e = { cwd: d, tool_input: { file_path: join(d, "b.mjs") } };
  const r = await run("edit", e, async () => ({ error: new Error("no such command") })); assert.equal(r.code, 1); assert.match(r.said, /could not run/);
  assert.equal((await run("edit", "not json")).code, 1); assert.equal((await run("what", {})).code, 1); assert.equal((await run("stop", { cwd: "/" })).code, 1);
});

test("many changed files: one typecheck and at most six tests", () => {
  const checks = [{ kind: "typecheck", file: "a" }, ...Array.from({ length: 9 }, (_, i) => ({ kind: "test-file", file: `t${i}` })), { kind: "test-file", file: "t0" }];
  const p = forMoment({ checks }, "stop"); assert.equal(p.checks.length, 1 + MAX_TESTS); assert.equal(p.left, 3);
});

test("the settings call this script and nothing else", () => {
  const s = JSON.parse(readFileSync(new URL("../.claude/settings.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(s), ["hooks"]); const all = Object.values(s.hooks).flat().flatMap((g) => g.hooks);
  assert.equal(all.length, 2); for (const h of all) assert.match(h.command, /^node "\$CLAUDE_PROJECT_DIR\/scripts\/after-edit-hook\.mjs" (?:edit|stop)$/);
});
