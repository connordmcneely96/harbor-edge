import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DEPLOYABLE, IntakeBrain, commitLabel, mainline, notLiveLine, type MainCommit } from "../../src/intake.ts";

const DEPLOY = "2026-11-03T05:00:41.251Z";

// Newest first, as GitHub lists them. #37 merged a branch whose own commit (b1) is not on main's first-parent line.
const merge37: MainCommit = { sha: "m37", message: "Merge pull request #37 from connordmcneely96/h1/embed-every-src\n\nEmbed check covers every source file (637K)", date: "2026-11-03T06:30:00Z", parents: ["g1", "b1"], files: ["setup.sh", "src/capabilities/hume.ts", "scripts/check-embeds.mjs", "AGENTS.md"] };
const branch37: MainCommit = { sha: "b1", message: "Embed check covers every source file (637K)", date: "2026-11-03T06:20:00Z", parents: ["m35"] };
const garden: MainCommit = { sha: "g1", message: "Garden: note → building", date: "2026-11-03T06:10:00Z", parents: ["m35"], files: ["knowledge/sources/x.md"] };
const merge35: MainCommit = { sha: "m35", message: "Merge pull request #35 from connordmcneely96/h1/main-guard\n\nMain guard: free stand-in for branch protection (638E)", date: "2026-11-03T05:54:24Z", parents: ["d0", "b0"], files: [".github/workflows/main-guard.yml"] };
const deployed: MainCommit = { sha: "d0", message: "Merge pull request #34 from connordmcneely96/chore/codeowners\n\nAdd CODEOWNERS", date: "2026-11-03T04:57:18Z", parents: ["x"] };

describe("not live yet (637J)", () => {
  test("mainline follows first parents and skips a PR's branch commits", () => {
    assert.deepEqual(mainline([merge37, branch37, garden, merge35, deployed]).map((c) => c.sha), ["m37", "g1", "m35", "d0"]);
  });

  test("only changes a deploy would ship count", () => {
    assert.ok(DEPLOYABLE.test("src/worker.ts"));
    assert.ok(DEPLOYABLE.test("src/capabilities/hume.ts"));
    assert.ok(DEPLOYABLE.test("setup.sh"));
    assert.ok(DEPLOYABLE.test("wrangler.toml"));
    assert.ok(!DEPLOYABLE.test("knowledge/digest.md"));
    assert.ok(!DEPLOYABLE.test(".github/workflows/main-guard.yml"));
    assert.ok(!DEPLOYABLE.test("docs/grok-bot-guide/grok-bot-guide.md"));
  });

  test("names the merged PR that is waiting for a deploy, not docs or garden writes", () => {
    const line = notLiveLine(DEPLOY, [merge37, garden, merge35]);
    assert.equal(line, "📌 Not live yet (merged after the 2026-11-03 05:00 UTC deploy): #37 Embed check covers every source file (637K). Run Deploy Harbor to ship it.");
  });

  test("says everything is live when nothing deployable merged", () => {
    assert.equal(notLiveLine(DEPLOY, [garden, merge35]), "🟢 Live: every merged change is deployed (last deploy 2026-11-03 05:00 UTC).");
  });

  test("a direct push to src is named by its commit", () => {
    const push: MainCommit = { sha: "abcdef1234", message: "hotfix intake", date: "2026-11-03T07:00:00Z", parents: ["m37"], files: ["src/intake.ts"] };
    assert.equal(commitLabel(push), "commit abcdef1 hotfix intake");
    assert.match(notLiveLine(DEPLOY, [push]), /commit abcdef1 hotfix intake\. Run Deploy Harbor to ship it\.$/);
  });

  test("a squash merge is named by its PR number", () => {
    assert.equal(commitLabel({ sha: "s", message: "Add the thing (#40)", date: "", parents: [] }), "#40 Add the thing");
  });

  test("an older deploy without the binding says so instead of guessing", () => {
    assert.match(notLiveLine(undefined, []), /^📭 Deploy check: this deploy does not report its time yet/);
  });
});

describe("status deploy line", () => {
  const brain = (env: Record<string, unknown>, gh: (m: string, p: string) => unknown) => {
    const b = Object.create(IntakeBrain.prototype) as Record<string, unknown>;
    b.env = env;
    b.gh = async (m: string, p: string) => gh(m, p);
    return b as unknown as { deployLine(): Promise<string> };
  };
  const list = [merge37, branch37, garden, merge35, deployed].map((c) => ({ sha: c.sha, commit: { message: c.message, committer: { date: c.date } }, parents: c.parents.map((sha) => ({ sha })) }));
  const files = new Map([merge37, garden, merge35].map((c) => [c.sha, c.files]));

  test("reads main since the deploy and names what is waiting", async () => {
    const calls: string[] = [];
    const b = brain({ CF_VERSION_METADATA: { id: "v", tag: "", timestamp: DEPLOY }, KNOWLEDGE_GH_REPO: "o/harbor-edge" }, (_m, p) => {
      calls.push(p);
      if (p.startsWith("/repos/o/harbor-edge/commits?")) return list;
      const sha = p.split("/").pop()!;
      return { files: (files.get(sha) ?? []).map((filename) => ({ filename })) };
    });
    assert.match(await b.deployLine(), /^📌 Not live yet .*#37 Embed check/);
    assert.ok(calls[0].includes(`since=${encodeURIComponent(DEPLOY)}`));
    assert.ok(!calls.some((c) => c.endsWith("/b1")), "branch commits are not fetched");
  });

  test("a GitHub error is reported, never swallowed", async () => {
    const b = brain({ CF_VERSION_METADATA: { id: "v", tag: "", timestamp: DEPLOY } }, () => { throw new Error("GitHub GET → 403"); });
    assert.match(await b.deployLine(), /^🔴 Deploy check failed: Error: GitHub GET → 403/);
  });
});
