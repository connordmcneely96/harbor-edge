// #251 (runway 268, part 2): flags on a task.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureAttempts, type AttemptSql } from "../src/attempts.ts";
import { QUIET_MS, STUCK_MS, closeFlag, closeNoRecord, ensureFlags, flagsLine, hasRecord, isRecordComment, mayCloseFlag, openFlags, parseCloseCommand, raiseFlag, raiseSilence, silenceKinds, clearSilence, fromTeam } from "../src/task-flags.ts";
import { buildStandup } from "../src/standup.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
const mem = () => { const sql = wrap(new DatabaseSync(":memory:")); ensureFlags(sql); ensureAttempts(sql); return sql; };

const NOW = Date.parse("2026-12-29T12:00:00Z");
const issue = (n: number, ago: number, extra: Record<string, unknown> = {}) =>
  ({ number: n, title: `T${n}`, state: "open", labels: [{ name: "building" }], updated_at: new Date(NOW - ago).toISOString(), ...extra });
const no = () => false;

describe("silence flags", () => {
  test("news takes the flag down, and a later silence raises it again; other repos and a person's note are left alone", () => {
    const sql = mem(), H = 3_600_000;
    const raise = (r: string, i: object[]) => raiseSilence(sql, r, i as never, NOW, new Set(), no);
    raise("o/r", [issue(7, 50 * H), issue(8, 50 * H), issue(9, 50 * H)]); raise("o/other", [issue(7, 50 * H)]);
    closeFlag(sql, "o/r", 9, "quiet", "waiting on a key", "Connor", NOW);
    clearSilence(sql, "o/r", [issue(7, 1 * H), issue(9, 50 * H)], NOW, new Set()); // 7 moved, 8 is not building any more, 9 is still silent
    assert.deepEqual(openFlags(sql).map((t) => [t.repo, t.number, t.kinds]), [["o/r", 9, ["stuck"]], ["o/other", 7, ["quiet", "stuck"]]]);
    assert.deepEqual(raise("o/r", [issue(7, 25 * H), issue(9, 50 * H)]), ["7:quiet"]);
  });
  test("a planted silent task raises quiet at 24 hours and stuck at 48, once each", () => {
    const sql = mem();
    const kinds = (ago: number) => { raiseSilence(sql, "O/R", [issue(7, ago)], NOW, new Set(), no); return openFlags(sql).flatMap((t) => t.kinds); };
    assert.deepEqual(kinds(QUIET_MS - 1), []); // a clock one ms short of the limit
    assert.deepEqual(kinds(QUIET_MS), ["quiet"]); // exactly at the limit
    assert.deepEqual(kinds(STUCK_MS - 1), ["quiet"]);
    assert.deepEqual(kinds(STUCK_MS), ["quiet", "stuck"]);
    assert.deepEqual(raiseSilence(sql, "o/r", [issue(7, 5 * 86_400_000)], NOW, new Set(), no), []); // again: nothing new, any case of the repo name
    assert.equal(openFlags(sql).length, 1);
  });
  test("a task with a pull request, needs-human, closed, a PR itself, or bad dates is not flagged", () => {
    const old = 3 * 86_400_000;
    assert.deepEqual(silenceKinds(issue(1, old), NOW, new Set([1])), []);
    assert.deepEqual(silenceKinds(issue(2, old, { labels: [{ name: "building" }, { name: "needs-human" }] }), NOW), []);
    assert.deepEqual(silenceKinds(issue(3, old, { state: "closed" }), NOW), []);
    assert.deepEqual(silenceKinds(issue(4, old, { pull_request: {} }), NOW), []);
    assert.deepEqual(silenceKinds(issue(5, old, { updated_at: "garbage" }), NOW), []);
    assert.deepEqual(silenceKinds(issue(6, -5 * 3_600_000), NOW), []); // updated "in the future"
    assert.deepEqual(silenceKinds(issue(8, old, { labels: [{ name: "ready" }] }), NOW), []);
  });
  test("empty and junk input raise nothing and never throw", () => {
    const sql = mem();
    for (const x of [[], null, undefined, [null], [{}], [{ number: "x" }]]) assert.deepEqual(raiseSilence(sql, "o/r", x as never, NOW, new Set(), no), []);
    assert.equal(raiseFlag(sql, "", 1, "quiet", "t", false), false);
    assert.equal(raiseFlag(sql, "o/r", 0, "quiet", "t", false), false);
    assert.equal(raiseFlag(sql, "o/r", 1, "nonsense" as never, "t", false), false);
    assert.equal(openFlags(sql).length, 0);
    assert.equal(flagsLine([]), "");
  });
  test("the fourth flag is in the type and raised nowhere", () => {
    const sql = mem();
    raiseSilence(sql, "o/r", [issue(1, 9 * 86_400_000)], NOW, new Set(), no);
    assert.ok(!openFlags(sql).some((t) => t.kinds.includes("no_briefing")));
  });
  test("odd characters in a title cannot break the line or leak markup", () => {
    const sql = mem();
    raiseFlag(sql, "o/r", 9, "quiet", "x'); DROP TABLE task_flags;-- @everyone [a](http://e) `x`\n\nnew line " + "z".repeat(200), false, NOW);
    const t = openFlags(sql)[0]!;
    assert.ok(!/[@\[\]`\n]/.test(t.title) && t.title.length <= 80);
    assert.equal(openFlags(sql).length, 1);
    assert.doesNotMatch(flagsLine(openFlags(sql)), /\n/);
  });
  test("a private task shows its number only", () => {
    const sql = mem();
    raiseFlag(sql, "o/r", 4, "quiet", "secret plan", true, NOW);
    assert.equal(openFlags(sql)[0]!.title, "");
    assert.doesNotMatch(flagsLine(openFlags(sql)), /secret plan/);
  });
});

describe("no record", () => {
  const comment = (body: string, author_association = "OWNER") => ({ body, author_association });
  test("a pull request or a comment that says what was done is a record; a note elsewhere is not", () => {
    assert.equal(hasRecord(5, new Set([5]), []), true);
    assert.equal(hasRecord(5, new Set([6]), []), false); // someone else's pull request
    assert.equal(hasRecord(5, new Set(), [comment("Implemented the sweep and added tests for it.")]), true);
    for (const body of ["ok", "📌 Slot held for Grok. Added to the queue.", "🧭 Dispatcher: finished a check of the slots here", "**Claude is working… added a thing soon**", "📒 Attempt record (data) built fixed done", "/flag close quiet it was fixed and done by hand", "Thanks, looks good to me, will look later", ""]) assert.equal(isRecordComment(comment(body)), false, body);
    assert.equal(hasRecord(5, new Set(), null as never), false);
    assert.equal(hasRecord(5, new Set(), [comment("Implemented the sweep and added tests for it.", "NONE")]), false, "a stranger on a public repo writes no record");
    assert.equal(fromTeam({ author_association: "NONE", user: { type: "Bot" } }), true);
  });
  test("writing the record on that same task closes it; another task's record does not", () => {
    const sql = mem();
    raiseFlag(sql, "o/r", 10, "no_record", "A", false, NOW);
    raiseFlag(sql, "o/r", 11, "no_record", "B", false, NOW);
    assert.equal(closeNoRecord(sql, "o/r", 10, "its pull request exists", NOW), true);
    assert.deepEqual(openFlags(sql).map((t) => t.number), [11]);
    assert.equal(closeNoRecord(sql, "o/r", 10, "again", NOW), false); // second event at once: no-op
    // a closed flag is not raised again for the same task
    assert.equal(raiseFlag(sql, "o/r", 10, "no_record", "A", false, NOW), false);
  });
  test("a person closes any flag with a short note, and the note is kept", () => {
    const sql = mem();
    raiseFlag(sql, "o/r", 12, "stuck", "C", false, NOW);
    assert.deepEqual(parseCloseCommand("/flag close stuck waiting for Connor's key"), { kind: "stuck", note: "waiting for Connor's key" });
    assert.equal(parseCloseCommand("/flag close stuck"), null); // a note is required
    assert.equal(parseCloseCommand("flag close stuck because"), null);
    assert.equal(parseCloseCommand(null), null);
    assert.equal(mayCloseFlag({ user: { type: "User" }, author_association: "OWNER" }), true);
    assert.equal(mayCloseFlag({ user: { type: "User" }, author_association: "NONE" }), false);
    assert.equal(mayCloseFlag({ user: { type: "Bot" }, author_association: "MEMBER" }), false);
    assert.equal(closeFlag(sql, "o/r", 12, "quiet", "no such flag", "connor", NOW), false);
    assert.equal(closeFlag(sql, "o/r", 12, "stuck", "waiting for the key", "connor", NOW), true);
    const row = (sql.exec("SELECT closed_by, closed_note FROM task_flags WHERE issue = 12").toArray()[0])!;
    assert.deepEqual([row.closed_by, row.closed_note], ["connor", "waiting for the key"]);
    assert.equal(openFlags(sql).length, 0);
  });
});

describe("restart and standup", () => {
  test("a restart keeps flags and notes", () => {
    const file = join(mkdtempSync(join(tmpdir(), "flags-")), "do.sqlite");
    let d = new DatabaseSync(file);
    let sql = wrap(d); ensureFlags(sql);
    raiseSilence(sql, "o/r", [issue(3, 3 * 86_400_000)], NOW, new Set(), no);
    closeFlag(sql, "o/r", 3, "quiet", "known", "connor", NOW);
    d.close();
    d = new DatabaseSync(file);
    sql = wrap(d); ensureFlags(sql); // the constructor runs again
    assert.deepEqual(openFlags(sql).map((t) => t.kinds), [["stuck"]]);
    assert.deepEqual(raiseSilence(sql, "o/r", [issue(3, 3 * 86_400_000)], NOW, new Set(), no), []); // not re-raised after the restart
    assert.equal(sql.exec("SELECT closed_note FROM task_flags WHERE kind = 'quiet'").toArray()[0]!.closed_note, "known");
  });
  test("the morning standup shows a flagged task once, with its kinds", () => {
    const sql = mem();
    raiseSilence(sql, "o/harbor-edge", [issue(7, 3 * 86_400_000)], NOW, new Set(), no);
    const input = { now: NOW, since: NOW - 86_400_000, pulls: [], issues: [], cards: [], boardUrl: "https://x/", dateLabel: "Tue" };
    const r = buildStandup({ ...input, flags: openFlags(sql) });
    assert.match(r.text, /\*\*Flagged tasks\*\* \(1\)/);
    assert.equal(r.text.match(/harbor-edge #7/g)?.length, 1);
    assert.match(r.text, /quiet 24h, stuck 48h/);
    assert.equal(r.empty, false);
    assert.equal(buildStandup(input).text.includes("Flagged"), false); // no flags: the message is as before
  });
});
