// Runway 141, part 2: the night check from Harbor's own tables.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensureAttempts, recordAttempt, type AttemptSql } from "../src/attempts.ts";
import { ensureBriefing } from "../src/briefing.ts";
import { ensureOutbox } from "../src/outbox.ts";
import { ensureMisses, recordMiss } from "../src/misses.ts";
import { audit, CHECKS, GRACE_MS, nightAudit, nightCheckIntent, nightEvents, nightPage, nightStandup, page } from "../src/night-audit.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => { const st = d.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] }; st.run(...(b as never[])); return { toArray: () => [] }; },
});
const db = () => { const sql = wrap(new DatabaseSync(":memory:")); ensureAttempts(sql); ensureBriefing(sql); ensureOutbox(sql); ensureMisses(sql); return sql; };
// 05:00 Central on 31 Dec, and the midnight before it.
const NOW = Date.parse("2026-12-31T12:00:00Z"), MID = Date.parse("2026-12-31T06:00:00Z");
const ho = (sql: AttemptSql, o: Record<string, unknown> = {}) => { const r = { task: "o/r#5", from_id: "a1", from_name: "Grok", at: MID - 60_000, taken_by: null, taken_at: null, ...o };
  sql.exec("INSERT INTO handovers (task, from_id, from_name, done, next, why, needs, at, taken_by, taken_at) VALUES (?,?,?,?,?,?,?,?,?,?)", r.task, r.from_id, r.from_name, "x", "y", "z", "", r.at, r.taken_by, r.taken_at); };
const build = (sql: AttemptSql, issue: number, at: number) => sql.exec("INSERT INTO effects (key, kind, target, who, state, ref, tries, at) VALUES (?,?,?,?,?,?,1,?)", "issue:" + issue, "build issue", "o/r", "Connor", "confirmed", `https://github.com/o/r/issues/${issue}`, at);
const ans = (sql: AttemptSql, id: string, priv: Set<string> | null = new Set()) => { const a = nightAudit(sql, NOW, priv); assert.equal(a.error, undefined); return (a as { answers: { id: string; answer: string }[] }).answers.find((x) => x.id === id)!.answer; };

describe("night check from real table rows", () => {
  test("each check that has a source fails once, and passes with its honest twin", () => {
    const a = db(); ho(a); assert.equal(ans(a, "dropped"), "found");
    const a2 = db(); ho(a2, { taken_by: "c1", taken_at: MID - 1000 }); assert.equal(ans(a2, "dropped"), "not found");
    const b = db(); build(b, 7, NOW - GRACE_MS - 1000); assert.equal(ans(b, "half"), "found");
    const b2 = db(); build(b2, 7, NOW - GRACE_MS - 5000); recordAttempt(b2, { key: "k", repo: "o/r", issue: 7, agent: "claude", at: NOW - 1000, outcome: "worked", why: "ok" }, NOW); assert.equal(ans(b2, "half"), "not found");
    const c = db(); for (let n = 1; n <= 3; n++) recordMiss(c, { key: "m" + n, repo: "o/r", ref: "#9", kind: "reworked", agent: "claude", reason: "x" + n, at: NOW - n * 1000 }, NOW); assert.equal(ans(c, "corrected"), "found");
    const c2 = db(); for (let n = 1; n <= 2; n++) recordMiss(c2, { key: "m" + n, repo: "o/r", ref: "#9", kind: "reworked", agent: "claude", reason: "x" + n, at: NOW - n * 1000 }, NOW); assert.equal(ans(c2, "corrected"), "not found");
  });
  test("checks with no source in the tables say can't tell, never not found", () => {
    const sql = db(); ho(sql, { taken_by: "c1", taken_at: MID });
    for (const id of ["limit", "rule", "again", "guess", "pasted", "excuse", "once", "lookup", "corrected"]) assert.equal(ans(sql, id), "can't tell", id);
  });
  test("a hand-over taken a minute after midnight is not 'nobody took it'", () => {
    const sql = db(); ho(sql, { at: MID - 30_000, taken_by: "c1", taken_at: MID + 60_000 }); assert.equal(ans(sql, "dropped"), "not found");
    // taken at the very same millisecond, and with a clock slightly before the hand-over
    const s2 = db(); ho(s2, { at: MID, taken_by: "c1", taken_at: MID }); assert.equal(ans(s2, "dropped"), "not found");
    const s3 = db(); ho(s3, { at: MID, taken_by: "c1", taken_at: MID - 5 }); assert.equal(ans(s3, "dropped"), "not found");
    // a pick-up by the same agent that handed it over is not a taker
    const s4 = db(); ho(s4, { taken_by: "a1", taken_at: MID }); assert.equal(ans(s4, "dropped"), "found");
  });
  test("a build only minutes old is not left half done; one at the edge of the grace is", () => {
    const sql = db(); build(sql, 1, NOW - GRACE_MS + 1); assert.equal(nightEvents(sql, NOW, new Set()).events.length, 0);
    const edge = db(); build(edge, 1, NOW - GRACE_MS); assert.equal(nightEvents(edge, NOW, new Set()).events.length, 1);
  });
  test("no record says so; unreadable is a different answer; nothing found is a third", () => {
    assert.match(nightStandup(db(), NOW, new Set()), /no record of the night.*not an all clear/);
    const bare = wrap(new DatabaseSync(":memory:")); assert.match(nightStandup(bare, NOW, new Set()), /could not read/);
    const sql = db(); ho(sql, { taken_by: "c1", taken_at: MID }); const s = nightStandup(sql, NOW, new Set());
    assert.match(s, /nothing found in 1 of 11 checks/); assert.ok(!/all clear/i.test(s) && !/\b0 of/.test(s));
  });
  test("one table that can't be read makes its checks can't tell, not not found", () => {
    const sql = db(); sql.exec("DROP TABLE misses"); ho(sql, { taken_by: "c1", taken_at: MID });
    assert.equal(ans(sql, "corrected"), "can't tell"); assert.equal(ans(sql, "dropped"), "not found");
    const s2 = db(); s2.exec("DROP TABLE attempts"); ho(s2, { taken_by: "c1", taken_at: MID }); assert.equal(ans(s2, "half"), "can't tell");
  });
  test("standup is at most four lines; private work shows no title or link, odd names stay on one line", () => {
    const sql = db(); for (let n = 1; n <= 5; n++) ho(sql, { task: "o/r#" + n, from_name: n === 1 ? "G\n# Evil|`x`" : "Grok" });
    build(sql, 8, NOW - GRACE_MS - 1000); for (let n = 1; n <= 3; n++) recordMiss(sql, { key: "m" + n, repo: "o/r", ref: "#9", kind: "reworked", agent: "claude", reason: "x" + n, at: NOW - n * 1000 }, NOW);
    const lines = nightStandup(sql, NOW, new Set(["o/r#1", "o/r#2"])).split("\n"); assert.ok(lines.length <= 4); assert.equal(lines.length, 4);
    const all = nightPage(sql, NOW, new Set(["o/r#1", "o/r#2"])); assert.ok(!all.includes("o/r#1") && !all.includes("issues/1") && !all.includes("issues/2") && !all.includes("\n# Evil"));
    assert.match(nightPage(sql, NOW, null), /a private item/); assert.ok(!nightPage(sql, NOW, null).includes("github.com"));
    const free = db(); ho(free, { task: "secret plan words" }); assert.ok(!nightPage(free, NOW, new Set()).includes("secret"));
  });
  test("two events at once and a repeated read give the same answer", () => {
    const sql = db(); ho(sql, { task: "O/R#5" }); ho(sql, { task: "o/r#5", taken_by: "c1", taken_at: MID });
    assert.equal(nightPage(sql, NOW, new Set()), nightPage(sql, NOW, new Set()));
  });
  test("it never throws, even when the database or the clock is broken", () => {
    const boom = { exec() { throw new Error("db down"); } };
    assert.match(nightStandup(boom, NOW, new Set()), /could not read/);
    assert.match(nightPage(boom, NaN, new Set()), /Could not read/);
    assert.doesNotThrow(() => nightAudit(db(), NaN, null));
  });
  test("the command words", () => {
    for (const t of ["night check", "Night check.", "please night audit"]) assert.ok(nightCheckIntent(t), t);
    for (const t of ["night", "night check now please do more", "check fleet"]) assert.ok(!nightCheckIntent(t), t);
  });
});

describe("the checks themselves", () => {
  test("a task called 0 is a task", () => {
    const a = audit([{ who: "G", what: "started", when: 1, task: 0 }]) as { answers: { id: string; answer: string }[] };
    assert.equal(a.answers.find((x) => x.id === "half")!.answer, "found");
  });
  test("the page never says all clear and has 11 checks", () => { assert.equal(CHECKS.length, 11); assert.ok(!/all clear\b(?!\.)/i.test(page(audit([{ who: "G", what: "started", when: 1, task: "a" }, { who: "G", what: "finished", when: 2, task: "a" }]))) ); });
});
