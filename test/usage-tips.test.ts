// Runway 142, part 2: where the agents' time goes. The rules are pure; the Durable Object method is run on node:sqlite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { agentTime, agentTimeLine, agentTimeText, analyzeUsage, DAY_MS, MIN_RUNS, WEEK_MS } from "../src/usage-tips.ts";
import { agentTimeCommand } from "../src/agent.ts";
import { IntakeBrain } from "../src/intake.ts";

const NOW = Date.UTC(2026, 11, 31, 12);
const H = 3_600_000;
const run = (agent: string, id: string, hoursAgo: number, took: number | null, extra: object = {}) => ({ agent, id, start: NOW - hoursAgo * H, end: took === null ? null : NOW - hoursAgo * H + took * H, ...extra });
const row = (r: ReturnType<typeof agentTime>, a: string) => r.rows.find((x) => x.agent === a)!;

test("empty, unreadable and not-on-record are three different answers", () => {
  const empty = agentTime({ runs: [], tries: [], now: NOW });
  assert.equal(empty.status, "nothing_found");
  assert.match(agentTimeText(empty), /Nothing found/);
  assert.match(agentTimeText(empty), /does not mean the agents were idle/);
  const bad = agentTime({ runs: null, tries: null, now: NOW });
  assert.equal(bad.status, "could_not_read");
  assert.match(agentTimeText(bad), /Could not read/);
  assert.doesNotMatch(agentTimeText(bad), /Nothing found/);
  const half = agentTime({ runs: null, tries: [{ agent: "claude", at: NOW - H, outcome: "worked" }], now: NOW });
  assert.deepEqual(half.partRead, ["runs"]);
  assert.equal(row(half, "claude").runs, null); // not on record, not 0
  assert.match(agentTimeText(half), /runs not on record/);
  assert.match(agentTimeText(half), /missing, not zero/);
  assert.equal(agentTime({ runs: [], tries: [], now: NaN }).status, "could_not_read");
});

test("a run with no end time is open or not on record, never zero time", () => {
  const r = agentTime({ runs: [run("claude", "a", 5, 2), run("claude", "b", 3, null)], tries: [], now: NOW });
  const c = row(r, "claude");
  assert.equal(c.runs, 2);
  assert.equal(c.open, 1);
  assert.equal(c.ms, 2 * H); // the open run adds nothing and is not guessed
  assert.match(agentTimeText(r), /1 still open or not on record/);
  assert.match(agentTimeText(r), /1 of 2 have an end/);
  const onlyOpen = row(agentTime({ runs: [run("claude", "b", 3, null)], tries: [], now: NOW }), "claude");
  assert.equal(onlyOpen.ms, null);
  assert.match(agentTimeText(agentTime({ runs: [run("claude", "b", 3, null)], tries: [], now: NOW })), /time not on record/);
});

test("two runs at once are two runs; a replayed run (a restart) is still one", () => {
  const two = row(agentTime({ runs: [run("claude", "a", 4, 2), run("claude", "b", 4, 2)], tries: [], now: NOW }), "claude");
  assert.equal(two.runs, 2);
  assert.equal(two.ms, 4 * H);
  const replay = row(agentTime({ runs: [run("claude", "a", 4, null), run("claude", "a", 4, 2), run("claude", "a", 4, null)], tries: [], now: NOW }), "claude");
  assert.equal(replay.runs, 1);
  assert.equal(replay.ended, 1);
  assert.equal(replay.ms, 2 * H);
});

test("an agent seen only in its own app is not called idle", () => {
  const r = agentTime({ runs: [run("claude", "a", 4, 1)], tries: [], known: ["grok", "claude"], now: NOW });
  assert.deepEqual(r.notOnRecord, ["grok"]);
  const t = agentTimeText(r);
  assert.match(t, /Nothing on record here for grok: not idle/);
  assert.doesNotMatch(t, /^- grok/m);
  assert.match(t, /own apps is not known/);
  assert.match(agentTimeText(agentTime({ runs: [], tries: [], known: ["grok"], now: NOW })), /Nothing found[\s\S]*not idle/);
});

test("the clock at the edge of the week", () => {
  const edge = agentTime({ runs: [{ agent: "a", id: "x", start: NOW - WEEK_MS, end: NOW - WEEK_MS + H }, { agent: "a", id: "y", start: NOW - WEEK_MS + 1, end: NOW - WEEK_MS + H }, { agent: "a", id: "z", start: NOW + 1, end: null }], tries: [], now: NOW });
  assert.equal(row(edge, "a").runs, 1); // exactly seven days back is last week; later than now has not started
  const future = row(agentTime({ runs: [{ agent: "a", id: "f", start: NOW - H, end: NOW + H }, { agent: "a", id: "g", start: NOW - H, end: NOW - 2 * H }], tries: [], now: NOW }), "a");
  assert.equal(future.unreadable, 2);
  assert.equal(future.ms, null);
  assert.match(agentTimeText(agentTime({ runs: [{ agent: "a", id: "g", start: NOW - H, end: NOW - 2 * H }], tries: [], now: NOW })), /1 unreadable/);
});

test("odd names, junk records and non-numbers cannot break or inject", () => {
  const r = agentTime({ runs: [run("<b>@everyone`x`\nGrok", "a", 2, 1), run("", "b", 2, 1), run(undefined as any, "c", 2, 1), null as any, { start: "yesterday" }, { start: NaN }, { start: -5 }], tries: [{ agent: "@x", at: "now", outcome: "worked" } as any, null as any], now: NOW });
  const t = agentTimeText(r);
  assert.doesNotMatch(t, /[<>@`]/);
  assert.equal(row(r, "beveryonexgrok").runs, 1);
  assert.equal(row(r, "unknown").runs, 2);
  assert.ok(t.split("\n").length <= 14);
  assert.doesNotMatch(t, /NaN|Infinity|undefined|null/);
});

test("pull requests and failures: none on record is not 0", () => {
  const r = agentTime({ runs: [run("claude", "a", 4, 1)], tries: [{ agent: "claude", at: NOW - H, outcome: "worked" }, { agent: "claude", at: NOW - H, outcome: "failed" }, { agent: "claude", at: NOW - H, outcome: "blocked" }, { agent: "claude", at: NOW - 9 * DAY_MS, outcome: "failed" }, { agent: "claude", at: NOW - H, outcome: "weird" }], now: NOW });
  assert.equal(row(r, "claude").pulls, 1);
  assert.equal(row(r, "claude").failed, 2);
  const none = row(agentTime({ runs: [run("claude", "a", 4, 1)], tries: [], now: NOW }), "claude");
  assert.equal(none.pulls, null);
  assert.equal(none.failed, null);
  assert.equal(none.usd, null); // cost only where it is on record
  assert.doesNotMatch(agentTimeText(agentTime({ runs: [run("claude", "a", 4, 1)], tries: [], now: NOW })), /\$/);
  assert.match(agentTimeText(agentTime({ runs: [run("claude", "a", 4, 1)], tries: [], usd: { claude: 1.5 }, now: NOW })), /\$1\.50/);
});

test("tips: none from fewer than five runs, at most three, each with its number", () => {
  const four = Array.from({ length: MIN_RUNS - 1 }, (_, i) => ({ agent: "grok", at: NOW - H, outcome: "failed", i }));
  assert.deepEqual(agentTime({ runs: [], tries: four, now: NOW }).tips, []);
  assert.deepEqual(agentTime({ runs: Array.from({ length: 4 }, (_, i) => run("a", "r" + i, 3, null)), tries: [], now: NOW }).tips, []);
  const five = agentTime({ runs: [], tries: [...four, { agent: "grok", at: NOW - H, outcome: "failed" }], now: NOW });
  assert.equal(five.tips.length, 1);
  assert.equal(five.tips[0]!.number, 5);
  assert.match(five.tips[0]!.tip, /5 of 5 tries by grok/);
  const many = agentTime({
    runs: ["a", "b", "c", "d"].flatMap((a) => [...Array.from({ length: 5 }, (_, i) => run(a, a + i, 30, null)), ...Array.from({ length: 5 }, (_, i) => run(a, a + "e" + i, 20, i === 0 ? 9 : 0.5))]),
    tries: ["a", "b", "c", "d"].flatMap((a) => Array.from({ length: 5 }, () => ({ agent: a, at: NOW - H, outcome: "failed" }))), now: NOW,
  });
  assert.equal(many.tips.length, 3);
  assert.ok(many.tips.every((t) => /\d/.test(t.tip) && t.number > 0));
  assert.ok(agentTimeText(many).split("\n").length <= 14);
  const quiet = agentTimeText(agentTime({ runs: [run("a", "a", 3, 1)], tries: [], now: NOW }));
  assert.match(quiet, /No tip: fewer than 5 runs/);
});

test("part 1 fault fixed: a routine or link holding '::' keeps its own name", () => {
  const runs = [{ routine: "a::b", link: "c", start: 1, tokens: 1 }, { routine: "a::b", link: "c", start: 2, tokens: 1 }];
  const tip = analyzeUsage(runs).tips.find((t: any) => t.kind === "restarted_job");
  assert.match(tip.tip, /"a::b" was started over 2 times for c/);
});

test("the command is exact", () => {
  assert.equal(agentTimeCommand("agent time", ""), true);
  assert.equal(agentTimeCommand("@LLD Agent agent time!", "LLD Agent"), true);
  assert.equal(agentTimeCommand("agent time for grok", ""), false);
  assert.equal(agentTimeCommand("what is agent time", ""), false);
});

// ── the Durable Object method, on a real SQLite ──
function store() {
  const db = new DatabaseSync(":memory:");
  const sql = { exec: (q: string, ...b: unknown[]) => ({ toArray: () => db.prepare(q).all(...(b as any[])) as Record<string, unknown>[] }) };
  return { db, sql };
}
const brain = (sql: unknown) => ({ ctx: { storage: { sql } } }) as any;
const ask = (sql: unknown, now = NOW) => (IntakeBrain.prototype as any).agentTimeWeek.call(brain(sql), now) as Promise<string>;
const addLog = (db: DatabaseSync, task: string, key: string, time: number, priv = 0, agent = "claude") =>
  db.prepare("INSERT INTO work_log (task, key, agent, time, kind, text, private, write_id) VALUES (?,?,?,?,?,?,?,?)").run(task, key, agent, time, key.endsWith("result") ? "result" : "plan", "x", priv, "w" + key + task);
const logTable = (db: DatabaseSync) => db.exec("CREATE TABLE work_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, key TEXT NOT NULL, agent TEXT NOT NULL, time INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 0, spaces TEXT NOT NULL DEFAULT '[]', write_id TEXT NOT NULL)");
const triesTable = (db: DatabaseSync) => db.exec("CREATE TABLE attempts (key TEXT PRIMARY KEY, repo TEXT NOT NULL, issue INTEGER NOT NULL, agent TEXT NOT NULL, at INTEGER NOT NULL, outcome TEXT NOT NULL, why TEXT NOT NULL)");

test("Harbor's own record: runs with and without an end, restart, private work left out", async () => {
  const { db, sql } = store(); logTable(db); triesTable(db);
  db.exec("CREATE TABLE items (issue INTEGER, issue_repo TEXT, origin_space TEXT)");
  db.prepare("INSERT INTO items VALUES (7, 'o/r', 'private-space')").run();
  const s1 = NOW - 6 * H, s2 = NOW - 3 * H;
  for (let i = 0; i < 2; i++) { addLog(db, "o/r#1", `run:${s1}:plan:0`, s1 + i); } // the same plan seen twice: still one run
  addLog(db, "o/r#1", `run:${s1}:result`, s1 + 2 * H);
  addLog(db, "o/r#2", `run:${s2}:plan:0`, s2); // never ended
  addLog(db, "o/r#3", `run:${s2}:plan:0`, s2, 1); // private
  addLog(db, "o/r#3", `run:${s2}:result`, s2 + H, 1);
  db.prepare("INSERT INTO attempts VALUES ('k1','o/r',1,'claude',?, 'worked','x')").run(NOW - 5 * H);
  db.prepare("INSERT INTO attempts VALUES ('k2','o/r',7,'claude',?, 'failed','private words')").run(NOW - 5 * H);
  const t = await ask(sql);
  assert.match(t, /claude: 2 run\(s\), time 2\.0h \(1 of 2 have an end\), pull requests 1, failed 0, 1 still open or not on record/);
  assert.match(t, /grok/); // named, not idle
  assert.match(t, /not idle/);
  assert.doesNotMatch(t, /private words|o\/r|#7/);
  assert.doesNotMatch(t, /3 run|2 run\(s\), time 3/); // the private run is not counted
});

test("a table that does not exist yet is 'nothing found'; a read that throws is 'could not read'; neither throws", async () => {
  const none = store(); logTable(none.db); triesTable(none.db);
  assert.match(await ask(none.sql), /Nothing found/);
  assert.match(await ask(store().sql), /Could not read: tries/); // no attempts table: that read failed, it is not "none"
  const broken = { exec() { throw new Error("store down"); } };
  const t = await ask(broken);
  assert.match(t, /Could not read/);
  assert.doesNotMatch(t, /Nothing found/);
  await assert.doesNotReject(() => (IntakeBrain.prototype as any).agentTimeWeek.call({ get ctx() { throw new Error("no ctx"); } }, NOW));
});

test("review: Sunday gets one line, and it never says idle or zero for what isn't known", () => {
  const at = (o: object) => agentTimeLine(agentTime({ runs: [], tries: [], now: NOW, ...o }));
  assert.equal(at({ runs: null, tries: null }), "Agents' time this week: could not be read.");
  assert.match(at({}), /nothing on record\. That does not mean they were idle/);
  assert.match(at({ runs: [run("claude", "a", 4, 1), run("grok", "b", 3, null)] }), /^Agents' time this week: claude 1\.0h, 1 run · grok time not on record, 1 run\./);
  assert.equal(at({ runs: ["a", "b", "c", "d", "e"].map((x) => run(x, x, 4, 1)) }).split("\n").length, 1);
});
