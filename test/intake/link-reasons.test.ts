import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MAX_RETRIES, dueRetries, fetchFault, markRetried, nextRetryAt, pageFault, reasonsLine, recordReason, sortError, whatNext, type SqlLike } from "../../src/link-errors.ts";

const NOW = Date.parse("2026-12-31T12:00:00Z");
function db(): SqlLike {
  const d = new DatabaseSync(":memory:");
  return { exec: (q, ...b) => { const st = d.prepare(q); return /^\s*select/i.test(q) ? { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] } : (st.run(...(b as never[])), { toArray: () => [] }); } };
}
const rate = (s: string) => sortError({ ...pageFault({ status: 429, headers: new Headers({ "Retry-After": s }) }, "", ""), url: "https://a.example/p" }, NOW);
const rec = (sql: SqlLike, sorted = rate("60"), extra = {}) => recordReason(sql, { key: "url:https://a.example/p", url: "https://a.example/p", sorted, now: NOW, ...extra });

test("200 'sign in' page is not content: sign-in, asks a person, never retried", () => {
  const s = sortError({ ...pageFault({ status: 200, headers: new Headers() }, "Sign in", "Continue with Google"), url: "https://a.example" }, NOW);
  assert.equal(s.reason, "needs_sign_in");
  const sql = db();
  assert.equal(rec(sql, s).retryAt, null);
  assert.equal(dueRetries(sql, NOW + 1e12).length, 0);
});

test("a wait of a year asks a person, and is not waited for", () => {
  const s = rate("31536000");
  assert.equal(whatNext(s, [], { now: NOW }).action, "ask_person");
  const sql = db();
  const r = rec(sql, s);
  assert.equal(r.retryAt, null);
  assert.match(r.line ?? "", /person/);
  assert.equal(nextRetryAt(sql), null);
});

test("a wait of exactly a day is waited for; a second over is not", () => {
  assert.equal(whatNext(rate("86400"), [], { now: NOW }).action, "wait");
  assert.equal(whatNext(rate("86401"), [], { now: NOW }).action, "ask_person");
});

test("one link saved twice is one row and tried once", () => {
  const sql = db();
  rec(sql); rec(sql);
  assert.equal(dueRetries(sql, NOW + 60_000).length, 1);
  assert.ok(markRetried(sql, "url:https://a.example/p"));
  assert.equal(dueRetries(sql, NOW + 60_000).length, 0); // two events at once: the second finds nothing due
  assert.ok(markRetried(sql, "url:https://a.example/p")); // a repeated mark does not count a second try
  assert.equal(Number((sql.exec("SELECT tries FROM link_reasons").toArray()[0] as { tries: number }).tries), 1);
});

test("at most three retries, across a restart (the record is in SQL, not memory)", () => {
  const sql = db();
  let line: string | null = "";
  for (let i = 0; i < MAX_RETRIES; i += 1) {
    const r = rec(sql);
    assert.notEqual(r.retryAt, null, `retry ${i + 1}`);
    assert.equal(dueRetries(sql, NOW + 60_000).length, 1);
    markRetried(sql, "url:https://a.example/p");
  }
  const last = rec(sql); line = last.line;
  assert.equal(last.retryAt, null);
  assert.match(line ?? "", /stopped/);
  assert.equal(dueRetries(sql, NOW + 1e12).length, 0);
});

test("a failed retry stays quiet until the last one; the first says when", () => {
  const sql = db();
  assert.match(rec(sql).line ?? "", /read it again in about 1 minute/);
  markRetried(sql, "url:https://a.example/p");
  assert.equal(rec(sql).line, null);
});

test("their server failing is tried again at whatNext's time", () => {
  const s = sortError({ ...pageFault({ status: 503, headers: null }, "", "down"), url: "https://a.example" }, NOW);
  assert.equal(s.reason, "broken_at_their_end");
  const n = whatNext(s, [], { now: NOW });
  assert.equal(n.action, "wait");
  const sql = db();
  assert.equal(rec(sql, s).retryAt, n.action === "wait" ? n.retryAt : -1);
});

test("blocked, sign-in and not found are never retried", () => {
  for (const [status, text] of [[403, "Just a moment... verify you are human"], [404, ""], [401, ""]] as const) {
    const sql = db();
    assert.equal(rec(sql, sortError({ status, text, url: "https://a.example" }, NOW)).retryAt, null, String(status));
  }
});

test("the clock at the edge: due at the very moment, not a millisecond before", () => {
  const sql = db();
  rec(sql);
  assert.equal(dueRetries(sql, NOW + 59_999).length, 0);
  assert.equal(dueRetries(sql, NOW + 60_000).length, 1);
  assert.equal(nextRetryAt(sql), NOW + 60_000);
});

test("the reader failing itself is tool not set up, not not found", () => {
  assert.equal(sortError({ toolNotSetUp: true, url: "https://a.example" }, NOW).reason, "tool_not_set_up");
  assert.equal(sortError({ errorCode: "ENOENT", url: "https://a.example" }, NOW).reason, "tool_not_set_up");
  assert.equal(sortError(fetchFault(new TypeError("fetch failed")), NOW).reason, "not_sure"); // no reason known: never guessed
});

test("the status line: none on record, counts of 7 days, old ones left out, a broken table says so", () => {
  const sql = db();
  assert.match(reasonsLine(sql, NOW), /none on record/);
  rec(sql);
  recordReason(sql, { key: "old", url: "https://b.example", sorted: sortError({ status: 404, url: "https://b.example" }, NOW), now: NOW - 8 * 86_400_000 });
  recordReason(sql, { key: "odd ' \" 名前 🙂", url: "https://c.example/名前", sorted: sortError({ status: 401, url: "https://c.example" }, NOW), now: NOW });
  const line = reasonsLine(sql, NOW);
  assert.match(line, /1 too many requests/); assert.match(line, /1 sign-in/); assert.doesNotMatch(line, /not found/);
  assert.match(reasonsLine({ exec() { throw new Error("down"); } }, NOW), /could not read/);
});

test("empty and odd input never throws", () => {
  const sql = db();
  assert.doesNotThrow(() => recordReason(sql, { key: "", url: "", sorted: sortError(null, NOW), now: NOW }));
  assert.doesNotThrow(() => pageFault({ status: 200 }, "", ""));
  assert.deepEqual(fetchFault(undefined), {});
  assert.deepEqual(dueRetries({ exec() { throw new Error("down"); } }, NOW), []);
});

test("a private save keeps its space, and the status line names no link", () => {
  const sql = db();
  rec(sql, rate("60"), { private: true, spaceId: "space-1", by: "m1" });
  const [d] = dueRetries(sql, NOW + 60_000);
  assert.deepEqual([d!.private, d!.spaceId], [true, "space-1"]);
  assert.doesNotMatch(reasonsLine(sql, NOW), /a\.example/);
});

test("review: a link saved again days later gets its tries back; a day-long wait doesn't", () => {
  const sql = db(), at = (now: number) => recordReason(sql, { key: "k", url: "https://a.example/p", sorted: sortError({ status: 503, url: "https://a.example/p" }, now), now });
  for (let i = 0; i < MAX_RETRIES; i += 1) { assert.notEqual(at(NOW + i * 86_400_000).retryAt, null); markRetried(sql, "k"); }
  assert.equal(at(NOW + 3 * 86_400_000).retryAt, null);
  assert.notEqual(at(NOW + 7 * 86_400_000).retryAt, null);
});
