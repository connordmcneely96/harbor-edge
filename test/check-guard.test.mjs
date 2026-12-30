// Runway 73: a change to its own judge is always named, and an ordinary change never is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { comment, findings, MARK } from "../scripts/check-guard.mjs";
const f = (filename, x = {}) => ({ filename, status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b", ...x });
test("files that judge are named, also when renamed away", () => {
  for (const n of [".github/workflows/ci.yml", "scripts/check-guard.mjs", "scripts/check-embeds.mjs", "src/merge.ts", "src/spec.ts", "harbor.config.env", "package.json", "AGENTS.md", ".claude/hooks/command-gate.mjs", ".claude/settings.json"]) assert.equal(findings([f(n)]).length, 1, n);
  assert.equal(findings([f("docs/old.yml", { status: "renamed", previous_filename: ".github/workflows/ci.yml" })]).length, 1);
  assert.match(findings([f("notes/a.txt", { status: "renamed", previous_filename: "test/a.test.ts" })])[0].why, /no longer runs/);
});
test("ordinary work and new tests are quiet", () => {
  assert.deepEqual(findings([f("src/later.ts"), f("harbor-app/app.js"), f("setup.sh"), f("AGENTS.md", { patch: "@@ -1 +1,2 @@\n a\n+b" }), f("harbor-app/settings.js"), f("src/merge-notes.ts"), f("test/new.test.ts", { status: "added", patch: "@@ -0,0 +1 @@\n+assert.ok(1);" }), f("test/a.test.ts", { patch: "@@ -1 +1,2 @@\n assert.ok(1)\n+assert.ok(2)" })]), []);
  assert.deepEqual(findings([]), []); assert.deepEqual(findings(null), []);
});
test("a planted change that edits, skips or drops a test raises the flag", () => {
  for (const [x, re] of [[{ patch: "-assert.equal(a, 1);\n+assert.equal(a, 2);" }, /1 existing check changed/], [{ patch: "-  assert.ok(a);\n-  assert.ok(b);\n+  assert.ok(a);" }, /2 checks removed, 1 added/], [{ patch: "+test.skip(\"x\", () => {" }, /skipped/], [{ patch: "+  it.only(\"x\"" }, /skipped/], [{ patch: "+test(\"x\", { skip: true }, () => {" }, /skipped/], [{ status: "removed", patch: "-x" }, /deleted/], [{ patch: undefined }, /too long/]]) assert.match(findings([f("test/a.test.ts", x)])[0]?.why ?? "none", re);
});
test("the comment can't be used to call people or break out", () => {
  const c = comment([{ file: "test/`@kurt`\n# hi.test.ts", why: "x" }]); assert.ok(c.startsWith(MARK)); assert.doesNotMatch(c, /@kurt|\n# hi/); assert.match(comment([]), /no longer/); assert.match(comment([], true), /too many/);
});
test("the workflow runs main's copy and never the pull request's code", () => {
  const y = readFileSync(new URL("../.github/workflows/check-guard.yml", import.meta.url), "utf8");
  assert.match(y, /pull_request_target/); assert.match(y, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/); assert.doesNotMatch(y, /pull_request\.head|npm |secrets\./); assert.match(y, /persist-credentials: false/); assert.match(y, /contents: read/);
});
