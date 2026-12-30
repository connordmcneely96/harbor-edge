// T20 · Stage store and Builds board wiring (runway 90, part 2) on real SQLite.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { stageLabel } from "../src/stage-ladder.ts";
import {
  MIN_WATCH_GAP_MS,
  NO_QUESTION,
  QUESTION_MAX,
  STAGE_UNKNOWN,
  claimBlockedAlert,
  clipQuestion,
  ensureStageTable,
  extractBlockedQuestion,
  parseStage,
  questionKey,
  readBoardStage,
  readStageRow,
  recordStageBlock,
  recordStageCheck,
  recordStageMerged,
  recordStageUnblock,
  type StageSql,
} from "../src/stage-store.ts";

function makeDb() {
  const d = new DatabaseSync(":memory:");
  const sql: StageSql = {
    exec: (q, ...b) => {
      const st = d.prepare(q);
      if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
      st.run(...(b as never[]));
      return { toArray: () => [] };
    },
  };
  return { d, sql };
}

function makeBrain(
  db: DatabaseSync,
  routes: Record<string, unknown> = {},
  envOver: Record<string, string> = {},
) {
  const kv = new Map<string, unknown>();
  const posted: { path: string; body: Record<string, unknown> }[] = [];
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: {
        exec: (q: string, ...a: unknown[]) => {
          const st = db.prepare(q);
          if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) };
          st.run(...(a as never[]));
          return { toArray: () => [] };
        },
      },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))),
      get: async (k: string) => kv.get(k),
      put: async (k: string, v: unknown) => { kv.set(k, v); },
      delete: async () => {},
      setAlarm: async () => {},
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (init?.method === "POST") {
      try { posted.push({ path: url.pathname, body: JSON.parse(String(init.body ?? "{}")) }); } catch { posted.push({ path: url.pathname, body: {} }); }
    }
    const v = routes[url.pathname] as { __status?: number } | undefined;
    if (v && typeof v === "object" && "__status" in v) return new Response("{}", { status: v.__status });
    return url.pathname in routes ? Response.json(v) : Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, {
    AGENT_ORG: "lld-team",
    AGENT_KEY: "k",
    APEX_DOMAIN: "spaces.example.com",
    INTAKE_GH_TOKEN: "t",
    INTAKE_GH_REPO: "o/harbor-edge",
    BUILD_REPOS: "o/harbor-edge",
    ...envOver,
  } as never);
  return { b, posted };
}

const bot = (body: string, at: string) => ({ user: { login: "claude[bot]" }, body, created_at: at, html_url: "https://github.com/o/harbor-edge/issues/1#c" });
const repo = "o/harbor-edge";

describe("stage-store lifecycle and honesty rules", () => {
  test("one build walks Working → Watching 1/3 → 2/3 → Ready for review → Done", () => {
    const { sql } = makeDb();
    assert.equal(readBoardStage(sql, repo, 10), null, "missing table falls back cleanly");
    const r0 = recordStageCheck(sql, { repo, pr: 10, headSha: "aaa", runId: 1, conclusion: "failure", now: 0 });
    assert.equal(r0.stage && stageLabel(r0.stage), "Working");
    const r1 = recordStageCheck(sql, { repo, pr: 10, headSha: "aaa", runId: 2, conclusion: "success", now: 100 });
    assert.equal(r1.stage && stageLabel(r1.stage), "Watching 1/3");
    const r2 = recordStageCheck(sql, { repo, pr: 10, headSha: "aaa", runId: 3, conclusion: "success", now: 200 });
    assert.equal(r2.stage && stageLabel(r2.stage), "Watching 2/3");
    const r3 = recordStageCheck(sql, { repo, pr: 10, headSha: "aaa", runId: 4, conclusion: "success", now: 300 });
    assert.equal(r3.stage && stageLabel(r3.stage), "Ready for review");
    const r4 = recordStageMerged(sql, repo, 10, "connordmcneely96", 400);
    assert.equal(r4.stage && stageLabel(r4.stage), "Done");
    assert.deepEqual(readBoardStage(sql, repo, 10), { kind: "done", label: "Done", mergedBy: "connordmcneely96" });
    // Checks and blocks after Done are ignored; first merge stands.
    assert.equal(recordStageCheck(sql, { repo, pr: 10, headSha: "bbb", runId: 5, conclusion: "failure", now: 500 }).changed, false);
    assert.equal(recordStageBlock(sql, repo, 10, "too late?", 600).changed, false);
    assert.equal(recordStageMerged(sql, repo, 10, "someone-else", 700).changed, false);
    assert.equal(readBoardStage(sql, repo, 10)?.mergedBy, "connordmcneely96");
  });

  test("a red check sends it back to Working; only exact 'success' passes", () => {
    const { sql } = makeDb();
    recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: 1, conclusion: "success", now: 1 });
    recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: 2, conclusion: "success", now: 2 });
    recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: 3, conclusion: "success", now: 3 });
    assert.equal(readBoardStage(sql, repo, 1)?.label, "Ready for review");
    const red = recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: 4, conclusion: "failure", now: 4 });
    assert.equal(red.changed, true);
    assert.equal(readBoardStage(sql, repo, 1)?.label, "Working");
    recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: 5, conclusion: "success", now: 5 });
    assert.equal(readBoardStage(sql, repo, 1)?.label, "Watching 1/3");
    for (const bad of ["neutral", "skipped", "cancelled", "", null, undefined]) {
      recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: `bad-${String(bad)}`, conclusion: bad as string, now: 6 });
      assert.equal(readBoardStage(sql, repo, 1)?.label, "Working", String(bad));
      recordStageCheck(sql, { repo, pr: 1, headSha: "a", runId: `ok-${String(bad)}`, conclusion: "success", now: 7 });
    }
  });

  test("duplicate run ID (including 0) and duplicate commit without run ID count once", () => {
    const { sql } = makeDb();
    assert.equal(recordStageCheck(sql, { repo, pr: 2, headSha: "abc", runId: 0, conclusion: "success", now: 0 }).stage?.kind, "watching");
    assert.equal(recordStageCheck(sql, { repo, pr: 2, headSha: "abc", runId: 0, conclusion: "success", now: 999_999 }).reason, "duplicate_run");
    assert.equal(readBoardStage(sql, repo, 2)?.label, "Watching 1/3");
    // No runId: same commit seen twice counts once even far later.
    assert.equal(recordStageCheck(sql, { repo, pr: 3, headSha: "DEF", conclusion: "success", now: 0 }).changed, true);
    assert.equal(recordStageCheck(sql, { repo, pr: 3, headSha: "def", conclusion: "success", now: 20 * 60_000 }).reason, "duplicate_commit");
    assert.equal(readBoardStage(sql, repo, 3)?.label, "Watching 1/3");
    // Different commit with uppercase hex resets to Working first, then counts its own first clean check.
    const next = recordStageCheck(sql, { repo, pr: 3, headSha: "999", conclusion: "success", now: 21 * 60_000 });
    assert.equal(next.reason, "reset_commit");
    assert.equal(readBoardStage(sql, repo, 3)?.label, "Watching 1/3");
  });

  test("re-reads enforce the exact 10-minute gap, including clock edges and backwards clock", () => {
    const { sql } = makeDb();
    assert.equal(recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: 0 }).stage?.kind, "watching");
    assert.equal(recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: MIN_WATCH_GAP_MS - 1 }).reason, "too_soon");
    assert.equal(readBoardStage(sql, repo, 4)?.label, "Watching 1/3");
    assert.equal(recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: -5000 }).reason, "too_soon");
    assert.equal(recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: MIN_WATCH_GAP_MS }).changed, true);
    assert.equal(readBoardStage(sql, repo, 4)?.label, "Watching 2/3");
    // Red check on reread is never delayed.
    assert.equal(recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "failure", source: "reread", now: MIN_WATCH_GAP_MS + 1 }).changed, true);
    assert.equal(readBoardStage(sql, repo, 4)?.label, "Working");
    // Walk to Ready via three clean rereads 10 min apart.
    const t0 = 1_000_000;
    recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: t0 });
    recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: t0 + MIN_WATCH_GAP_MS });
    recordStageCheck(sql, { repo, pr: 4, headSha: "s1", conclusion: "success", source: "reread", now: t0 + 2 * MIN_WATCH_GAP_MS });
    assert.equal(readBoardStage(sql, repo, 4)?.label, "Ready for review");
  });

  test("a new commit resets Ready and Watching back to Working", () => {
    const { sql } = makeDb();
    recordStageCheck(sql, { repo, pr: 5, headSha: "c1", runId: "r1", conclusion: "success", now: 1 });
    recordStageCheck(sql, { repo, pr: 5, headSha: "c1", runId: "r2", conclusion: "success", now: 2 });
    recordStageCheck(sql, { repo, pr: 5, headSha: "c1", runId: "r3", conclusion: "success", now: 3 });
    assert.equal(readBoardStage(sql, repo, 5)?.label, "Ready for review");
    const f = recordStageCheck(sql, { repo, pr: 5, headSha: "c2", runId: "r4", conclusion: "failure", now: 4 });
    assert.equal(f.reason, "reset_commit");
    assert.equal(readBoardStage(sql, repo, 5)?.label, "Working");
  });

  test("Done refuses bots (including long names) and blanks, accepts names with odd characters", () => {
    const { sql } = makeDb();
    for (const bad of ["", "   ", "claude[bot]", "dependabot[BOT]", `${"x".repeat(120)}[bot]`]) {
      const r = recordStageMerged(sql, repo, 6, bad, 1);
      assert.equal(r.reason, "invalid_merger", bad);
      assert.equal(readBoardStage(sql, repo, 6), null);
    }
    const weird = "O'Brien-José <dev> \"#1\"";
    assert.equal(recordStageMerged(sql, repo, 6, weird, 2).changed, true);
    assert.equal(readBoardStage(sql, repo, 6)?.mergedBy, weird);
  });

  test("invalid inputs, blocked/unblock, corrupted rows, and unreadable SQL", () => {
    const { d, sql } = makeDb();
    assert.equal(recordStageCheck(sql, { repo: "", pr: 1, headSha: "a", conclusion: "success" }).reason, "invalid");
    assert.equal(recordStageCheck(sql, { repo, pr: 0, headSha: "a", conclusion: "success" }).reason, "invalid");
    assert.equal(recordStageCheck(sql, { repo, pr: 1.5, headSha: "a", conclusion: "success" }).reason, "invalid");
    assert.equal(recordStageCheck(sql, { repo, pr: 1, headSha: "   ", conclusion: "success" }).reason, "no_head");

    recordStageCheck(sql, { repo, pr: 7, headSha: "a", runId: 1, conclusion: "success", now: 1 });
    recordStageBlock(sql, repo, 7, "   ", 2);
    assert.deepEqual(readBoardStage(sql, repo, 7), { kind: "blocked", label: "Blocked", question: null });
    assert.equal(readBoardStage(sql, repo, 7, true)?.private, true);
    assert.equal(readBoardStage(sql, repo, 7, true)?.question, null);
    // Blocked ignores checks until unblocked.
    assert.equal(recordStageCheck(sql, { repo, pr: 7, headSha: "b", runId: 2, conclusion: "success", now: 3 }).reason, "blocked");
    assert.equal(recordStageUnblock(sql, repo, 7, 4).reason, "unblocked");
    assert.equal(readBoardStage(sql, repo, 7)?.label, "Working");

    ensureStageTable(sql);
    for (const bad of [
      "{not json",
      JSON.stringify({ kind: "watching", clean: 9 }),
      JSON.stringify({ kind: "watching", clean: 0 }),
      JSON.stringify({ kind: "blocked", question: "", from: { kind: "working" } }),
      JSON.stringify({ kind: "blocked", question: "q?", from: { kind: "done", mergedBy: "a" } }),
      JSON.stringify({ kind: "done", mergedBy: "claude[bot]" }),
    ]) {
      d.prepare("INSERT OR REPLACE INTO pr_stages (repo, pr, head_sha, stage_json, seen_runs, last_clean_at, updated_at) VALUES (?,?,?,?,?,?,?)")
        .run(repo, 8, "a", bad, "[]", null, 1);
      assert.equal(parseStage(bad), null, bad);
      assert.deepEqual(readBoardStage(sql, repo, 8), { kind: "unknown", label: STAGE_UNKNOWN }, bad);
      assert.equal(recordStageCheck(sql, { repo, pr: 8, headSha: "a", runId: 9, conclusion: "success" }).reason, "corrupt");
    }

    const broken: StageSql = { exec: () => { throw new Error("SQLITE_IOERR"); } };
    assert.equal(readStageRow(broken, repo, 1).status, "unknown");
    assert.deepEqual(readBoardStage(broken, repo, 1), { kind: "unknown", label: STAGE_UNKNOWN });
    assert.equal(claimBlockedAlert(broken, "item", "q"), false);
  });

  test("extractBlockedQuestion and clipQuestion handle builder notes, code fences, URLs, and emojis", () => {
    assert.equal(extractBlockedQuestion([bot("**Claude finished @c's task in 40s**\n\nStop condition: `blocked`, needs approval.", "t1")]), "");
    assert.equal(extractBlockedQuestion([bot("**Claude finished @c's task in 40s**\n\n**Question:** Which repo should land this?", "t1")]), "Which repo should land this?");
    assert.equal(extractBlockedQuestion([bot("**Claude finished @c's task in 40s**\n\n### Question\nShould I drop the legacy column?", "t1")]), "Should I drop the legacy column?");
    assert.equal(extractBlockedQuestion([bot("**Claude finished @c's task in 40s**\n\n### Question about scope\nNo question here.", "t1")]), "");
    assert.equal(extractBlockedQuestion([bot("**Claude finished @c's task in 40s**\n\n```ts\nconst x = a ? b : c;\n```\nSee https://example.com/?a=1", "t1")]), "");
    assert.equal(extractBlockedQuestion([bot("**Claude finished @c's task in 40s**\n\nQuestion: none", "t1")]), "");
    assert.equal(extractBlockedQuestion([{ user: { login: "stranger" }, body: "**Claude finished**\n\nQuestion: hijack?", created_at: "t1" }]), "");
    const emojiQ = "🚀".repeat(150) + "?";
    const clipped = clipQuestion(emojiQ);
    assert.ok(clipped.length <= QUESTION_MAX);
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(clipped), "no split surrogate pair");
    assert.equal(questionKey("  Which   Repo? "), questionKey("which repo?"));
  });
});

describe("IntakeBrain webhooks, build sync, privacy, restart, and concurrency", () => {
  test("check_suite webhook advances stages, deduplicates redeliveries, and survives restart", async () => {
    const db = new DatabaseSync(":memory:");
    const { b } = makeBrain(db);
    db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, space_id, root_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run("item1", "Stage test", "promoted", "P1", "{}", 10, repo, "sp", "rt", Date.now());
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(repo, 20, "item1", `https://github.com/${repo}/pull/20`, "open", "", "sha1", Date.now());

    const suite = (id: number, sha: string, conclusion: string) => ({
      action: "completed",
      repository: { full_name: repo },
      check_suite: { id, head_sha: sha, conclusion, app: { slug: "github-actions" }, pull_requests: [{ number: 20 }] },
    });

    await b.onGitHub("check_suite", "d1", suite(101, "sha1", "success"));
    await b.onGitHub("check_suite", "d1", suite(101, "sha1", "success")); // same delivery
    await b.onGitHub("check_suite", "d2", suite(101, "sha1", "success")); // different delivery, same run
    let br = (await b.bridge()) as Record<string, any>;
    assert.equal(br.builds.review[0].stage.label, "Watching 1/3");

    // Simulate restart: new IntakeBrain on the same SQLite DB.
    const { b: restarted } = makeBrain(db);
    await restarted.onGitHub("check_suite", "d3", suite(102, "sha1", "success"));
    br = (await restarted.bridge()) as Record<string, any>;
    assert.equal(br.builds.review[0].stage.label, "Watching 2/3");

    await restarted.onGitHub("check_suite", "d4", suite(103, "sha1", "success"));
    br = (await restarted.bridge()) as Record<string, any>;
    assert.equal(br.builds.review[0].stage.label, "Ready for review");

    // New commit resets it.
    await restarted.onGitHub("check_suite", "d5", suite(201, "sha2", "failure"));
    br = (await restarted.bridge()) as Record<string, any>;
    assert.equal(br.builds.review[0].stage.label, "Working");
  });

  test("blocked build shows its question, pings once even on concurrent syncs, and redacts private cards outside their Space", async () => {
    const pubQ = "Which schema column should keep the legacy ID?";
    const privQ = "Should we keep Connor's private roadmap secret?";
    const db = new DatabaseSync(":memory:");
    const alerts: { title: string; body: string; url?: string }[] = [];
    const routes: Record<string, unknown> = {
      [`/repos/${repo}/issues/31`]: { state: "open", html_url: `https://github.com/${repo}/issues/31` },
      [`/repos/${repo}/issues/31/comments`]: [bot(`**Claude finished @c's task in 20s**\n\nQuestion: ${pubQ}\n\nStop condition: \`blocked\``, "2026-12-30T01:00:00Z")],
      [`/repos/${repo}/issues/32`]: { state: "open", html_url: `https://github.com/${repo}/issues/32` },
      [`/repos/${repo}/issues/32/comments`]: [bot(`**Claude finished @c's task in 20s**\n\nStop condition: \`blocked\``, "2026-12-30T01:00:00Z")],
      [`/repos/${repo}/issues/33`]: { state: "open", html_url: `https://github.com/${repo}/issues/33` },
      [`/repos/${repo}/issues/33/comments`]: [bot(`**Claude finished @c's task in 20s**\n\nQuestion: ${privQ}\n\nStop condition: \`blocked\``, "2026-12-30T01:00:00Z")],
    };
    const { b, posted } = makeBrain(db, routes);
    (b as unknown as { alert: (a: { title: string; body: string; url?: string }) => Promise<string[]> }).alert = async (a) => {
      alerts.push(a);
      return [];
    };

    const ins = db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, space_id, root_id, origin_space, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
    ins.run("pub-q", "Public Q", "promoted", "P1", "{}", 31, repo, "team", "r1", null, Date.now());
    ins.run("pub-none", "Public None", "promoted", "P1", "{}", 32, repo, "team", "r2", null, Date.now());
    // Intentionally mismatched space_id to verify private question never posts outside origin_space.
    ins.run("priv-q", "Secret Title", "promoted", "P1", "{}", 33, repo, "team", "r3", "priv-space", Date.now());
    // Closed unmerged PR attached to private issue so pr_stages also gets tested for redaction.
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(repo, 330, "priv-q", `https://github.com/${repo}/pull/330`, "closed", "", "s", Date.now());

    // Two concurrent syncBuilds calls at once.
    await Promise.all([b.syncBuilds([], true), b.syncBuilds([], true)]);

    const br = (await b.bridge()) as Record<string, any>;
    const byIssue = (n: number) => br.builds.building.find((x: any) => x.issue?.endsWith(`/${n}`));
    assert.equal(byIssue(31).blocked.question, pubQ);
    assert.equal(byIssue(32).blocked.question, null);
    assert.equal(byIssue(33).blocked.private, true);
    assert.equal(byIssue(33).blocked.question, null);
    assert.ok(!JSON.stringify(br).includes(privQ), "private question never leaves its Space via Bridge");
    assert.ok(!String(db.prepare("SELECT build FROM items WHERE id = 'priv-q'").get()?.build).includes(privQ), "private question not stored in items.build");
    assert.ok(!posted.some((p) => p.path.includes("/team/") && JSON.stringify(p.body).includes(privQ)), "private question not posted to another Space");
    assert.equal(alerts.filter((a) => a.body.includes(pubQ)).length, 1, "public question pings once");
    assert.equal(alerts.filter((a) => a.body.includes(NO_QUESTION)).length, 1, "no-question build pings once");
    assert.ok(!alerts.some((a) => a.body.includes(privQ) || a.body.includes("Secret Title")), "private alert omits question and title");
    assert.equal(alerts.length, 3);

    // Same question repeated in a newer comment does not ping a second time; a new question pings once.
    routes[`/repos/${repo}/issues/31/comments`] = [bot(`**Claude finished @c's task in 25s**\n\nQuestion: ${pubQ}\n\nStop condition: \`blocked\``, "2026-12-30T02:00:00Z")];
    await b.syncBuilds([], true);
    assert.equal(alerts.length, 3, "same question does not ping twice");

    const pubQ2 = "Should we also drop the backup table?";
    routes[`/repos/${repo}/issues/31/comments`] = [bot(`**Claude finished @c's task in 30s**\n\nQuestion: ${pubQ2}\n\nStop condition: \`blocked\``, "2026-12-30T03:00:00Z")];
    await b.syncBuilds([], true);
    assert.equal(alerts.length, 4, "different question pings once");
    assert.ok(alerts[3]!.body.includes(pubQ2));
  });
});

describe("connected end to end (Claude's review, 30 Dec)", () => {
  const seed = (db: DatabaseSync, over: Record<string, unknown> = {}) => {
    const x = { id: "it", title: "A thing", status: "promoted", priority: "P1", card: "{}", issue: 10, issue_repo: repo, space_id: "sp", root_id: "rt", created_at: Date.now(), ...over };
    db.prepare(`INSERT INTO items (${Object.keys(x).join(",")}) VALUES (${Object.keys(x).map(() => "?").join(",")})`).run(...(Object.values(x) as never[]));
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(repo, 20, "it", "u", "open", "", "sha1", Date.now());
  };
  test("one CI run per commit still reaches Ready, by re-reading at least ten minutes apart; an unfinished or unread look is not one; a merge names the person", async () => {
    const db = new DatabaseSync(":memory:"), { b } = makeBrain(db); seed(db);
    const real = Date.now; let t = real(), checks: unknown = { check_runs: [{ conclusion: "success", app: { slug: "github-actions" } }, { conclusion: "skipped", app: { slug: "github-actions" } }] };
    b.gh = async (_m: string, p: string) => { if (p.includes("check-runs")) { if (!checks) throw new Error("GitHub → 502"); return checks; } return []; };
    const label = () => readBoardStage(b.ctx.storage.sql, repo, 20)?.label, look = () => b.rereadStages(repo, [{ number: 20, state: "open", head: { sha: "sha1" } }]);
    Date.now = () => t;
    try {
      await look(); assert.equal(label(), undefined, "nothing to watch yet");
      await b.onGitHub("check_suite", "a1", { action: "completed", repository: { full_name: repo }, check_suite: { id: 1, head_sha: "sha1", conclusion: "success", app: { slug: "github-actions" }, pull_requests: [{ number: 20 }] } });
      assert.equal(label(), "Watching 1/3");
      t += 9 * 60_000; await look(); assert.equal(label(), "Watching 1/3", "too soon");
      const ok = checks; t += 2 * 60_000; checks = null; await look(); checks = { check_runs: [{ conclusion: null, app: { slug: "github-actions" } }] }; await look(); checks = { check_runs: [] }; await look(); assert.equal(label(), "Watching 1/3");
      checks = ok; await look(); assert.equal(label(), "Watching 2/3"); t += 11 * 60_000; await look(); assert.equal(label(), "Ready for review");
      await b.onGitHub("pull_request", "a2", { action: "closed", repository: { full_name: repo }, pull_request: { number: 20, title: "T", html_url: "u", merged: true, merged_by: { login: "connordmcneely96" }, head: { sha: "sha1", ref: "x" } } });
      assert.equal(label(), "Done"); assert.equal(readBoardStage(b.ctx.storage.sql, repo, 20)?.mergedBy, "connordmcneely96");
    } finally { Date.now = real; }
  });
  test("the webhook path keeps the question too, a private one stays in its Space, and a finished retry clears it", async () => {
    for (const priv of [false, true]) {
      const db = new DatabaseSync(":memory:"), { b } = makeBrain(db), said: string[] = [], told: any[] = []; seed(db, priv ? { origin_space: "sp" } : {});
      b.say = async (_s: string, _r: string, x: string) => void said.push(x); b.alert = async (a: any) => { told.push(a); return []; };
      const comment = (body: string, at: string) => b.onGitHub("issue_comment", at, { action: "created", repository: { full_name: repo }, issue: { number: 10, html_url: "https://gh/10", labels: [] }, comment: { user: { login: "claude[bot]" }, created_at: at, body } });
      await comment("**Claude finished @c's task in 1m**\n\nStop condition: `blocked`\n\nQuestion: Which table keeps the old ID?", "2026-12-30T10:00:00Z");
      const kept = String(db.prepare("SELECT build FROM items").get()!.build);
      assert.match(said[0]!, /Which table keeps the old ID\?/); assert.equal(told.length, 1); assert.equal(told[0].level, "high");
      assert.equal(kept.includes("Which table"), !priv); assert.equal(JSON.stringify(told).includes("Which table"), !priv);
      assert.doesNotMatch(JSON.stringify(readBoardStage(b.ctx.storage.sql, repo, 20, priv)), priv ? /Which table/ : /zzz/); assert.equal(readBoardStage(b.ctx.storage.sql, repo, 20)?.kind, "blocked");
      await comment("**Claude finished @c's task in 2m**\n\nAll done.", "2026-12-30T11:00:00Z");
      assert.equal(readBoardStage(b.ctx.storage.sql, repo, 20)?.label, "Working");
    }
  });
});
