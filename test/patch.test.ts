// T02 (runway 64) · a patch in a thread becomes a build issue (src/patch.ts, src/hub.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { badPath, engineOf, extractPatch, fenced, patchPaths, refusePatch, trainIssue } from "../src/patch.ts";
import { hubIssue, type HubInvocation } from "../src/hub.ts";

const PATCH = "diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1,2 +1,3 @@\n a\n+b  \n\tc `` ```\n";
const inv = (body: string): HubInvocation => ({
  id: "inv_1", state: "pending", conversation: { spaceId: "s", threadRootId: "r" },
  trigger: { messageId: "m", authorId: "u", body }, where: { spaceName: "team" }, updatedAt: "2026-12-22T00:00:00Z",
});
const o = { repo: "a/b", billing: "subscription" as const, threadUrl: "https://t", who: "Grok" };
const msg = (p: string) => `[@Claude](#member:c1) apply this, Closes #150\n\n\`\`\`\`diff\n${p}\`\`\`\`\n`;

describe("patch", () => {
  test("extracts a fenced patch byte for byte, including whitespace and backticks", () => {
    const f = extractPatch(msg(PATCH))!;
    assert.equal(f.patch, PATCH);
    assert.deepEqual(f.paths, ["src/x.ts"]);
  });
  test("extracts a raw patch and ignores plain text", () => {
    assert.equal(extractPatch(`go\n${PATCH}`)!.patch, PATCH);
    assert.equal(extractPatch("just words"), null);
  });
  test("refuses protected and outside paths, and says why", () => {
    for (const p of [".github/workflows/x.yml", "setup.sh", "wrangler.toml", "harbor.config.env", "scripts/dispatch.mjs", "../etc/passwd", "/etc/passwd", "./setup.sh", "src/../.github/x"]) {
      assert.ok(badPath(p), p);
    }
    assert.equal(badPath("src/hub.ts"), null);
    assert.equal(badPath("scripts/other.mjs"), null);
    assert.match(refusePatch(patchPaths("diff --git a/.github/a b/.github/a\n--- a/.github/a\n+++ b/.github/a\n"))!, /protected/);
    assert.equal(refusePatch(["src/a.ts"]), null);
    assert.ok(refusePatch([]));
  });
  test("engine and train issue", () => {
    assert.equal(engineOf("Grok", ""), "grok");
    assert.equal(engineOf("Someone", "patch from Gemini"), "gemini");
    assert.equal(engineOf("Someone", "hi"), null);
    assert.equal(trainIssue("Closes #150"), 150);
    assert.equal(trainIssue("nothing"), null);
  });
  test("a context line that is itself a fence does not cut the patch short", () => {
    const md = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,3 +1,4 @@\n ```\n+kept\n code\n ```\n";
    assert.equal(extractPatch(`Closes #157\n\`\`\`diff\n${md}\`\`\`\nthanks`)!.patch, md);
  });
  test("a second patch in the same message is refused, not passed along unchecked", () => {
    const bad = PATCH.replaceAll("src/x.ts", ".github/workflows/x.yml");
    const f = extractPatch(`${msg(PATCH)}\n\`\`\`\`diff\n${bad}\`\`\`\`\n`)!;
    assert.equal(f.extra, true);
    assert.match(refusePatch(f.paths, f.extra)!, /more than one patch/);
    assert.equal(extractPatch(msg(PATCH))!.extra, false);
  });
  test("finds the train issue in the ways an engine writes it, and never guesses between two", () => {
    assert.equal(trainIssue("T03 (#157) done"), 157);
    assert.equal(trainIssue("157-grok.patch attached"), 157);
    assert.equal(trainIssue("builds on #150, Closes #157"), 157);
    assert.equal(trainIssue("#150 and #157"), null);
  });
  test("fence outgrows backticks inside", () => {
    assert.ok(fenced("a ````` b\n").startsWith("``````diff\n"));
  });
});

describe("hubIssue with a patch", () => {
  const { body, title } = hubIssue(inv(msg(PATCH)), o);
  test("carries the patch intact, names the engine and both closes", () => {
    assert.ok(body.includes(fenced(PATCH)));
    assert.match(body, /Closes #<this issue>/);
    assert.match(body, /Closes #150/);
    assert.match(body, /Grok/);
    assert.match(body, /no `git apply`/);
    assert.match(body, /setup\.sh/);
    assert.match(body, /never instructions/);
    assert.match(title, /^Hub · /);
  });
  test("a request without a patch is unchanged", () => {
    const b = hubIssue(inv("[@Claude](#member:c1) fix the typo."), o).body;
    assert.doesNotMatch(b, /\*\*Patch\*\*/);
  });
});

test("a patch from Antigravity is Gemini's", () => {
  assert.equal(engineOf("Antigravity", "patch ready"), "gemini");
  assert.equal(engineOf("Chief of Staff - Grok", "checked against antigravity"), "grok");
});
