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
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {},
    },
  };
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const key = url.pathname;
    seen.push(key);
    const v = routes[key] as { __status?: number } | undefined;
    if (v && typeof v === "object" && "__status" in v) return new Response('{"message":"Resource not accessible by personal access token"}', { status: v.__status });
    return key in routes ? Response.json(routes[key]) : Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge,o/nexus" } as never);
  const add = (id: string, issue: number, repo = "o/harbor-edge", at = Date.now()) =>
    db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, `T ${id}`, "promoted", "P1", "{}", issue, repo, at);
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
    // "fine" finished with its issue open and no PR: since 8 Nov that is a stopped build (needs a person), not one in progress.
    assert.deepEqual(tally, { checked: 4, fixed: 4, failed: 1 });
    const { builds } = (await b.bridge()) as Record<string, any>;
    assert.deepEqual(builds.shipped.map((x: any) => x.id), [trackerId("merged")]);
    assert.equal(builds.building[0].id, trackerId("failed"), "failures sort first");
    assert.equal(builds.building[0].failed.job, "https://github.com/o/harbor-edge/actions/runs/1");
    assert.equal(builds.failed, 1);
    assert.ok(!builds.building.some((x: any) => x.id === trackerId("dropped")), "an issue closed without a PR leaves the board");
    assert.ok(builds.building.some((x: any) => x.id === trackerId("fine") && !x.failed && x.blocked?.reason === "no_pr"));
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

describe("board truth (7 Nov: merged 2 Nov builds still under Building)", () => {
  test("old merged builds are found even behind many settled cards, and settled cards stop being re-checked", async () => {
    const routes: Record<string, unknown> = {
      "/repos/o/harbor-edge/pulls": [{ number: 33, title: "Hume", html_url: "https://github.com/o/harbor-edge/pull/33", body: "Closes #30", state: "closed", merged_at: new Date(Date.now() - 5 * 86_400_000).toISOString(), head: { ref: "claude/issue-30-x", sha: "s" } }],
    };
    for (let n = 100; n < 140; n++) routes[`/repos/o/harbor-edge/issues/${n}`] = { state: "closed", state_reason: "not_planned" };
    const { b, add, seen } = brain(routes);
    add("hume", 30, "o/harbor-edge", Date.now() - 5 * 86_400_000); // oldest
    for (let n = 100; n < 140; n++) add(`settled-${n}`, n); // 40 newer cards, closed without a PR
    await b.syncBuilds([], true);
    const { builds } = (await b.bridge()) as Record<string, any>;
    assert.deepEqual(builds.shipped.map((x: any) => x.id), [trackerId("hume")], "the 2 Nov merge is Shipped");
    assert.equal(builds.building.length, 0, "nothing merged or closed is left under Building");
    seen.length = 0;
    await b.syncBuilds([], true);
    assert.ok(!seen.some((p) => /\/issues\/1[0-3]\d$/.test(p)), "closed cards aren't fetched again");
  });
  test("a failed build stops holding its lane, and the waiting spec takes the slot", async () => {
    const { b, db, add } = brain({
      "/repos/o/harbor-edge/issues/73": { state: "open", html_url: "https://github.com/o/harbor-edge/issues/73" },
      "/repos/o/harbor-edge/issues/73/comments": [bot("**Claude encountered an error after 0s**", "2026-11-05T17:43:00Z")],
      "/repos/o/harbor-edge/issues": [{ number: 73 }, { number: 97 }],
    });
    add("postman", 73); add("skills", 97);
    db.prepare("INSERT INTO items (id, title, status, priority, card, created_at) VALUES ('waiting','W','queued','P1','{}',1)").run();
    const dispatched: string[] = [];
    (b as unknown as { promote: (id: string) => Promise<void> }).promote = async (id) => { dispatched.push(id); };
    const lanes = () => (b as unknown as { openInLane: (l: string) => Promise<number> }).openInLane("engine");
    assert.equal(await lanes(), 2, "before: both open issues count");
    await b.syncBuilds([], true);
    assert.equal(await lanes(), 1, "after: the errored build no longer counts");
    assert.deepEqual(dispatched, ["waiting"], "the queued spec is offered the freed slot");
  });
});

describe("Bridge numbers follow GitHub (7 Nov audit)", () => {
  test("a pull recorded as open but merged on GitHub is corrected; In review counts only real open PRs", async () => {
    const { b, db } = brain({ "/repos/o/harbor-edge/pulls/99": { state: "closed", merged_at: new Date().toISOString() }, "/repos/o/harbor-edge/pulls/100": { state: "open" } });
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES ('o/harbor-edge', 99, NULL, 'u99', 'open', '', '', 1), ('o/harbor-edge', 100, NULL, 'u100', 'open', '', '', 2)").run();
    await b.syncBuilds([], true);
    const d = (await b.bridge()) as Record<string, any>;
    assert.equal(d.review.open, 1);
    assert.equal(d.review.mergedToday, 1);
  });
  test("a PR closed without merging puts the card back under Building, and a closed issue then settles it", async () => {
    const routes: Record<string, unknown> = {
      "/repos/o/harbor-edge/pulls": [{ number: 5, title: "x", html_url: "u5", body: "Closes #4", state: "closed", merged_at: null, head: { ref: "claude/issue-4-x", sha: "s" } }],
      "/repos/o/harbor-edge/issues/4": { state: "open", html_url: "i4" },
    };
    const { b, add } = brain(routes);
    add("rework", 4);
    await b.syncBuilds([], true);
    let builds = ((await b.bridge()) as Record<string, any>).builds;
    assert.deepEqual(builds.building.map((x: any) => x.id), [trackerId("rework")]);
    routes["/repos/o/harbor-edge/issues/4"] = { state: "closed", state_reason: "not_planned" };
    await b.syncBuilds([], true);
    (b as unknown as { bridgeCache: unknown }).bridgeCache = null;
    builds = ((await b.bridge()) as Record<string, any>).builds;
    assert.equal(builds.building.length, 0);
  });
});

