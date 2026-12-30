// #315 (runway 106): a hand-over points at the record, it does not copy it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { brief, briefText, clock, closedTasks, ensureBriefing, markStale, staleWords, tidyHandovers, waitingFor, type Agent, type Note } from "../src/briefing.ts";
import type { AttemptSql } from "../src/attempts.ts";

const sqlOf = (db = new DatabaseSync(":memory:")): AttemptSql => ({ exec: (q, ...a) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } });
const T0 = Date.parse("2026-12-30T12:00:00Z"), H = 3_600_000;
const grok: Agent = { id: "g", name: "Grok", engine: "grok" }, claude: Agent = { id: "c", name: "Claude", engine: "claude" };
const find = () => null;
const fresh = () => { const sql = sqlOf(); ensureBriefing(sql); return sql; };
const items = (sql: AttemptSql) => {
  sql.exec("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, issue INTEGER, issue_repo TEXT, build TEXT, origin_space TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS pulls (repo TEXT, pr INTEGER, item_id TEXT, state TEXT, updated_at INTEGER, PRIMARY KEY (repo, pr))");
};
const read = (sql: AttemptSql, me: Agent, now: number) =>
  brief(me, { shift: { state: "idle", task: null }, tasks: [], holding: [], handovers: waitingFor(sql, me, now), flags: [], changes: [], since: "" }, {}, now);
const leave = (sql: AttemptSql, task: string, done: string, at: number, who = claude) => clock(sql, who, { do: "out", task, done, next: "carry on" }, find, at);

// ---- clock-out ----

test("proof: 'PR 12 merged, checks green' with a link is quiet", () => {
  const sql = fresh();
  const r = leave(sql, "#12", "PR 12 merged, checks green https://github.com/o/r/pull/12", T0);
  assert.equal(r.ok, true);
  assert.doesNotMatch(r.text, /go stale/);
});

test("proof: 'all green, 1277 tests pass' alone gets the reminder, and the note is saved", () => {
  const sql = fresh();
  const r = leave(sql, "#13", "all green, 1277 tests pass", T0);
  assert.equal(r.ok, true);
  assert.match(r.text, /will go stale: "all green", "1277 tests pass"/);
  assert.match(r.text, /Point at the record/);
  assert.equal(waitingFor(sql, grok, T0 + 1).length, 1, "never refused");
});

test("live-status words: checks green, merged, deployed, N open, N tests pass; a number beside them keeps it quiet", () => {
  assert.deepEqual(staleWords(["checks green, merged, deployed, 3 open, 40 tests pass"]), ["checks green", "merged", "deployed", "3 open", "40 tests pass"]);
  assert.deepEqual(staleWords(["merged in #40", "deployed, see issue 12", "3 open (https://x.test/list)"]), []);
  assert.deepEqual(staleWords(["checks green. See #40."]), ["checks green"], "a record in another sentence is not beside it");
});

// ---- age mark ----

test("proof: a note 23:59 old is not marked and one 24:01 old is", () => {
  const a = fresh();
  leave(a, "#20", "checks green", T0);
  assert.equal(read(a, grok, T0 + 23 * H + 59 * 60_000).handovers![0]!.mark, undefined);
  const b = fresh();
  leave(b, "#21", "checks green", T0);
  assert.equal(read(b, grok, T0 + 24 * H + 60_000).handovers![0]!.mark, "status words from 2026-12-30, check the record");
});

test("exactly 24 hours old is not marked; an old note with no status words is not marked", () => {
  const sql = fresh();
  leave(sql, "#22", "checks green", T0);
  assert.equal(read(sql, grok, T0 + 24 * H).handovers![0]!.mark, undefined);
  const s2 = fresh();
  leave(s2, "#23", "wrote the table", T0);
  assert.equal(read(s2, grok, T0 + 3 * 24 * H).handovers![0]!.mark, undefined);
});

test("the mark shows in the briefing as words", () => {
  const sql = fresh();
  leave(sql, "#24", "deployed", T0);
  assert.match(briefText(read(sql, grok, T0 + 25 * H)), /status words from 2026-12-30, check the record/);
});

// ---- tidy ----

test("proof: a closed task's hand-over is left out and counted", () => {
  const sql = fresh(); items(sql);
  leave(sql, "#30", "wrote the table", T0);
  leave(sql, "#31", "wrote the tests", T0, grok);
  sql.exec("INSERT INTO items (id, issue, issue_repo, build) VALUES ('i30', 30, 'o/harbor-edge', ?)", JSON.stringify({ state: "closed" }));
  const b = read(sql, { id: "a", name: "Anti", engine: "gemini" }, T0 + 1);
  assert.deepEqual(b.handovers!.map((n) => n.task), ["harbor-edge#31"]);
  assert.equal(b.leftOut, "1 hand-over for closed tasks left out.");
  assert.match(briefText(b), /1 hand-over for closed tasks left out\./);
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM handovers").toArray()[0]!.n, 2, "deletes nothing");
});

test("a merged pull request on the task's item also counts as closed", () => {
  const sql = fresh(); items(sql);
  leave(sql, "#32", "wrote it", T0);
  sql.exec("INSERT INTO items (id, issue, issue_repo) VALUES ('i32', 32, 'o/harbor-edge')");
  sql.exec("INSERT INTO pulls (repo, pr, item_id, state, updated_at) VALUES ('o/harbor-edge', 90, 'i32', 'merged', ?)", T0 + 1);
  assert.deepEqual([...closedTasks(sql)], [["harbor-edge#32", T0 + 1]]);
  assert.equal(read(sql, grok, T0 + 2).handovers!.length, 0);
});

test("proof: a hand-over that can't be read is kept, not dropped", () => {
  const odd = [{ id: 1, task: null }, { id: 2 }, { id: 3, task: 42 }, { id: 4, task: "harbor-edge#30" }] as unknown as Note[];
  const t = tidyHandovers(odd, new Map([["harbor-edge#30", Infinity]]));
  assert.deepEqual(t.kept.map((n) => n.id), [1, 2, 3]);
  assert.equal(t.leftOut, 1);
});

test("with no stored record of closed tasks, nothing is left out", () => {
  const sql = fresh();
  leave(sql, "#33", "wrote it", T0);
  const b = read(sql, grok, T0 + 1);
  assert.equal(b.handovers!.length, 1);
  assert.equal(b.leftOut, undefined);
});

// ---- break tests ----

test("break: empty input", () => {
  assert.deepEqual(staleWords([]), []);
  assert.deepEqual(staleWords(["", null, undefined, 5]), []);
  const sql = fresh();
  assert.equal(clock(sql, grok, { do: "out" }, find, T0).ok, false);
  assert.deepEqual(read(sql, grok, T0).handovers, []);
  assert.deepEqual(tidyHandovers([], new Map()), { kept: [], leftOut: 0 });
});

test("break: two at once", () => {
  const sql = fresh();
  const a = leave(sql, "#40", "all green", T0), b = leave(sql, "#41", "merged", T0);
  assert.equal(a.ok && b.ok, true);
  assert.match(a.text, /go stale/);
  assert.match(b.text, /go stale/);
  const x = read(sql, grok, T0 + 1), y = read(sql, grok, T0 + 1);
  assert.deepEqual(x.handovers, y.handovers);
});

test("break: a restart in the middle", () => {
  const db = new DatabaseSync(":memory:");
  const sql = sqlOf(db); ensureBriefing(sql);
  leave(sql, "#50", "checks green", T0);
  const again = sqlOf(db); ensureBriefing(again); // same store, new start
  assert.equal(read(again, grok, T0 + 25 * H).handovers![0]!.mark, "status words from 2026-12-30, check the record");
  assert.equal(waitingFor(again, grok, T0 + 1).length, 1);
});

test("break: a clock at the limit", () => {
  const n: Note = { id: 1, task: "harbor-edge#1", from: "c", to: null, done: "merged", next: "", why: "", needs: "", at: 0 };
  assert.equal(markStale(n, 24 * H).mark, undefined);
  assert.equal(markStale(n, 24 * H + 1).mark, "status words from 1970-01-01, check the record");
  assert.equal(markStale({ ...n, at: Number.NaN }, T0).mark, undefined);
  assert.equal(markStale({ ...n, at: 8.64e15 }, 8.64e15).mark, undefined);
  assert.doesNotThrow(() => markStale({ ...n, at: -8.64e15 }, 8.64e15));
  assert.equal(markStale({ ...n, at: 9e15 }, 9e15).mark, undefined, "a date out of range is not marked");
});

test("break: odd characters", () => {
  const sql = fresh();
  const r = leave(sql, "#60", "\u0000‮ all green \u{1F600} <b>merged</b> \uD800", T0);
  assert.equal(r.ok, true);
  assert.doesNotThrow(() => staleWords(["\u0000#​", "checks green", "' OR 1=1 --"]));
  const odd = leave(sql, "#61", "done", T0);
  assert.equal(odd.ok, true);
  assert.doesNotThrow(() => read(sql, grok, T0 + 30 * H));
});

test("12 hand-overs, the oldest 5 for closed tasks: all 7 open ones are offered and 5 are counted as left out", () => {
  const sql = fresh(); items(sql);
  const close = (i: number) => sql.exec("INSERT INTO items (id, issue, issue_repo, build) VALUES (?, ?, 'o/harbor-edge', ?)", "i" + i, 100 + i, JSON.stringify({ state: "closed" }));
  for (let i = 1; i <= 12; i++) {
    assert.equal(leave(sql, "#" + (100 + i), "wrote the table", T0 + i).ok, true);
    if (i <= 5) close(i);
  }
  const b = read(sql, grok, T0 + 100);
  assert.deepEqual(b.handovers!.map((n) => n.task), [6, 7, 8, 9, 10, 11, 12].map((i) => "harbor-edge#" + (100 + i)));
  assert.equal(b.leftOut, "5 hand-overs for closed tasks left out.");
  assert.match(briefText(b), /5 hand-overs for closed tasks left out\./);
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM handovers").toArray()[0]!.n, 12, "deletes nothing");

  // More open ones still fill the briefing to 10; closed ones beyond the first 10 are counted too.
  for (let i = 13; i <= 18; i++) assert.equal(leave(sql, "#" + (100 + i), "wrote the table", T0 + i).ok, true);
  close(18);
  const more = read(sql, grok, T0 + 100);
  assert.equal(more.handovers!.length, 10);
  assert.equal(more.leftOut, "6 hand-overs for closed tasks left out.");
});

test("part 1 merged: a hand-over left before it is dropped, one left after it for part 2 is offered, until the issue closes", () => {
  const sql = fresh(); items(sql);
  sql.exec("INSERT INTO items (id, issue, issue_repo, build) VALUES ('p', 73, 'o/harbor-edge', NULL)");
  leave(sql, "#73", "part 1 written", T0);
  sql.exec("INSERT INTO pulls (repo, pr, item_id, state, updated_at) VALUES ('o/harbor-edge', 91, 'p', 'merged', ?)", T0 + H);
  assert.equal(waitingFor(sql, grok, T0 + 2 * H).length, 0);
  leave(sql, "#73", "part 1 is in, part 2 is next", T0 + 2 * H);
  assert.deepEqual(waitingFor(sql, grok, T0 + 3 * H).map((n) => n.done), ["part 1 is in, part 2 is next"]);
  sql.exec("UPDATE items SET build = ? WHERE id = 'p'", JSON.stringify({ state: "closed" }));
  assert.equal(waitingFor(sql, grok, T0 + 3 * H).length, 0);
});
