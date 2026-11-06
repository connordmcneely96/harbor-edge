// 638V: the Builds board follows GitHub — missed webhooks are repaired, builder errors show and ping once.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain, builderVerdict, pullsByIssue, checkWord } from "../../src/intake.ts";
import { trackerId } from "../../src/sprints.ts";

const bot = (body: string, at: string) => ({ user: { login: "claude[bot]" }, body, created_at: at, html_url: "https://github.com/o/r/issues/1#c" });

describe("builder verdict from issue comments", () => {
  test("the latest builder comment decides; people's comments don't count", () => {
    assert.equal(builderVerdict([]), null);
    assert.equal(builderVerdict([{ user: { login: "connor" }, body: "**Claude encountered an error after 0s**", created_at: "2026-11-05T10:00Z" }]), null);
    const failed = builderVerdict([bot("**Claude encountered an error after 0s** —— [View job](https://github.com/o/r/actions/runs/9)", "2026-11-05T10:00Z")]);
    assert.deepEqual(failed, { state: "failed", at: "2026-11-05T10:00Z", job: "https://github.com/o/r/actions/runs/9", after: "0s" });
    const retried = builderVerdict([bot("**Claude encountered an error after 0s**", "2026-11-05T10:00Z"), bot("**Claude finished @c's task in 2m 12s** —— [View job](https://github.com/o/r/actions/runs/10)", "2026-11-05T11:00Z")]);
    assert.equal(retried?.state, "ok", "a successful rerun clears the failure");
  });
  test("an issue's PR: Closes #N or claude/issue-N, merged wins", () => {
    const m = pullsByIssue([
      { number: 1, title: "", html_url: "u1", body: "Closes #5", state: "closed", merged_at: null },
      { number: 2, title: "", html_url: "u2", body: "", head: { ref: "claude/issue-5-2026" }, state: "closed", merged_at: "2026-11-05T12:00:00Z" },
      { number: 3, title: "", html_url: "u3", body: "fixes #6", state: "open", merged_at: null },
      { number: 4, title: "", html_url: "u4", body: "no link", state: "open" },
    ]);
    assert.equal(m.get(5)?.number, 2);
    assert.equal(m.get(6)?.number, 3);
    assert.equal(m.size, 2);
  });
  test("checks word", () => {
    assert.equal(checkWord("abc123:failure"), "failure");
    assert.equal(checkWord("success"), "success");
    assert.equal(checkWord(""), null);
  });
});

function brain(routes: Record<string, unknown>) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {},
    },
  };
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const key = url.pathname;
    seen.push(key);
    return key in routes ? Response.json(routes[key]) : Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge,o/nexus" } as never);
  const add = (id: string, issue: number, repo = "o/harbor-edge") =>
    db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, `T ${id}`, "promoted", "P1", "{}", issue, repo, Date.now());
  return { b, db, add, seen };
}

describe("syncBuilds (638V)", () => {
  test("merged-but-missed, failed and closed builds land in the right column", async () => {
    const { b, add } = brain({
      "/repos/o/harbor-edge/pulls": [{ number: 88, title: "x", html_url: "https://github.com/o/harbor-edge/pull/88", body: "Closes #87", state: "closed", merged_at: new Date().toISOString(), head: { ref: "claude/issue-87-x", sha: "s" } }],
      "/repos/o/harbor-edge/issues/74": { state: "open", html_url: "https://github.com/o/harbor-edge/issues/74" },
      "/repos/o/harbor-edge/issues/74/comments": [bot("**Claude encountered an error after 0s** —— [View job](https://github.com/o/harbor-edge/actions/runs/1)", "2026-11-05T17:43:00Z")],
      "/repos/o/harbor-edge/issues/57": { state: "closed", state_reason: "not_planned" },
      "/repos/o/nexus/issues/50": { state: "open", html_url: "https://github.com/o/nexus/issues/50" },
      "/repos/o/nexus/issues/50/comments": [bot("**Claude finished @c's task in 2m**", "2026-11-05T18:00:00Z")],
    });
    add("merged", 87); add("failed", 74); add("dropped", 57); add("fine", 50, "o/nexus");
    const tally = await b.syncBuilds([], true);
    assert.deepEqual(tally, { checked: 4, fixed: 3, failed: 1 });
    const { builds } = (await b.bridge()) as Record<string, any>;
    assert.deepEqual(builds.shipped.map((x: any) => x.id), [trackerId("merged")]);
    assert.equal(builds.building[0].id, trackerId("failed"), "failures sort first");
    assert.equal(builds.building[0].failed.job, "https://github.com/o/harbor-edge/actions/runs/1");
    assert.equal(builds.failed, 1);
    assert.ok(!builds.building.some((x: any) => x.id === trackerId("dropped")), "an issue closed without a PR leaves the board");
    assert.ok(builds.building.some((x: any) => x.id === trackerId("fine") && !x.failed));
  });
  test("a failure is announced once, not on every sync", async () => {
    const { b, add, seen } = brain({
      "/repos/o/harbor-edge/issues/74": { state: "open", html_url: "u" },
      "/repos/o/harbor-edge/issues/74/comments": [bot("**Claude encountered an error after 0s**", "2026-11-05T17:43:00Z")],
    });
    add("failed", 74);
    assert.equal((await b.syncBuilds([], true)).fixed, 1);
    assert.equal((await b.syncBuilds([], true)).fixed, 0);
    assert.ok(seen.length > 0);
  });
  test("throttled to one pass per two minutes unless forced", async () => {
    const { b, add, seen } = brain({});
    add("x", 1);
    await b.syncBuilds(); const n = seen.length;
    await b.syncBuilds();
    assert.equal(seen.length, n);
  });
});
