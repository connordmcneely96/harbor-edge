// #422 (runway 167, part 1): what was planned against what was built.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePlanAndDiff, parseDiff, parseIssue, quiz } from "../scripts/plan-vs-built.mjs";

const ISSUE = `
## Files you may touch
\`src/a.ts\` (new), \`test/a.test.ts\` (new)

## What to build
- Add helper A.

## Proof
An outside file is flagged; a rename counts once.
`;

test("proof: a file outside the plan is listed as unplanned", () => {
  const diff = parseDiff(`
diff --git a/src/a.ts b/src/a.ts
new file mode 100644
+++ b/src/a.ts
+export const a = 1;
diff --git a/src/extra.ts b/src/extra.ts
new file mode 100644
+++ b/src/extra.ts
+export const extra = 2;
`);
  const report = comparePlanAndDiff(parseIssue(ISSUE), diff, "src/extra.ts was needed for types");
  assert.deepEqual(report.unplanned, ["src/extra.ts"]);
  assert.equal(report.departures.find((d) => d.item === "src/extra.ts").status, "said why");
});

test("proof: a renamed file is one departure, not two", () => {
  const diff = parseDiff(`
diff --git a/src/old.ts b/src/new.ts
similarity index 100%
rename from src/old.ts
rename to src/new.ts
`);
  const report = comparePlanAndDiff(parseIssue(ISSUE), diff);
  assert.deepEqual(report.unplanned, ["src/old.ts -> src/new.ts"]);
  assert.equal(report.departures.filter((d) => d.kind === "unplanned-rename").length, 1);
});

test("proof: an empty diff is nothing was built", () => {
  const diff = parseDiff("   \n\t  ");
  assert.equal(diff.status, "nothing was built");
  const report = comparePlanAndDiff(parseIssue(ISSUE), diff);
  assert.equal(report.status, "nothing was built");
  const q = quiz(parseIssue(ISSUE), diff);
  assert.equal(q.length, 3);
  assert.match(q[0].answer, /Nothing was built/);
});

test("proof: a broken diff exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "pvb-422-"));
  try {
    const issuePath = join(dir, "issue.md");
    const diffPath = join(dir, "bad.diff");
    writeFileSync(issuePath, ISSUE, "utf8");
    writeFileSync(diffPath, "not a unified diff at all", "utf8");
    const res = spawnSync(process.execPath, ["scripts/plan-vs-built.mjs", "--issue", issuePath, "--diff", diffPath], {
      encoding: "utf8",
    });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /could not read/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("quiz returns three questions with answers and handles proof hints", () => {
  const diff = parseDiff(`
diff --git a/src/a.ts b/src/a.ts
+++ b/src/a.ts
+export const a = 1;
diff --git a/test/a.test.ts b/test/a.test.ts
+++ b/test/a.test.ts
+test("outside file is flagged", () => {});
`);
  const plan = parseIssue(ISSUE);
  const report = comparePlanAndDiff(plan, diff);
  assert.equal(report.unprovenHints.length, 1);
  assert.match(report.unprovenHints[0].hint, /^hint:/);
  assert.equal(quiz(plan, diff).length, 3);
});

test("break cases: empty issue and odd characters stay safe", () => {
  assert.equal(parseIssue("").status, "could not read");
  assert.equal(parseDiff(null).status, "could not read");
});

test("review: a plan that names no files can't call one unplanned", () => {
  const plan = parseIssue("## What to build\n- a thing\n");
  const diff = parseDiff("diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n");
  const r = comparePlanAndDiff(plan, diff);
  assert.deepEqual([r.fileList, r.unplanned], ["not on record", []]);
  assert.match(quiz(plan, diff)[0].answer, /^Can't tell/);
});
