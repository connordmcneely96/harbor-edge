// 8 Nov: the Builds tab and Bridge showed false data. H-7D6VKE sat under Building after its builder stopped as
// `blocked`; merged PR #104 (H-68NQ2B) never reached Shipped; "Recent PRs" said "No pull requests yet". Harbor's token
// couldn't read pull requests in the private repo and the 403 was read as "no PRs".
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain, builderVerdict, mainMerges, mergeFor } from "../../src/intake.ts";
import { trackerId } from "../../src/sprints.ts";

const bot = (body: string, at: string) => ({ user: { login: "claude[bot]" }, body, created_at: at, html_url: "https://github.com/o/r/issues/1#c" });

// The real note from harbor-edge #103 (trimmed).
const BLOCKED_NOTE = `**Claude finished @connordmcneely96's task in 40s** —— [View job](https://github.com/o/harbor-edge/actions/runs/42425743556)

---
### H-7D6VKE · Vendor blank-page skill: **blocked** (no network access to the source)

So I made **no changes**, pushed nothing and opened no PR.

Stop condition: \`blocked\`, needs approval from Connor.`;

const merge = (pr: number, branch: string, title: string, date: string) => ({ sha: `m${pr}`, commit: { message: `Merge pull request #${pr} from connordmcneely96/${branch}\n\n${title}`, committer: { date } } });
const plain = (msg: string, date: string) => ({ sha: "p", commit: { message: msg, committer: { date } } });

describe("reading GitHub (8 Nov)", () => {
  test("a builder that finishes as blocked is blocked, not building", () => {
    const v = builderVerdict([bot(BLOCKED_NOTE, "2026-11-07T23:33:13Z")]);
    assert.equal(v?.state, "blocked");
    assert.equal(v?.reason, "blocked");
    assert.equal(v?.job, "https://github.com/o/harbor-edge/actions/runs/42425743556");
    assert.equal(builderVerdict([bot("**Claude finished @c's task in 9m**\n\nStop condition: `budget_exhausted`", "2026-11-07T23:00Z")])?.reason, "budget_exhausted");
    assert.equal(builderVerdict([bot("**Claude finished @c's task in 2m**\n\nStop condition: `complete`", "2026-11-07T23:00Z")])?.state, "ok");
  });
  test("a retry that is still working clears the old verdict", () => {
    assert.equal(builderVerdict([bot(BLOCKED_NOTE, "2026-11-07T23:33:13Z"), bot("**Claude Code is working…** <img src=x>", "2026-11-08T04:00:00Z")]), null);
  });
  test("merges on main are read from merge commits; other commits are skipped", () => {
    const m = mainMerges("o/harbor-edge", [
      merge(104, "claude/issue-102-20261107-2333", "H-68NQ2B · Nemotron 3.5 Lightning routing candidate", "2026-11-08T03:45:34Z"),
      plain("Add import-x-api-collection.sh: run the X API Postman collection (#73)", "2026-11-07T17:59:18Z"),
      merge(101, "h1/board-truth", "Board truth: merged builds leave Building", "2026-11-07T19:27:00Z"),
    ]);
    assert.deepEqual(m.map((x) => x.pr), [104, 101], "a '(#73)' in a commit title is an issue, not a merge");
    assert.equal(m[0].url, "https://github.com/o/harbor-edge/pull/104");
    assert.equal(mergeFor(m, 102, "H-XXXXXX")?.pr, 104, "by builder branch");
    assert.equal(mergeFor(m, 10, "H-68NQ2B")?.pr, 104, "by tracker ID in the title");
    assert.equal(mergeFor(m, 1, "H-NOPE00"), undefined);
    assert.equal(mergeFor(m, 10, ""), undefined);
  });
});

function brain(routes: Record<string, unknown>, envOver: Record<string, string> = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {},
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const v = routes[url.pathname] as { __status?: number } | undefined;
    if (v && typeof v === "object" && "__status" in v) return new Response('{"message":"Resource not accessible by personal access token"}', { status: v.__status });
    return url.pathname in routes ? Response.json(v) : Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge", ...envOver } as never);
  const add = (id: string, issue: number, build: unknown = null, at = Date.now()) =>
    db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, build, created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, `T ${id}`, "promoted", "P1", JSON.stringify({ lane: "engine" }), issue, "o/harbor-edge", build ? JSON.stringify(build) : null, at);
  return { b, db, add };
}

const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

describe("the 8 Nov screenshots, replayed", () => {
  test("no PR access: merged builds still reach Shipped, the blocked one says so, and the gap is named", async () => {
    const { b, add } = brain({
      "/repos/o/harbor-edge/pulls": { __status: 403 },
      "/repos/o/harbor-edge/pulls/7": { __status: 403 },
      "/repos/o/harbor-edge/commits": [
        merge(106, "claude/638W-deck-dedup", "638W · Fix on-deck duplication on Builds board", now()),
        merge(104, "claude/issue-102-20261107-2333", "H-68NQ2B · Nemotron 3.5 Lightning routing candidate", ago(1)),
        merge(33, "claude/issue-30-20261102-2241", "Hume Audio Decisions", ago(24 * 5)),
      ],
      "/repos/o/harbor-edge/issues/102": { state: "closed", state_reason: "completed" },
      "/repos/o/harbor-edge/issues/103": { state: "open", html_url: "https://github.com/o/harbor-edge/issues/103" },
      "/repos/o/harbor-edge/issues/103/comments": [bot(BLOCKED_NOTE, "2026-11-07T23:33:13Z")],
    });
    add("nemotron", 102);
    add("blank-page", 103);
    // Settled as "closed as completed" by the 7 Nov sync, which couldn't see the PR: it must come back as Shipped.
    add("hume", 30, { state: "closed", reason: "completed", at: ago(20) }, Date.now() - 5 * 86_400_000);
    await b.syncBuilds([], true);
    const d = (await b.bridge()) as Record<string, any>;
    const ids = (xs: any[]) => xs.map((x) => x.id);
    assert.deepEqual(ids(d.builds.shipped), [trackerId("nemotron"), trackerId("hume")]);
    assert.equal(d.builds.shippedWeek, d.builds.shipped.length, "the header agrees with the column");
    assert.equal(d.builds.shipped[0].pull.pr, 104);
    assert.deepEqual(ids(d.builds.building), [trackerId("blank-page")]);
    assert.equal(d.builds.building[0].blocked.reason, "blocked");
    assert.equal(d.builds.blocked, 1);
    assert.equal(d.builds.failed, 0);
    assert.deepEqual(d.pulls.map((p: any) => p.pr), [106, 104, 33], "Recent PRs come from GitHub, not only Harbor's webhook records");
    assert.equal(d.review.mergedToday, 2);
    assert.equal(d.review.open, null, "open PRs can't be seen without PR access, so no number is shown");
    assert.match(d.github.line, /can't read pull requests in harbor-edge \(403\)/);
  });

  test("a blocked build frees its lane; it is announced once; a retry puts it back to building", async () => {
    const routes: Record<string, unknown> = {
      "/repos/o/harbor-edge/issues": [{ number: 103 }],
      "/repos/o/harbor-edge/issues/103": { state: "open", html_url: "u" },
      "/repos/o/harbor-edge/issues/103/comments": [bot(BLOCKED_NOTE, "2026-11-07T23:33:13Z")],
    };
    const { b, add } = brain(routes);
    add("blank-page", 103);
    const lanes = () => (b as unknown as { openInLane: (l: string) => Promise<number> }).openInLane("engine");
    assert.equal(await lanes(), 1);
    assert.equal((await b.syncBuilds([], true)).fixed, 1);
    assert.equal(await lanes(), 0, "a stopped build doesn't hold a lane slot");
    assert.equal((await b.syncBuilds([], true)).fixed, 0, "announced once");
    routes["/repos/o/harbor-edge/issues/103/comments"] = [bot(BLOCKED_NOTE, "2026-11-07T23:33:13Z"), bot("**Claude Code is working…**", "2026-11-08T04:00:00Z")];
    await b.syncBuilds([], true);
    const d = (await b.bridge()) as Record<string, any>;
    assert.equal(d.builds.building[0].blocked, null, "retrying: building again");
  });

  test("with PR access, nothing changes: PRs come from the PR list and no warning shows", async () => {
    const { b, add } = brain({
      "/repos/o/harbor-edge/pulls": [{ number: 104, title: "x", html_url: "https://github.com/o/harbor-edge/pull/104", body: "Closes #102", state: "closed", merged_at: now(), head: { ref: "claude/issue-102-x", sha: "s" } }],
    });
    add("nemotron", 102);
    await b.syncBuilds([], true);
    const d = (await b.bridge()) as Record<string, any>;
    assert.deepEqual(d.builds.shipped.map((x: any) => x.id), [trackerId("nemotron")]);
    assert.equal(d.github.line, null);
    assert.equal(d.review.open, 0);
  });
});

describe("Bridge Decide list (8 Nov: shipped work still waiting on a decision)", () => {
  test("a spec for work that already merged is flagged with its PR; new work is not; each row knows how long it waited", async () => {
    const { b, db } = brain({});
    const put = (id: string, status: string, extra: Record<string, unknown> = {}) =>
      db.prepare("INSERT INTO items (id, title, url, status, priority, card, sibling_of, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
        id, String(extra.title ?? id), (extra.url as string) ?? null, status, "P1", JSON.stringify({ proposal_title: extra.proposal ?? "" }), (extra.sibling_of as string) ?? null, Number(extra.at ?? Date.now()));
    const postman = "https://x.com/i/status/1";
    put(`url:${postman}|harbor-edge`, "promoted", { url: postman, sibling_of: `url:${postman}`, proposal: "Create a script to import and execute the Postman X API collection" });
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)").run("o/harbor-edge", 100, `url:${postman}|harbor-edge`, "https://github.com/o/harbor-edge/pull/100", "merged", "", "", Date.now());
    put(`url:${postman}`, "spec", { url: postman, proposal: "Create a script to import and execute the Postman X API collection", at: Date.now() - 30 * 3_600_000 });
    put("sprint:2026-W45:S6:1", "posted", { title: "Implement Run Ledger for NEXUS Prime" });
    put("url:https://example.com/other", "posted", { url: "https://example.com/other", title: "Create a script to import and execute the Postman X API collection" });
    const d = (await b.bridge()) as Record<string, any>;
    const by = (id: string) => d.decide.find((x: any) => x.id === trackerId(id));
    assert.deepEqual(by(`url:${postman}`).shipped, { pr: 100, repo: "harbor-edge", url: "https://github.com/o/harbor-edge/pull/100" });
    assert.ok(Date.now() - by(`url:${postman}`).since >= 30 * 3_600_000);
    assert.equal(by("sprint:2026-W45:S6:1").shipped, null, "the S6 stories are new work");
    assert.equal(by("url:https://example.com/other").shipped?.pr, 100, "same title from another link is the same work");
  });

  test("Shipped holds the whole week, so the tab count equals the header", async () => {
    const { b, db } = brain({});
    for (let i = 0; i < 25; i++) {
      db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES (?,?,?,?,?,?,?,?)").run(`c${i}`, `C${i}`, "promoted", "P1", "{}", i + 1, "o/harbor-edge", Date.now() - i);
      db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)").run("o/harbor-edge", 200 + i, `c${i}`, "u", "merged", "", "", Date.now() - i);
    }
    const d = (await b.bridge()) as Record<string, any>;
    assert.equal(d.builds.shippedWeek, 25);
    assert.equal(d.builds.shipped.length, 25);
  });
});

describe("a person's PR ships a waiting card by its tracker ID (8 Nov: keep the Postman card)", () => {
  test("H-44PKCG waits as a spec; a merged PR titled 'H-44PKCG · …' moves it to Shipped with its link", async () => {
    const postman = "https://postman.com/xapidevelopers/x-api-public-workspace/collection/34902927-2efc5689-99c6-4ab6-8091-996f35c2fd80";
    const id = `url:${postman}`;
    assert.equal(trackerId(id), "H-44PKCG");
    const { b, db } = brain({
      "/repos/o/harbor-edge/commits": [merge(111, "claude/H-44PKCG-x-api-live-run", "H-44PKCG · X API collection: manual live run workflow", now())],
    });
    db.prepare("INSERT INTO items (id, title, url, status, priority, card, created_at) VALUES (?,?,?,?,?,?,?)").run(id, "Create a script to import and execute the Postman X API collection", postman, "spec", "P0", "{}", Date.now() - 86_400_000);
    db.prepare("INSERT INTO items (id, title, url, status, priority, card, created_at) VALUES (?,?,?,?,?,?,?)").run("sprint:2026-W45:S6:1", "Implement Run Ledger for NEXUS Prime", null, "posted", "P0", "{}", Date.now());
    await b.syncBuilds([], true);
    const d = (await b.bridge()) as Record<string, any>;
    assert.ok(!d.decide.some((x: any) => x.id === "H-44PKCG"), "no longer waiting on a decision");
    assert.ok(d.decide.some((x: any) => x.id === trackerId("sprint:2026-W45:S6:1")), "other cards untouched");
    const s = d.builds.shipped.find((x: any) => x.id === "H-44PKCG");
    assert.equal(s?.pull?.pr, 111);
    assert.equal(db.prepare("SELECT url FROM items WHERE id = ?").get(id)?.url, postman, "the link stays on the card");
  });
});

describe("a card rebuilt in another repo ships from there (9 Nov: H-512WNB, Nexus #73 → harbor-edge #125)", () => {
  test("the PR titled with its tracker ID merged in harbor-edge moves the Nexus card to Shipped", async () => {
    const id = "url:https://developers.cloudflare.com/workers/observability/logs/workers-logs/";
    const t = trackerId(id);
    const { b, db } = brain({
      "/repos/o/nexus/issues/73": { state: "open", html_url: "https://github.com/o/nexus/issues/73" },
      "/repos/o/harbor-edge/commits": [merge(126, "claude/issue-125-20261109-0400", `${t} · /_edge/version route`, now())],
    }, { INTAKE_GH_REPO: "o/nexus", BUILD_REPOS: "o/harbor-edge" });
    db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, created_at) VALUES (?,?,?,?,?,?,?,?)").run(id, "Add /_edge/version route in harbor-edge", "promoted", "P0", "{}", 73, "o/nexus", Date.now());
    await b.syncBuilds([], true);
    const d = (await b.bridge()) as Record<string, any>;
    const s = d.builds.shipped.find((x: any) => x.id === t);
    assert.equal(s?.pull?.pr, 126);
    assert.match(String(s?.pull?.url), /harbor-edge\/pull\/126$/);
  });
});
