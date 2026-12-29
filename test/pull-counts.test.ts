// 638V correction (runway 29i): standup and status count every PR across build repos, card or not.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  ensurePullCounts,
  readPullCounts,
  recordMainMerges,
  recordPullList,
  recordPullWebhook,
  renderStandup,
  type PullCountSql,
} from "../src/pull-counts.ts";
import { IntakeBrain } from "../src/intake.ts";

function makeSql(): PullCountSql {
  const d = new DatabaseSync(":memory:");
  const sql: PullCountSql = {
    exec: (q, ...b) => {
      const st = d.prepare(q);
      if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
      st.run(...(b as never[]));
      return { toArray: () => [] };
    },
  };
  ensurePullCounts(sql);
  return sql;
}

function makeBrain(routes: Record<string, unknown>, envOver: Record<string, string> = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const seen: string[] = [];
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: {
        exec: (q: string, ...a: unknown[]) => {
          const st = db.prepare(q);
          if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] };
          st.run(...(a as never[]));
          return { toArray: () => [] };
        },
      },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k),
      put: async (k: string, v: unknown) => { kv.set(k, v); },
      delete: async (k: string) => { kv.delete(k); },
      setAlarm: async () => {},
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    seen.push(url.pathname);
    const v = routes[url.pathname] as { __status?: number } | undefined;
    if (v && typeof v === "object" && "__status" in v) {
      return new Response('{"message":"Resource not accessible by personal access token"}', { status: v.__status });
    }
    return url.pathname in routes ? Response.json(v) : Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(
    ctx as never,
    {
      AGENT_KEY: "k",
      AGENT_ORG: "lld-team",
      APEX_DOMAIN: "spaces.example.com",
      INTAKE_GH_TOKEN: "t",
      INTAKE_GH_REPO: "o/harbor-edge",
      BUILD_REPOS: "o/harbor-edge,o/nexus",
      ...envOver,
    } as never,
  );
  return { b, db, seen };
}

const isoAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const mergeCommit = (pr: number, branch: string, title: string, date: string) => ({
  sha: `m${pr}`,
  commit: { message: `Merge pull request #${pr} from o/${branch}\n\n${title}`, committer: { date } },
});

describe("pull-counts helper", () => {
  test("a merged PR counts once across webhook, pulls list and mainMerges; same number in another repo counts separately", () => {
    const sql = makeSql();
    const now = Date.parse("2026-12-26T20:00:00Z");
    const mergedAt = "2026-12-26T18:00:00Z";
    assert.equal(recordPullWebhook(sql, "o/harbor-edge", "closed", { number: 42, merged: true, merged_at: mergedAt }, now), true);
    assert.equal(recordPullList(sql, "o/harbor-edge", [{ number: 42, state: "closed", merged_at: mergedAt }]), 1);
    assert.equal(recordMainMerges(sql, "o/harbor-edge", [{ pr: 42, at: Date.parse("2026-12-26T18:05:00Z") }]), 1);
    assert.deepEqual(readPullCounts(sql, now), { review: 0, merged: 1 });

    // Same PR number in a second repo is a distinct pull request.
    recordMainMerges(sql, "o/nexus", [{ pr: 42, at: Date.parse("2026-12-26T19:00:00Z") }]);
    assert.deepEqual(readPullCounts(sql, now), { review: 0, merged: 2 });
  });

  test("a late opened, reopened, draft or unmerged closed event never reopens a merged PR or moves merged_at", () => {
    const sql = makeSql();
    const now = Date.parse("2026-12-26T20:00:00Z");
    const merged25hAgo = "2026-12-25T19:00:00Z";
    recordPullWebhook(sql, "o/harbor-edge", "closed", { number: 7, merged: true, merged_at: merged25hAgo }, now);
    recordPullWebhook(sql, "o/harbor-edge", "opened", { number: 7, state: "open", draft: false }, now);
    recordPullWebhook(sql, "o/harbor-edge", "reopened", { number: 7, state: "open", draft: false }, now);
    recordPullWebhook(sql, "o/harbor-edge", "ready_for_review", { number: 7, state: "open", draft: false }, now);
    recordPullWebhook(sql, "o/harbor-edge", "converted_to_draft", { number: 7, state: "open", draft: true }, now);
    recordPullWebhook(sql, "o/harbor-edge", "closed", { number: 7, merged: false }, now);
    recordPullList(sql, "o/harbor-edge", [{ number: 7, state: "open", draft: false }]);
    recordMainMerges(sql, "o/harbor-edge", [{ pr: 7, at: now }]);
    // Still merged with its original timestamp (25h ago), so neither waiting nor merged today.
    assert.deepEqual(readPullCounts(sql, now), { review: 0, merged: 0 });
  });

  test("drafts are not waiting for review until marked ready, and open PRs converted to draft stop counting", () => {
    const sql = makeSql();
    const now = Date.parse("2026-12-26T20:00:00Z");
    recordPullWebhook(sql, "o/harbor-edge", "opened", { number: 1, state: "open", draft: true }, now);
    recordPullWebhook(sql, "o/harbor-edge", "opened", { number: 2, state: "open", draft: false }, now);
    recordPullList(sql, "o/nexus", [
      { number: 3, state: "open", draft: true },
      { number: 4, state: "open", draft: false },
    ]);
    assert.deepEqual(readPullCounts(sql, now), { review: 2, merged: 0 });

    recordPullWebhook(sql, "o/harbor-edge", "ready_for_review", { number: 1, state: "open", draft: false }, now);
    recordPullWebhook(sql, "o/harbor-edge", "converted_to_draft", { number: 2, state: "open", draft: true }, now);
    assert.deepEqual(readPullCounts(sql, now), { review: 2, merged: 0 });

    recordPullWebhook(sql, "o/harbor-edge", "closed", { number: 1, merged: false }, now);
    assert.deepEqual(readPullCounts(sql, now), { review: 1, merged: 0 });

    recordPullWebhook(sql, "o/harbor-edge", "reopened", { number: 1, state: "open", draft: false }, now);
    assert.deepEqual(readPullCounts(sql, now), { review: 2, merged: 0 });
  });

  test("renderStandup shows with no dispatched card when there is something to count, keeps queued, and warns on GitHub gaps", () => {
    assert.equal(renderStandup({ review: 0, merged: 0 }, { dispatched: 0, queued: 0 }), "");
    assert.equal(
      renderStandup({ review: 0, merged: 2 }, { dispatched: 0, queued: 0 }),
      "\n🧭 **Standup:** 0 PRs waiting for review · 2 merged in the last day.",
    );
    assert.equal(
      renderStandup({ review: 1, merged: 1 }, { dispatched: 1, queued: 3 }),
      "\n🧭 **Standup:** 1 PR waiting for review · 1 merged in the last day · 3 queued for a lane.",
    );
    assert.equal(
      renderStandup(
        { review: 0, merged: 0 },
        { dispatched: 0, queued: 0, gaps: { pullsFailed: ["o/harbor-edge"], mergesFailed: ["o/harbor-edge"] } },
      ),
      "\n🧭 **Standup:** open PRs unknown · merged count unknown (count may be incomplete: couldn't read GitHub for harbor-edge).",
    );
    assert.equal(
      renderStandup(
        { review: 2, merged: 0 },
        { dispatched: 0, queued: 1, gaps: { pullsFailed: [], mergesFailed: ["o/nexus"] } },
      ),
      "\n🧭 **Standup:** 2 PRs waiting for review · merged count unknown · 1 queued for a lane (count may be incomplete: couldn't read GitHub for nexus).",
    );
    assert.equal(
      renderStandup(
        { review: 0, merged: 2 },
        { dispatched: 0, queued: 0, gaps: { pullsFailed: ["o/harbor-edge"], mergesFailed: [] } },
      ),
      "\n🧭 **Standup:** open PRs unknown · 2 merged in the last day (count may be incomplete: couldn't read GitHub for harbor-edge).",
    );
  });

  test("missing commit dates in mainMerges do not invent a merge time", () => {
    const sql = makeSql();
    const now = Date.parse("2026-12-26T20:00:00Z");
    recordMainMerges(sql, "o/harbor-edge", [{ pr: 9, at: 0 }]);
    assert.deepEqual(readPullCounts(sql, now), { review: 0, merged: 0 });
    recordPullList(sql, "o/harbor-edge", [{ number: 9, state: "closed", merged_at: "2026-12-26T15:00:00Z" }]);
    assert.deepEqual(readPullCounts(sql, now), { review: 0, merged: 1 });
  });
});

describe("IntakeBrain standup and webhook integration", () => {
  test("card-less merged PR counts once without entering pulls, and sync sees the same PR without extra per-PR requests", async () => {
    const mergedAt = isoAgo(2);
    const { b, db, seen } = makeBrain({
      "/repos/o/harbor-edge/pulls": [
        { number: 51, state: "closed", merged_at: mergedAt, draft: false },
        { number: 52, state: "open", draft: true },
        { number: 53, state: "open", draft: false },
      ],
      "/repos/o/harbor-edge/commits": [mergeCommit(51, "feat/x", "Add x", mergedAt)],
      "/repos/o/nexus/pulls": [],
      "/repos/o/nexus/commits": [],
    });

    const res = await b.onGitHub("pull_request", "d1", {
      action: "closed",
      repository: { full_name: "o/harbor-edge" },
      pull_request: { number: 51, title: "Add x", html_url: "https://github.com/o/harbor-edge/pull/51", body: "", merged: true, merged_at: mergedAt },
    });
    assert.equal(res, "no matching card");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pulls").get()?.n, 0, "card-less PR must not enter pulls");

    // Late opened event on the same PR must not reopen it.
    await b.onGitHub("pull_request", "d2", {
      action: "opened",
      repository: { full_name: "o/harbor-edge" },
      pull_request: { number: 51, title: "Add x", html_url: "https://github.com/o/harbor-edge/pull/51", body: "", draft: false },
    });

    // Repo outside buildRepos() is ignored.
    await b.onGitHub("pull_request", "d3", {
      action: "closed",
      repository: { full_name: "other/repo" },
      pull_request: { number: 99, merged: true, merged_at: isoAgo(1) },
    });

    await b.syncBuilds([], true);
    assert.ok(!seen.some((p) => /\/pulls\/\d+$/.test(p)), "sync must not request individual PRs");

    const status = await b.statusLine();
    assert.match(status, /🧭 \*\*Standup:\*\* 1 PR waiting for review · 1 merged in the last day\./);
  });

  test("PR merged 25 hours ago with a check_suite result today does not count", async () => {
    const { b, db } = makeBrain({});
    db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES ('c1','Card','promoted','P1','{}',10,'o/harbor-edge',?)").run(Date.now() - 3 * 86_400_000);
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES ('o/harbor-edge', 20, 'c1', 'u20', 'open', '', 's1', ?)").run(Date.now() - 30 * 3_600_000);

    await b.onGitHub("pull_request", "m1", {
      action: "closed",
      repository: { full_name: "o/harbor-edge" },
      pull_request: { number: 20, title: "Old merge", html_url: "u20", body: "Closes #10", merged: true, merged_at: isoAgo(25), head: { sha: "s1" } },
    });
    await b.onGitHub("check_suite", "chk1", {
      action: "completed",
      repository: { full_name: "o/harbor-edge" },
      check_suite: { conclusion: "success", head_sha: "s1", app: { slug: "github-actions" }, pull_requests: [{ number: 20 }] },
    });

    const status = await b.statusLine();
    assert.match(status, /🧭 \*\*Standup:\*\* 0 PRs waiting for review · 0 merged in the last day\./);
  });

  test("unreadable GitHub warns that the standup count may be incomplete and clears once readable", async () => {
    const routes: Record<string, unknown> = {
      "/repos/o/harbor-edge/pulls": { __status: 403 },
      "/repos/o/harbor-edge/commits": { __status: 403 },
      "/repos/o/nexus/pulls": [],
      "/repos/o/nexus/commits": [],
    };
    const { b, db } = makeBrain(routes);
    await b.syncBuilds([], true);
    assert.deepEqual(JSON.parse(String(db.prepare("SELECT gaps FROM pull_gaps").get()?.gaps)), { pullsFailed: ["o/harbor-edge"], mergesFailed: ["o/harbor-edge"] }, "kept through a restart");
    let status = await b.statusLine();
    assert.match(status, /open PRs unknown · merged count unknown \(count may be incomplete: couldn't read GitHub for harbor-edge\)\./);

    routes["/repos/o/harbor-edge/pulls"] = [{ number: 60, state: "open", draft: false }];
    routes["/repos/o/harbor-edge/commits"] = [mergeCommit(61, "main-fix", "Fix", isoAgo(1))];
    await b.syncBuilds([], true);
    status = await b.statusLine();
    assert.match(status, /🧭 \*\*Standup:\*\* 1 PR waiting for review · 1 merged in the last day\./);
  });
});
