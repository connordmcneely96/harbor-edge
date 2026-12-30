// Scoreboard (runway 57, part 2, #286): merged, reworked and dropped per engine, from attempts, misses and pulls.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntakeBrain } from "../src/intake.ts";
import { repoCommand, decides } from "../src/agent.ts";
import { closedIssues, engineOfIssues, ensureAttempts, recordAttempt } from "../src/attempts.ts";
import { ensureMisses, recordMiss } from "../src/misses.ts";
import { trackerId } from "../src/sprints.ts";
import { EMPTY_LINE, NOT_RECORDED, WINDOW_MS, engineOf, engineScores, finishedTasks, scoreboardText } from "../src/scoreboard.ts";
import type { AttemptSql } from "../src/attempts.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-30T12:00:00Z");

function setup(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT, status TEXT, issue INTEGER, issue_repo TEXT, origin_space TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS pulls (repo TEXT, pr INTEGER, item_id TEXT, url TEXT, state TEXT, checks TEXT, head TEXT, updated_at INTEGER, PRIMARY KEY (repo, pr))");
  const sql = wrap(db);
  ensureAttempts(sql);
  ensureMisses(sql);
  return { db, sql };
}
let seq = 0;
/** A card and its build issue. */
function card(db: DatabaseSync, id: string, issue: number, title = "T", priv = false) {
  db.prepare("INSERT INTO items (id, title, issue, issue_repo, origin_space) VALUES (?,?,?,?,?)").run(id, title, issue, "o/r", priv ? "mine" : null);
}
function pull(db: DatabaseSync, pr: number, item: string | null, state: string, at: number) {
  db.prepare("INSERT OR REPLACE INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES ('o/r',?,?,?,?, '', 'sha', ?)").run(pr, item, "u", state, at);
}
function attempt(sql: AttemptSql, issue: number, pr: number | null, agent: string, outcome: string, at: number) {
  const key = pr === null ? `comment:o/r#${++seq}` : `pr:o/r#${pr}`;
  recordAttempt(sql, { key, repo: "o/r", issue, agent, at, outcome: outcome as never, why: "w" }, Math.max(NOW, at));
}
function miss(sql: AttemptSql, kind: string, o: Record<string, unknown>) {
  recordMiss(sql, { key: "m" + ++seq, repo: "o/r", kind, agent: "claude", at: NOW - DAY, ...o } as never, NOW);
}

describe("scoreboard rows", () => {
  test("proof: ten planted tasks over three engines give the right ten", () => {
    const { db, sql } = setup();
    // grok: 3 merged as returned, 1 merged after a fix, 2 dropped = 6
    for (const [i, n] of [1, 2, 3].entries()) { card(db, "g" + n, 10 + n); pull(db, 100 + n, "g" + n, "merged", NOW - DAY); attempt(sql, 10 + n, 100 + n, "grok", "worked", NOW - DAY - i); }
    card(db, "g4", 14); pull(db, 104, "g4", "merged", NOW - DAY); attempt(sql, 14, 104, "grok", "worked", NOW - DAY);
    miss(sql, "reworked", { item_id: "g4", ref: "card " + trackerId("g4"), agent: "spec" });
    for (const n of [5, 6]) { card(db, "g" + n, 10 + n); pull(db, 100 + n, "g" + n, "closed", NOW - DAY); attempt(sql, 10 + n, 100 + n, "grok", "failed", NOW - DAY); }
    // claude: 1 merged, 1 dropped (a build that failed and never merged) = 2
    card(db, "c1", 21); pull(db, 121, "c1", "merged", NOW - DAY); attempt(sql, 21, 121, "claude", "worked", NOW - DAY);
    card(db, "c2", 22); attempt(sql, 22, null, "claude", "failed", NOW - DAY);
    // gemini: 1 merged after a fix, 1 dropped = 2
    card(db, "m1", 31); pull(db, 131, "m1", "merged", NOW - DAY); attempt(sql, 31, 131, "gemini", "worked", NOW - DAY);
    miss(sql, "reworked", { item_id: "m1", ref: "card " + trackerId("m1"), agent: "spec" });
    card(db, "m2", 32); pull(db, 132, "m2", "closed", NOW - DAY); attempt(sql, 32, 132, "gemini", "failed", NOW - DAY);

    const tasks = finishedTasks(sql, NOW);
    assert.equal(tasks.length, 10);
    const by = Object.fromEntries(engineScores(sql, NOW).map((e) => [e.engine, e]));
    assert.deepEqual(by.grok, { engine: "grok", merged: 3, reworked: 1, dropped: 2, total: 6 });
    assert.deepEqual(by.claude, { engine: "claude", merged: 1, reworked: 0, dropped: 1, total: 2 });
    assert.deepEqual(by.gemini, { engine: "gemini", merged: 0, reworked: 1, dropped: 1, total: 2 });
    const text = scoreboardText(sql, NOW);
    assert.ok(text.split("\n")[1]!.startsWith("grok · 6 tasks"), text); // most work first
    assert.match(text, /merged 3\/6 · reworked 1\/6/);
    assert.match(text, /dropped 2\/6/);
  });

  test("proof: the same task seen in two tables counts once", () => {
    const { db, sql } = setup();
    card(db, "x1", 40);
    pull(db, 140, "x1", "closed", NOW - DAY);
    attempt(sql, 40, 140, "grok", "failed", NOW - DAY);
    miss(sql, "dropped", { key: "dropped:o/r#140", ref: "PR 140", agent: "grok", item_id: "x1" });
    assert.equal(finishedTasks(sql, NOW).length, 1);
    assert.deepEqual(engineScores(sql, NOW), [{ engine: "grok", merged: 0, reworked: 0, dropped: 1, total: 1 }]);
  });

  test("a task that failed and then merged is one result: merged, or reworked when it was fixed", () => {
    const { db, sql } = setup();
    card(db, "f1", 50); attempt(sql, 50, null, "grok", "failed", NOW - 3 * DAY);
    pull(db, 150, "f1", "merged", NOW - DAY); attempt(sql, 50, 150, "grok", "worked", NOW - DAY);
    card(db, "f2", 51); attempt(sql, 51, null, "grok", "failed", NOW - 3 * DAY);
    pull(db, 151, "f2", "merged", NOW - DAY); attempt(sql, 51, 151, "grok", "worked", NOW - DAY);
    miss(sql, "reworked", { item_id: "f2", ref: "card " + trackerId("f2"), agent: "spec" });
    const t = finishedTasks(sql, NOW).sort((a, b) => a.taskId.localeCompare(b.taskId));
    assert.equal(t.length, 2);
    assert.deepEqual(engineScores(sql, NOW), [{ engine: "grok", merged: 1, reworked: 1, dropped: 0, total: 2 }]);
  });

  test("proof: four tasks say \"too few to judge\"; five show shares with the count beside each", () => {
    const { db, sql } = setup();
    for (let n = 1; n <= 4; n++) { card(db, "a" + n, 60 + n); pull(db, 160 + n, "a" + n, "merged", NOW - DAY); attempt(sql, 60 + n, 160 + n, "claude", "worked", NOW - DAY); }
    let text = scoreboardText(sql, NOW);
    assert.match(text, /claude · 4 tasks · too few to judge/);
    assert.doesNotMatch(text, /%|\d\/4/);
    card(db, "a5", 65); pull(db, 165, "a5", "merged", NOW - DAY); attempt(sql, 65, 165, "claude", "worked", NOW - DAY);
    text = scoreboardText(sql, NOW);
    assert.match(text, /claude · 5 tasks/);
    assert.match(text, /merged 5\/5 · reworked 0\/5/);
    assert.doesNotMatch(text, /too few/);
  });

  test("proof: an empty log says so in one line", () => {
    const { sql } = setup();
    assert.equal(scoreboardText(sql, NOW), EMPTY_LINE);
    assert.equal(EMPTY_LINE.split("\n").length, 1);
  });

  test("proof: day 28 is in and day 29 is out", () => {
    const { db, sql } = setup();
    card(db, "d1", 71); attempt(sql, 71, 171, "grok", "worked", NOW - WINDOW_MS);
    card(db, "d2", 72); attempt(sql, 72, 172, "grok", "worked", NOW - WINDOW_MS - DAY);
    card(db, "d3", 73); attempt(sql, 73, 173, "grok", "worked", NOW - WINDOW_MS - 1);
    const ids = finishedTasks(sql, NOW);
    assert.equal(ids.length, 1);
    assert.equal(engineScores(sql, NOW)[0]!.total, 1);
  });

  test("a task whose engine is not on record is \"not recorded\", never guessed", () => {
    const { db, sql } = setup();
    card(db, "n1", 81); pull(db, 181, "n1", "merged", NOW - DAY); // pulls keep no engine
    card(db, "n2", 82); attempt(sql, 82, 182, "unknown", "worked", NOW - DAY);
    const s = engineScores(sql, NOW);
    assert.deepEqual(s, [{ engine: NOT_RECORDED, merged: 2, reworked: 0, dropped: 0, total: 2 }]);
  });

  test("titles and words from private cards never appear", () => {
    const { db, sql } = setup();
    card(db, "p1", 91, "Secret acquisition plan", true);
    pull(db, 191, "p1", "closed", NOW - DAY); attempt(sql, 91, 191, "grok", "failed", NOW - DAY);
    miss(sql, "dropped", { key: "dropped:o/r#191", ref: "PR 191", agent: "grok", item_id: "p1", space: "mine", reason: "private words here" });
    const text = scoreboardText(sql, NOW);
    assert.doesNotMatch(text, /Secret|acquisition|private words|details kept/);
    assert.match(text, /grok · 1 task · too few to judge/);
  });

  test("a task still open, or only blocked, has no final outcome and is not counted", () => {
    const { db, sql } = setup();
    card(db, "o1", 95); pull(db, 195, "o1", "open", NOW - DAY);
    card(db, "o2", 96); attempt(sql, 96, null, "grok", "blocked", NOW - DAY);
    assert.equal(scoreboardText(sql, NOW), EMPTY_LINE);
  });
});

describe("break tests", () => {
  test("empty input: missing tables and odd values do not throw", () => {
    const bare = wrap(new DatabaseSync(":memory:"));
    assert.equal(scoreboardText(bare, NOW), EMPTY_LINE);
    const { db, sql } = setup();
    db.prepare("INSERT INTO attempts (key, repo, issue, agent, at, outcome, why) VALUES ('pr:o/r#1','o/r',1,'grok',0,'worked','')").run();
    db.prepare("INSERT INTO misses (key, at, repo, ref, kind, agent, line, norm, lane) VALUES ('weird',?,'o/r','???','dropped','','','','engine')").run(NOW);
    assert.doesNotThrow(() => scoreboardText(sql, NOW));
  });

  test("two events at once: the same event twice, and a merge and a close, count the task once", () => {
    const { db, sql } = setup();
    card(db, "t1", 101);
    attempt(sql, 101, 201, "grok", "worked", NOW - DAY);
    attempt(sql, 101, 201, "grok", "worked", NOW - DAY);
    pull(db, 201, "t1", "merged", NOW - DAY);
    miss(sql, "dropped", { key: "dropped:o/r#201", ref: "PR 201", agent: "grok" });
    const t = finishedTasks(sql, NOW);
    assert.equal(t.length, 1);
    assert.equal(t[0]!.result, "merged"); // a merge is the final outcome
  });

  test("a restart in the middle: the same answer from the file after reopening", () => {
    const dir = mkdtempSync(join(tmpdir(), "scoreboard-"));
    const file = join(dir, "db.sqlite");
    const a = setup(file);
    card(a.db, "r1", 111); pull(a.db, 211, "r1", "merged", NOW - DAY); attempt(a.sql, 111, 211, "gemini", "worked", NOW - DAY);
    const before = scoreboardText(a.sql, NOW);
    a.db.close();
    const b = setup(file);
    assert.equal(scoreboardText(b.sql, NOW), before);
    assert.match(before, /gemini · 1 task/);
  });

  test("a clock at the edge of a limit: exactly 28 days is in, one millisecond more is out, the future is out", () => {
    const { sql } = setup();
    attempt(sql, 121, 221, "grok", "worked", NOW - WINDOW_MS);
    attempt(sql, 122, 222, "grok", "worked", NOW - WINDOW_MS - 1);
    attempt(sql, 123, 223, "grok", "worked", NOW + 3_600_000);
    assert.equal(finishedTasks(sql, NOW).length, 1);
    assert.equal(finishedTasks(sql, NOW + 1).length, 0); // a moment later, day 28 has passed
  });

  test("a name with odd characters is tidied to a short token and never adds markup", () => {
    assert.equal(engineOf("Grók <b>@x</b>\n|"), "grkbxb");
    assert.equal(engineOf(""), null);
    assert.equal(engineOf("spec"), null);
    const { sql } = setup();
    attempt(sql, 131, 231, "grok<script>|\n", "worked", NOW - DAY);
    const text = scoreboardText(sql, NOW);
    assert.doesNotMatch(text, /[<>|]/);
    assert.match(text, /grokscript · 1 task/);
  });
});

describe("the command", () => {
  test("\"@LLD Agent scoreboard\" is the command; it decides nothing", () => {
    assert.deepEqual(repoCommand("@LLD Agent scoreboard", "LLD Agent"), { kind: "scoreboard" });
    assert.deepEqual(repoCommand("@LLD Agent Scoreboard?", "LLD Agent"), { kind: "scoreboard" });
    assert.equal(repoCommand("@LLD Agent scoreboard please show", "LLD Agent")?.kind === "scoreboard", false);
    assert.equal(decides("chat", "@LLD Agent scoreboard", "LLD Agent"), false);
  });

  test("the intake method answers from storage and calls nothing", async () => {
    const db = new DatabaseSync(":memory:");
    const kv = new Map<string, unknown>();
    const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: wrap(db), list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null } };
    let calls = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => { calls++; return Response.json([]); }) as typeof fetch;
    try {
      const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r" } as never) as unknown as { scoreboard(): Promise<string> };
      assert.equal(await b.scoreboard(), EMPTY_LINE);
      db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES ('o/r', 9, 'i9', 'u', 'merged', '', 's', ?)").run(Date.now() - DAY);
      assert.match(await b.scoreboard(), /not recorded · 1 task · too few to judge/);
      assert.equal(calls, 0);
    } finally { globalThis.fetch = realFetch; }
  });
});

describe("who did the work", () => {
  test("a patch from Grok that Claude's builder opened counts for Grok, also when it was logged as Claude's before", async () => {
    assert.deepEqual(closedIssues("Closes #286\nCloses #290, fixes #286"), [286, 290]);
    assert.equal(engineOfIssues([{ labels: [{ name: "hub" }] }, { labels: [{ name: "engine:Grok" }] }]), "grok");
    assert.equal(engineOfIssues([null, {}, { labels: "x" }]), null);
    const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>();
    const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: wrap(db), list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null } };
    const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r" } as never) as any;
    const at = new Date(Date.now() - DAY).toISOString(), reads: string[] = []; let down = true;
    const pr = (number: number, body: string) => ({ number, state: "closed", merged_at: at, closed_at: at, body, head: { ref: `claude/issue-${number}-x` } });
    const pulls = [...Array.from({ length: 7 }, (_, i) => pr(300 + i, `Closes #${200 + i}\nCloses #${100 + i}`)), pr(400, "Closes #150")];
    b.gh = async (_m: string, p: string) => { if (p.includes("/pulls?")) return pulls; reads.push(p); const n = Number(p.split("/").pop()); if (n === 150 && down) throw new Error("502"); return { labels: n >= 100 && n < 150 ? [{ name: "engine:grok" }] : [] }; };
    await b.taskSweep("o/r", []); await b.taskSweep("o/r", []);
    const agents = () => Object.fromEntries((db.prepare("SELECT key, agent FROM attempts").all() as { key: string; agent: string }[]).map((r) => [r.key, r.agent]));
    assert.equal(agents()["pr:o/r#300"], "grok"); assert.equal(agents()["pr:o/r#306"], "grok"); assert.equal(agents()["pr:o/r#400"], "claude");
    down = false; await b.taskSweep("o/r", []); const n = reads.length; await b.taskSweep("o/r", []); assert.equal(reads.length, n, "each pull request is looked up once");
    assert.match(await b.scoreboard(), /grok · 7 tasks/);
  });
});
