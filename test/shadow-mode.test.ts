// Runway 157, part 1: shadow mode. Pure code; every check here can fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { capped, compare, mayGoLive, onPullClosed, shadow, shadowIntent, shadowReport, spendCall, type SqlLike } from "../src/shadow-mode.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 12);
const rule = { minCases: 10, minShare: 0.9 };
/** n agreeing cases spread over `days` days. */
const agreeing = (n: number, days: number, from = 0) =>
  Array.from({ length: n }, (_, i) => shadow("h", "yes", "yes", { id: `c${from + i}`, at: T0 + (i % days) * DAY }));

test("nine of ten agreed with one serious disagreement is no", () => {
  const rs = [...agreeing(9, 5), shadow("h", "yes", "no", { id: "x", at: T0, serious: true })];
  const a = mayGoLive(rs, rule);
  assert.equal(a.ok, false);
  assert.ok(a.missing.some((m) => /serious/.test(m)));
  assert.equal(a.agreed, 9);
});

test("the same nine of ten, not serious, is yes; the share edge holds", () => {
  const rs = [...agreeing(9, 5), shadow("h", "yes", "no", { id: "x", at: T0 })];
  assert.equal(mayGoLive(rs, rule).ok, true);
  assert.equal(mayGoLive(rs, { minCases: 10, minShare: 0.91 }).ok, false);
});

test("50 cases in one day is no; four days is no; five is yes", () => {
  const one = mayGoLive(agreeing(50, 1), rule);
  assert.equal(one.ok, false);
  assert.equal(one.days, 1);
  assert.equal(mayGoLive(agreeing(50, 4), rule).ok, false);
  assert.equal(mayGoLive(agreeing(50, 5), rule).ok, true);
  assert.equal(mayGoLive(agreeing(50, 5), { ...rule, minDays: 1 }).ok, true, "a rule may not ask for fewer than five");
  assert.equal(mayGoLive(agreeing(50, 4), { ...rule, minDays: 1 }).ok, false);
});

test("a missing answer is not agreement", () => {
  const c = compare([shadow("h", "yes", null), shadow("h", null, "yes"), shadow("h", "yes", ""), shadow("h", "yes", "yes")]);
  assert.equal(c.agreed.length, 1);
  assert.equal(c.pending.length, 3);
  assert.equal(c.disagreed.length, 0);
  const rs = [...agreeing(5, 5), ...Array.from({ length: 20 }, (_, i) => shadow("h", "yes", null, { id: `p${i}`, at: T0 + i * DAY }))];
  const a = mayGoLive(rs, rule);
  assert.equal(a.ok, false);
  assert.equal(a.cases, 5);
});

test("a disagreement carries its pair", () => {
  const c = compare([shadow("h", "merge", "close", { id: "7" })]);
  assert.deepEqual([c.disagreed[0]!.intended, c.disagreed[0]!.actual], ["merge", "close"]);
});

test("empty and unreadable input: no, with what is missing, and never 0 cases from junk", () => {
  const e = mayGoLive([], rule);
  assert.equal(e.ok, false);
  assert.ok(e.missing.length >= 3);
  assert.deepEqual(compare([]), { agreed: [], disagreed: [], pending: [], unreadable: 0 });
  const j = compare([null, 5, { name: 1 }, shadow("h", "a", "a")]);
  assert.equal(j.unreadable, 3);
  assert.equal(j.agreed.length, 1);
  assert.ok(mayGoLive([...agreeing(50, 5), null], rule).missing.some((m) => /could not be read/.test(m)));
  assert.equal(mayGoLive("nope", rule).ok, false);
  assert.ok(mayGoLive("nope", rule).missing[0]!.includes("could not be read"));
});

test("a rule that cannot be read is no", () => {
  for (const bad of [{ minCases: NaN, minShare: 0.9 }, { minCases: 1, minShare: 2 }, { minCases: -1, minShare: 0.5 }, undefined as never]) {
    assert.equal(mayGoLive(agreeing(50, 5), bad).ok, false);
  }
});

test("two events at once for one item are one case, and a conflict stands", () => {
  const a = shadow("h", "yes", "yes", { id: "1", at: T0 });
  const b = shadow("h", "yes", "no", { id: "1", at: T0, serious: true });
  const c = compare([a, a, a]);
  assert.equal(c.agreed.length, 1);
  const d = compare([a, b]);
  assert.equal(d.disagreed.length, 1);
  assert.equal(d.agreed.length, 0);
  assert.equal(d.disagreed[0]!.record.serious, true);
  assert.equal(compare([shadow("h", "yes", null, { id: "1" }), a]).agreed.length, 1);
});

test("days: the clock at midnight, a bad time, and UTC", () => {
  const mid = Date.UTC(2026, 11, 1, 23, 59, 59, 999);
  const mk = (ats: (number | null)[]) => ats.map((at, i) => shadow("h", "y", "y", { id: `d${i}`, at }));
  assert.equal(mayGoLive(mk([mid, mid + 1, T0 + 2 * DAY, T0 + 3 * DAY, T0 + 4 * DAY]), { minCases: 1, minShare: 1 }).days, 5);
  assert.equal(mayGoLive(mk([mid, mid, mid, mid, mid]), { minCases: 1, minShare: 1 }).days, 1);
  const bad = mayGoLive(mk([NaN, Infinity, null, T0, T0 + DAY]), { minCases: 1, minShare: 1 });
  assert.equal(bad.days, 2, "a time that is not a time is not a day");
  assert.equal(shadow("h", "y", "y", { at: 8.64e15 + 1 }).at, null);
});

test("the cap: the call after the limit is refused, the edge is exact", () => {
  assert.equal(capped(0, 3).allowed, true);
  assert.equal(capped(2, 3).allowed, true);
  const at = capped(3, 3);
  assert.equal(at.allowed, false);
  assert.equal(at.why, "at-limit");
  assert.match(at.text, /stopped/);
  assert.equal(capped(9, 3).allowed, false);
  assert.equal(capped(0, 0).allowed, false);
});

test("the cap: unreadable is refused and is not the same as at the limit or zero", () => {
  for (const [c, l] of [[NaN, 3], [1, NaN], [-1, 3], [1.5, 3], [1, undefined as never], [undefined as never, 3], [1, Infinity]] as [number, number][]) {
    const r = capped(c, l);
    assert.equal(r.allowed, false);
    assert.equal(r.why, "unreadable");
  }
  assert.equal(capped(NaN, 3).calls, null);
});

test("a record holds short outcomes: no message text, no keys, odd names are cleaned", () => {
  const long = "x ".repeat(500);
  const r = shadow("na\u0000me\n\u202e<b>🙂", long, "token ghp_abcdefghijklmnopqrstuvwxyz0123456789", { id: "id\r\n1" });
  assert.ok(r.intended!.length <= 64);
  assert.ok(!r.actual!.includes("ghp_"));
  assert.ok(!/[\u0000-\u001f]/.test(r.name + r.id!));
  assert.equal(r.id, "id 1");
  assert.equal(shadow("", "a", "a").name, "");
  assert.equal(compare([shadow("h", "  YES ", "yes")]).agreed.length, 1);
  assert.equal(shadow("h", "   ", "a").intended, null, "blank is no answer");
});

// ── Part 2 (runway 157): stored beside the person ─────────────────────────────────────────────────────────────────────
const wrap = (d: DatabaseSync): SqlLike => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
function world() {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE cross_checks (repo TEXT NOT NULL, pr INTEGER NOT NULL, round INTEGER NOT NULL, state TEXT NOT NULL, note TEXT, PRIMARY KEY (repo, pr, round))");
  const check = (pr: number, state: string, note: string | null, repo = "o/pub") => d.prepare("INSERT INTO cross_checks (repo, pr, round, state, note) VALUES (?,?,1,?,?)").run(repo, pr, state, note);
  return { d, sql: wrap(d), check };
}
const rowsOf = (d: DatabaseSync) => d.prepare("SELECT * FROM shadow_events ORDER BY pr").all() as Record<string, unknown>[];

test("a merge with no check answer adds no agreement", () => {
  const w = world();
  w.check(1, "waiting", null); w.check(2, "asked", null);
  assert.match(onPullClosed(w.sql, { repo: "o/pub", pr: 1, merged: true, now: T0 }), /no answer yet/);
  onPullClosed(w.sql, { repo: "o/pub", pr: 2, merged: true, now: T0 });
  const rep = shadowReport(w.sql);
  assert.match(rep, /0 cases, 0 agreed, 2 no answer yet/);
  assert.equal(rowsOf(w.d)[0]!.intended, null);
});

test("one clean answer then closed without merging is a serious miss, listed first with its pull request", () => {
  const w = world();
  w.check(7, "answered", "none"); w.check(8, "answered", "none"); w.check(9, "answered", "read");
  onPullClosed(w.sql, { repo: "O/Pub", pr: 7, merged: false, now: T0 });
  onPullClosed(w.sql, { repo: "o/pub", pr: 8, merged: true, now: T0 });
  onPullClosed(w.sql, { repo: "o/pub", pr: 9, merged: false, now: T0 });
  const lines = shadowReport(w.sql).split("\n");
  assert.match(lines[1]!, /3 cases, 2 agreed/);
  assert.match(lines[2]!, /Serious miss o\/pub#7: said clean, closed without merging/);
  assert.match(lines[3]!, /Not ready/);
  assert.ok(lines.length <= 12);
});

test("the report names no private pull request, and a skipped check stores nothing", () => {
  const w = world();
  w.check(3, "skipped", "private repo", "o/secret"); w.check(4, "checking", null, "o/secret");
  assert.match(onPullClosed(w.sql, { repo: "o/secret", pr: 3, merged: false, now: T0 }), /nothing stored/);
  assert.match(onPullClosed(w.sql, { repo: "o/secret", pr: 4, merged: false, now: T0 }), /nothing stored/);
  assert.match(onPullClosed(w.sql, { repo: "o/nocheck", pr: 5, merged: true, now: T0 }), /nothing to watch/);
  assert.doesNotMatch(shadowReport(w.sql), /secret|nocheck/);
  assert.match(shadowReport(w.sql), /nothing on record yet/);
});

test("could not read, not on record and nothing found stay three answers", () => {
  const bare = new DatabaseSync(":memory:"); // no cross_checks table at all
  assert.match(onPullClosed(wrap(bare), { repo: "o/p", pr: 1, merged: true, now: T0 }), /could not read/);
  const broken: SqlLike = { exec: () => { throw new Error("storage full"); } };
  assert.match(shadowReport(broken), /could not read the records/);
  assert.match(shadowReport(world().sql), /nothing on record yet/);
});

test("a full store, a broken row and bad input never throw", () => {
  const w = world(); w.check(1, "answered", "none");
  const full: SqlLike = { exec: (q, ...a) => { if (/INSERT OR REPLACE INTO shadow_events/.test(q)) throw new Error("SQLITE_FULL"); return w.sql.exec(q, ...a); } };
  assert.match(onPullClosed(full, { repo: "o/pub", pr: 1, merged: true, now: T0 }), /failed/);
  for (const bad of [{ repo: null, pr: 1, merged: true }, { repo: "o/p", pr: "x", merged: true }, { repo: "o/p", pr: 1, merged: "yes" }, { repo: "o/p", pr: 0, merged: false }])
    assert.match(onPullClosed(w.sql, { ...bad, now: T0 } as never), /not enough/);
  assert.doesNotThrow(() => onPullClosed(w.sql, { repo: "o/pub", pr: 1, merged: true, now: NaN }));
  // a row with a junk helper or pr is counted as unreadable, not as agreed
  w.d.exec("INSERT INTO shadow_events (helper, repo, pr, intended, actual, at, serious) VALUES ('h2', 'o/x', 5, 'clean', 'merged', 1, 0)");
  w.d.exec("CREATE TABLE junk (x)");
  assert.match(shadowReport(w.sql), /h2: 1 cases, 1 agreed/);
});

test("two events at once and a restart in the middle store one case", () => {
  const w = world(); w.check(1, "answered", "read");
  onPullClosed(w.sql, { repo: "o/pub", pr: 1, merged: false, now: T0 });
  onPullClosed(w.sql, { repo: "o/pub", pr: 1, merged: false, now: T0 + 5 }); // the same webhook delivered twice
  assert.equal(rowsOf(w.d).length, 1);
  assert.match(shadowReport(w.sql), /1 cases, 1 agreed/);
});

test("old rows are dropped past the limit and odd names are plain", () => {
  const w = world();
  for (let i = 1; i <= 2003; i++) { w.check(i, "answered", "none", "o/\u202epub\n"); }
  for (let i = 1; i <= 2003; i++) onPullClosed(w.sql, { repo: "o/\u202epub\n", pr: i, merged: true, now: T0 + i });
  assert.equal(rowsOf(w.d).length, 2000);
  assert.ok(shadowReport(w.sql).length < 2000);
  assert.doesNotMatch(shadowReport(w.sql), /\u202e/);
});

test("the report is at most twelve lines even with many helpers", () => {
  const w = world(); w.check(1, "answered", "none"); onPullClosed(w.sql, { repo: "o/pub", pr: 1, merged: false, now: T0 });
  for (let i = 0; i < 9; i++) w.d.exec(`INSERT INTO shadow_events VALUES ('h${i}', 'o/p', ${i + 10}, 'clean', 'closed', ${T0}, 1)`);
  const lines = shadowReport(w.sql).split("\n");
  assert.equal(lines.length, 12);
  assert.match(lines[11]!, /more lines/);
});

test("the tool-call cap counts per card, stops at the limit, says what it counts, and refuses unreadable", () => {
  const w = world();
  assert.equal(spendCall(w.sql, "card-a", 2).allowed, true);
  assert.equal(spendCall(w.sql, "card-a", 2).text, "2 of 2 tool calls used here today");
  const stop = spendCall(w.sql, "card-a", 2);
  assert.equal(stop.allowed, false);
  assert.match(stop.text, /only the calls Harbor makes itself/);
  assert.equal(spendCall(w.sql, "card-b", 2).allowed, true, "another card has its own count");
  assert.equal(spendCall(w.sql, "card-a", 2).calls, 2, "a refused call is not counted");
  for (const c of ["", null, 5]) assert.equal(spendCall(w.sql, c, 2).why, "unreadable");
  assert.equal(spendCall({ exec: () => { throw new Error("x"); } }, "c", 2).why, "unreadable");
  assert.equal(spendCall(w.sql, "c", 0).why, "at-limit");
});

test("the command is exact", () => {
  assert.equal(shadowIntent("Shadow report"), true);
  assert.equal(shadowIntent("shadow report!"), true);
  assert.equal(shadowIntent("shadow report please"), false);
});

test("review: a long thread is never shut for good, and an answer about older code is no answer", () => {
  const db = new DatabaseSync(":memory:"), sql: SqlLike = { exec: (q, ...a) => { const s = db.prepare(q); return { toArray: () => s.all(...(a as never[])) as Record<string, unknown>[], ...(/^\s*SELECT/i.test(q) ? {} : (s.run(...(a as never[])), {})) }; } };
  const noon = Date.UTC(2026, 11, 31, 12), next = Date.UTC(2027, 0, 1);
  assert.equal(spendCall(sql, "t", 1, noon).allowed, true); assert.match(spendCall(sql, "t", 1, next - 1).text, /starts again at midnight UTC/); assert.equal(spendCall(sql, "t", 1, next).allowed, true);
  assert.equal(db.prepare("SELECT count(*) AS n FROM shadow_calls").get()!.n, 1, "yesterday's rows are gone"); assert.equal(spendCall(sql, "t", 1, NaN).why, "unreadable");
  db.exec("CREATE TABLE cross_checks (repo TEXT, pr INTEGER, round INTEGER, state TEXT, head TEXT, note TEXT)"); db.exec("INSERT INTO cross_checks VALUES ('o/r', 1, 1, 'answered', 'aaa', 'none'), ('o/r', 2, 1, 'answered', 'aaa', 'none')");
  assert.equal(onPullClosed(sql, { repo: "o/r", pr: 1, merged: false, now: noon, head: "bbb" }), "stored: no answer yet"); assert.equal(onPullClosed(sql, { repo: "o/r", pr: 2, merged: false, now: noon, head: "aaa" }), "stored");
});
