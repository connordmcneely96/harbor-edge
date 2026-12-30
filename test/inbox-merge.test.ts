// Runway 104, part 2: merges and timed jobs go through the inbox (src/inbox.ts), so a crash loses nothing and repeats nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { claim, drain, enqueue, enqueueMerge, ensureInbox, LEASE_MS, MAX_ATTEMPTS, mergeKey, openCount, step, timerKey, RETRY_MS, type InboxSql } from "../src/inbox.ts";
import { IntakeBrain } from "../src/intake.ts";

const mk = (): InboxSql => {
  const db = new DatabaseSync(":memory:");
  return { exec: (q, ...b) => { const rows = db.prepare(q).all(...(b as any[])) as Record<string, unknown>[]; return { toArray: () => rows }; } };
};
const fresh = () => { const sql = mk(); ensureInbox(sql); return sql; };
const SHA = "a".repeat(40);

test("a webhook and the re-read of GitHub for one merge are one row; the same number in another repo is another", () => {
  const sql = fresh();
  assert.equal(enqueueMerge(sql, "O/Harbor-Edge", 7, SHA, {}), true, "webhook");
  assert.equal(enqueueMerge(sql, "o/harbor-edge", 7, "", {}, Date.now(), false), false, "re-read without the commit");
  assert.equal(enqueueMerge(sql, "o/harbor-edge", 7, SHA, {}, Date.now(), false), false, "re-read with it");
  assert.equal(enqueueMerge(sql, "o/other", 7, SHA, {}), true);
  assert.equal(enqueueMerge(sql, "o/harbor-edge", 70, SHA, {}), true, "#70 is not #7");
  assert.equal(openCount(sql, "merge").open, 3);
  assert.equal(mergeKey("o/r", 7, SHA), `merge:o/r#7@${SHA}`);
});

test("empty and odd input adds nothing or stays apart", () => {
  const sql = fresh();
  for (const [repo, pr] of [["", 5], ["o/r", 0], ["o/r", -1], ["o/r", NaN], ["o/r", 1.5]] as const) assert.equal(enqueueMerge(sql, repo, pr, SHA, {}), false, `${repo} ${pr}`);
  assert.equal(enqueueMerge(sql, "o/r", 1, "not a sha'; DROP TABLE inbox;--", {}), true);
  assert.equal(enqueueMerge(sql, "o/r%_", 2, SHA, {}), true);
  assert.equal(enqueueMerge(sql, "o/rx", 2, SHA, {}), true, "% and _ are not wildcards");
  assert.equal(enqueueMerge(sql, "o/r", 1, "", {}), false);
  assert.equal(openCount(sql, "merge").open, 3);
  assert.equal(timerKey("standup", "2026-12-30"), "timer:standup:2026-12-30");
  assert.equal(timerKey("Stand up", "x y"), "timer:stand_up:x_y");
});

const STEPS = ["trace", "note", "sprints", "alert", "garden", "next"];
const work = (done: string[]) => (sql: InboxSql) => async (row: { kind: string; key: string }) => { for (const s of STEPS) await step(sql, row, s, async () => void done.push(s)); };

test("the worker dies after any step: the next one finishes the rest, and nothing happens twice", async () => {
  for (let killAfter = 0; killAfter <= STEPS.length; killAfter++) {
    const sql = fresh(), done: string[] = [];
    assert.equal(enqueueMerge(sql, "o/r", 9, SHA, { pr: 9 }, 0), true);
    const row = claim(sql, "merge", "w1", 0)!;
    for (const s of STEPS.slice(0, killAfter)) await step(sql, row, s, async () => void done.push(s)); // w1 dies here, lease unreleased
    assert.equal(await drain(sql, "merge", "w2", work(done)(sql), () => LEASE_MS - 1), 0, "not before the lease runs out");
    assert.equal(await drain(sql, "merge", "w2", work(done)(sql), () => LEASE_MS + 1), 1, `kill after ${killAfter}`);
    assert.equal(await drain(sql, "merge", "w3", work(done)(sql), () => LEASE_MS * 9), 0);
    assert.deepEqual(done, STEPS, `kill after ${killAfter}: every step once, in order`);
    assert.equal(enqueueMerge(sql, "o/r", 9, SHA, {}, LEASE_MS * 9, false), false, "a late re-read adds nothing");
  }
});

test("a step that threw is done again, a finished one is not", async () => {
  const sql = fresh(), done: string[] = [];
  enqueueMerge(sql, "o/r", 3, SHA, {}, 0);
  let t = 0, boom = true;
  const run = async (row: { kind: string; key: string }) => {
    await step(sql, row, "note", async () => void done.push("note"));
    await step(sql, row, "next", async () => { if (boom) throw new Error("502"); done.push("next"); });
  };
  await drain(sql, "merge", "w", run, () => t);
  boom = false; t = RETRY_MS;
  await drain(sql, "merge", "w", run, () => t);
  assert.deepEqual(done, ["note", "next"]);
});

test("two workers at the same moment: one gets the row", () => {
  const sql = fresh();
  enqueueMerge(sql, "o/r", 4, SHA, {}, 0);
  const got = [claim(sql, "merge", "a", 5), claim(sql, "merge", "b", 5)].filter(Boolean);
  assert.equal(got.length, 1);
});

test("a merge that keeps failing alerts once, a re-read does not start it over, a redelivered webhook does", async () => {
  const sql = fresh();
  enqueueMerge(sql, "o/r", 5, SHA, { pr: 5 }, 0);
  let t = 0, alerts = 0, runs = 0;
  const go = () => drain(sql, "merge", "w", async () => { runs++; throw new Error("boom"); }, () => t, async () => { alerts++; });
  for (let i = 0; i < 30; i++) { await go(); t = openCount(sql, "merge", t).nextAt ?? t + RETRY_MS; }
  assert.equal(runs, MAX_ATTEMPTS);
  assert.equal(alerts, 1);
  for (let i = 0; i < 5; i++) { assert.equal(enqueueMerge(sql, "o/r", 5, "", {}, t, false), false); await go(); t += 3_600_000; }
  assert.equal(alerts, 1, "the hourly re-read stays quiet");
  assert.equal(enqueueMerge(sql, "o/r", 5, SHA, {}, t), true, "a person's redelivery starts it again");
});

test("a timer runs once for its day, again the next day, and a given-up one is not restarted by the next cron", async () => {
  const sql = fresh(), ran: string[] = [];
  const day = async (d: string) => { if (enqueue(sql, "timer", timerKey("standup", d), { d }, Date.now(), false)) await drain(sql, "timer", "w", async (r) => void ran.push(JSON.parse(r.payload).d)); };
  await day("2026-12-30"); await day("2026-12-30"); await day("2026-12-30");
  assert.deepEqual(ran, ["2026-12-30"]);
  await day("2026-12-31");
  assert.deepEqual(ran, ["2026-12-30", "2026-12-31"]);
  await day("2026-12-31T23"); // an hour key is its own key
  assert.equal(ran.length, 3);
});

// ── in the Worker's own class: the webhook, the re-read, a restart ──
function brain(db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), routes: Record<string, unknown> = {}) {
  const posts: string[] = [];
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*(SELECT|PRAGMA)/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))),
      get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); },
      setAlarm: async () => {}, getAlarm: async () => null,
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return url.pathname in routes ? Response.json(routes[url.pathname]) : Response.json([]);
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld", APEX_DOMAIN: "s.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge" } as never) as any;
  b.harbor = async (method: string, path: string, body?: any) => { if (method === "POST" && /\/messages$/.test(path)) posts.push(String(body.body)); return {}; };
  b.alert = async (a: any) => { posts.push("ALERT " + a.title); return []; };
  b.dispatchQueued = async () => { posts.push("NEXT"); };
  b.gardenUpdate = async () => { posts.push("GARDEN"); };
  b.digestSpace = async () => "team";
  return { b, db, kv, posts };
}
const seed = (db: DatabaseSync) => db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, space_id, root_id, created_at) VALUES ('c1','Card','promoted','P1','{}',10,'o/harbor-edge','sp','root',?)").run(Date.now());
const hook = (b: any, id: string, over: Record<string, unknown> = {}) => b.onGitHub("pull_request", id, { action: "closed", repository: { full_name: "o/harbor-edge" }, pull_request: { number: 20, title: "Add x", html_url: "https://github.com/o/harbor-edge/pull/20", body: "Closes #10", merged: true, merge_commit_sha: SHA, merged_by: { login: "connordmcneely96" }, head: { sha: "h1", ref: "claude/issue-10-x" }, ...over } });

test("webhook: the row is written first, the card moves, the answer is quick, and the alarm does the work once", async () => {
  const t = brain(); seed(t.db);
  assert.equal(await hook(t.b, "d1"), "ok");
  assert.equal(t.posts.length, 0, "nothing posted while GitHub waits");
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind = 'merge'").get()!.n, 1);
  assert.equal(t.db.prepare("SELECT state FROM pulls WHERE pr = 20").get()!.state, "merged", "the card moved");
  assert.equal(await hook(t.b, "d2"), "ok", "redelivered under a new id");
  await t.b.drainInbox();
  await t.b.drainInbox();
  assert.deepEqual(t.posts.map((p) => p.replace(/ · ID.*/, "")), ["✅ [PR #20](https://github.com/o/harbor-edge/pull/20) merged.", "ALERT PR #20 merged in harbor-edge", "GARDEN", "NEXT"]);
});

test("webhook, then the re-read of GitHub: the work runs once; a row with no card does nothing", async () => {
  const t = brain(new DatabaseSync(":memory:"), new Map(), { "/repos/o/harbor-edge/pulls/20": { state: "closed", merged_at: "2026-12-30T10:00:00Z", merge_commit_sha: SHA, title: "Add x", html_url: "https://github.com/o/harbor-edge/pull/20" } });
  seed(t.db);
  await hook(t.b, "d1");
  t.db.prepare("UPDATE pulls SET state = 'open' WHERE pr = 20").run(); // the re-read finds a pull Harbor thinks is open
  await t.b.syncBuilds([], true);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind = 'merge'").get()!.n, 1, "same row");
  await t.b.drainInbox();
  assert.equal(t.posts.filter((p) => /merged\./.test(p)).length, 1);
  assert.equal(await hook(t.b, "d9", { number: 21, body: "no card", head: { sha: "x", ref: "feature" } }), "no matching card");
});

test("a restart in the middle: the next worker posts the note once, and the card is not moved twice", async () => {
  for (const dieAt of ["note", "alert", "garden", "next"]) {
    const t = brain(); seed(t.db);
    await hook(t.b, "d1");
    let died = false;
    const name = { note: "harbor", alert: "alert", garden: "gardenUpdate", next: "dispatchQueued" }[dieAt]!, was = t.b[name].bind(t.b);
    // The worker stops at this step (before its effect): the earlier steps are done and marked.
    t.b[name] = async (...a: unknown[]) => { if (!died && (name !== "harbor" || String(a[1]).includes("/messages"))) { died = true; throw Object.assign(new Error("killed"), { kill: true }); } return was(...a); };
    await t.b.drainInbox(); // first worker: fails at `dieAt`
    t.db.prepare("UPDATE inbox SET lease_until = 0, state = 'pending' WHERE kind = 'merge'").run(); // the wait is over
    await t.b.drainInbox();
    await t.b.drainInbox();
    const said = t.posts.filter((p) => /merged\./.test(p)).length + t.posts.filter((p) => p === "GARDEN").length + t.posts.filter((p) => p === "NEXT").length + t.posts.filter((p) => /^ALERT PR/.test(p)).length;
    assert.equal(said, 4, `died at ${dieAt}: each of note, alert, garden, next once (${t.posts.join(" | ")})`);
    assert.equal(t.db.prepare("SELECT state FROM inbox WHERE kind = 'merge'").get()!.state, "done");
  }
});

test("a timed standup row runs once for its day, and a new day runs again", async () => {
  const t = brain(); let ran = 0;
  t.b.morningStandup = async () => { ran++; };
  await t.b.timerRow("standup", "2026-12-30"); await t.b.timerRow("standup", "2026-12-30");
  assert.equal(ran, 1);
  await t.b.timerRow("standup", "2026-12-31");
  assert.equal(ran, 2);
});

test("a failing timed row alerts once, naming the job", async () => {
  const t = brain();
  t.b.morningStandup = async () => { throw new Error("502"); };
  const real = Date.now; let now = real();
  Date.now = () => now;
  try {
    await t.b.timerRow("standup", "2026-12-30");
    for (let i = 0; i < 12; i++) { now += 10 * 60_000; await t.b.drainInbox(); }
    await t.b.timerRow("standup", "2026-12-30"); // the next cron the same day
    now += 3_600_000; await t.b.drainInbox();
  } finally { Date.now = real; }
  assert.deepEqual(t.posts.filter((p) => /ALERT/.test(p)), ["ALERT Timed job not done: standup for 2026-12-30"]);
});

test("the week's numbers: a refused post is tried again, one whose answer was lost is never posted twice", async () => {
  const { IntakeBrain } = await import("../src/intake.ts");
  for (const [err, left] of [["Harbor POST /x → 422 no", undefined], ["Harbor POST /x → 503 ", "2027-W01"], ["network lost", "2027-W01"]] as const) {
    const kv = new Map<string, unknown>(), self = { ctx: { storage: { put: async (k: string, v: unknown) => void kv.set(k, v) } } };
    await assert.rejects((IntakeBrain.prototype as any).maybeSaid.call(self, "quality:week", "2027-W01", new Error(err)), /./);
    assert.equal(kv.get("quality:week"), left, err);
  }
});
