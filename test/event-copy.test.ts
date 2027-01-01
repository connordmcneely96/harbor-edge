// Runway 164, part 2: a clean copy of an event Harbor failed on.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MAX_BYTES, MAX_COPIES, cleanFault, countCopies, countSay, fetchCopy, keepEvent, listCopies, scrub } from "../src/event-copy.ts";
import { deadLetterCommand } from "../src/dead-letter.ts";
import { scrub as scriptScrub } from "../scripts/replay-event.mjs";

const db = () => { const d = new DatabaseSync(":memory:"); return { exec: (q: string, ...b: unknown[]) => { const st = d.prepare(q); const rows = /^\s*(SELECT|.*RETURNING)/is.test(q) ? (st.all(...(b as never[])) as Record<string, unknown>[]) : (st.run(...(b as never[])), []); return { toArray: () => rows }; }, d }; };
const T = "ghp_" + "abcdefghijklmnop1234567890", NOW = 1_800_000_000_000;
const pub = (extra: object = {}) => ({ action: "opened", repository: { full_name: "o/r", private: false }, a: { b: { c: [{ access_token: T, note: "mail dev@example.com" }] } }, ...extra });

test("proof: a token in a nested field is gone from the copy, and the script reads it", () => {
  const sql = db();
  assert.equal(keepEvent(sql, { kind: "pull_request", payload: pub(), fault: "boom", now: NOW }), "kept");
  const out = fetchCopy(sql, 1, NOW);
  assert.ok(!out.includes(T) && !out.includes("dev@example.com") && out.includes("[removed]"), out);
  const body = JSON.parse(/```json\n([\s\S]*)\n```/.exec(out)![1]!);
  assert.equal(body.a.b.c[0].access_token, "[removed]");
  assert.deepEqual(scriptScrub(body).event, body); // the script accepts it as already clean
});
test("one cleaner: the script and the Worker give the same answer on the same cases", () => {
  for (const c of [pub(), { x: "Bearer abc.def.ghi", "set-cookie": "a=b", accessToken: "x" }, [], "", null, { n: 1 }]) assert.deepEqual(scriptScrub(c), scrub(c));
  assert.equal(scrub({ a: { b: { token: "t" } } }).removed, 1);
});
test("proof: a private repo (or one that can't be told) keeps kind, time, size and fault, never the body", () => {
  const sql = db();
  keepEvent(sql, { kind: "push", payload: { repository: { private: true }, secretWords: "PRIVATEWORDS" }, fault: "boom", now: NOW });
  keepEvent(sql, { kind: "push", payload: { secretWords: "NOREPO" }, fault: "boom", now: NOW });
  const all = listCopies(sql, NOW) + fetchCopy(sql, 1, NOW) + fetchCopy(sql, 2, NOW);
  assert.ok(!all.includes("PRIVATEWORDS") && !all.includes("NOREPO"));
  assert.match(fetchCopy(sql, 1, NOW), /no body/);
});
test("proof: the 21st pushes out the oldest; 7 days and 100 KB are the limits", () => {
  const sql = db();
  for (let i = 0; i < MAX_COPIES + 1; i++) keepEvent(sql, { kind: "k", payload: pub({ i }), fault: "f", now: NOW + i });
  assert.equal(countCopies(sql, NOW + 21), MAX_COPIES);
  assert.match(fetchCopy(sql, 1, NOW + 21), /not on record/);
  assert.match(fetchCopy(sql, 21, NOW + 21), /#21 ·/);
  const week = 7 * 86_400_000;
  assert.equal(countCopies(sql, NOW + 1 + week), MAX_COPIES); // the oldest kept one is exactly 7 days old: still kept
  assert.equal(countCopies(sql, NOW + 2 + week), MAX_COPIES - 1); // a moment past 7 days: gone
  assert.equal(countCopies(sql, NOW + 21 + week), 0);
  const big = db();
  assert.equal(keepEvent(big, { kind: "k", payload: pub({ pad: "x".repeat(MAX_BYTES) }), fault: "f", now: NOW }), "kept");
  assert.match(fetchCopy(big, 1, NOW), /too big to keep \(\d+ bytes\)/);
  assert.match(listCopies(big, NOW), /too big to keep/);
});
test("the same event failing five times is one copy with a count", () => {
  const sql = db();
  const r = [1, 2, 3, 4, 5].map((i) => keepEvent(sql, { kind: "k", payload: pub(), fault: "boom", now: NOW + i }));
  assert.deepEqual(r, ["kept", "counted", "counted", "counted", "counted"]);
  assert.equal(countCopies(sql, NOW + 9), 1);
  assert.match(listCopies(sql, NOW + 9), /×5/);
  keepEvent(sql, { kind: "k", payload: pub(), fault: "other fault", now: NOW + 10 });
  assert.equal(countCopies(sql, NOW + 11), 2);
});
test("proof: a full disk, a broken clock, or a cleaner that fails changes nothing for the work", () => {
  const broken = { exec: () => { throw new Error("database or disk is full"); } };
  assert.equal(keepEvent(broken, { kind: "k", payload: pub(), fault: "f", now: NOW }), "not kept");
  const sql = db();
  assert.equal(keepEvent(sql, { kind: "k", payload: pub(), fault: "f", now: NaN }), "not kept");
  const bad = pub(); (bad as Record<string, unknown>).big = 10n; // JSON.stringify throws on a BigInt
  assert.equal(keepEvent(sql, { kind: "k", payload: bad, fault: "f", now: NOW }), "not kept");
  const loop: Record<string, unknown> = { repository: { private: false } }; loop.me = loop;
  assert.equal(keepEvent(sql, { kind: "k", payload: loop, fault: "f", now: NOW }), "not kept");
  assert.equal(countCopies(sql, NOW), 0);
  assert.equal(countCopies(broken, NOW), null); // could not read is not 0
});
test("break cases: empty input, odd names, a fault with a key in it", () => {
  const sql = db();
  assert.equal(keepEvent(sql, { kind: undefined, payload: {}, fault: undefined, now: NOW }), "kept"); // {} has no repo: private
  assert.equal(keepEvent(sql, { kind: "x\u0000<b>\n'; DROP TABLE event_copies;--", payload: pub(), fault: `fail ${T}`, now: NOW }), "kept");
  const list = listCopies(sql, NOW);
  assert.ok(!list.includes(T) && !list.includes("<b>") && !list.includes("\u0000"));
  assert.match(list, /not on record/);
  assert.equal(countCopies(sql, NOW), 2);
  assert.equal(cleanFault(T + " dev@example.com"), "[removed] [removed]");
});
test("three answers stay three: none kept, not on record, could not read", () => {
  const sql = db();
  assert.equal(listCopies(sql, NOW), "No failed events are kept.");
  assert.match(fetchCopy(sql, 9, NOW), /not on record/);
  assert.match(listCopies({ exec: () => { throw new Error("x"); } }, NOW), /Could not read/);
  assert.match(countSay(sql, NOW), /^No failed events are kept/);
  assert.match(countSay({ exec: () => { throw new Error("x"); } }, NOW), /Could not read/);
});
test("the command words", () => {
  assert.deepEqual(deadLetterCommand("failed events"), { op: "events" });
  assert.deepEqual(deadLetterCommand("`Failed event #12.`"), { op: "event", id: 12 });
  assert.equal(deadLetterCommand("failed event 1234567"), null);
  assert.deepEqual(deadLetterCommand("set aside"), { op: "list" });
});

test("the agent passes on who asked, or nobody could ever see the list (review)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8");
  assert.match(src, /intake\.deadLetters\(dl, [^\n]*, spaceId, inv\.trigger\.authorId\)/);
});
