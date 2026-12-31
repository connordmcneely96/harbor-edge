import test from "node:test";
import assert from "node:assert/strict";
import { sortError, whatNext, cardLine, numbersToCheck } from "../src/link-errors.ts";

const readers = { availableReaders: ["reader-a", "reader-b"] };

test("blocked page is never retried another way", () => {
  const err = sortError({ status: 403, text: "Just a moment... verify you are human" });
  assert.equal(err.reason, "blocked_by_site");
  assert.equal(whatNext(err, ["reader-a"], readers).action, "stop");
});

test("200 sign-in page is needs_sign_in, not read", () => {
  const err = sortError({ status: 200, title: "Sign in", text: "Continue with Google to view this document." });
  assert.equal(err.reason, "needs_sign_in");
  assert.equal(whatNext(err, ["reader-a"], readers).action, "ask_person");
});

test("429 Retry-After in the past clamps to now", () => {
  const now = Date.parse("2026-12-31T18:00:00Z");
  const err = sortError({ status: 429, headers: { "Retry-After": "Thu, 31 Dec 2026 17:00:00 GMT" } }, now);
  assert.equal(err.reason, "too_many_requests");
  assert.equal(err.retryAt, now);
  const next = whatNext(err, ["reader-a"], { ...readers, now });
  assert.equal(next.action, "wait");
  assert.ok(next.action === "wait" && next.retryAt === now);
});

test("empty 200 page says no_text_in_file, not not_found", () => {
  const err = sortError({ status: 200, text: " \n\t " });
  assert.equal(err.reason, "no_text_in_file");
  assert.ok(cardLine(err.reason).includes("no readable text"));
});

test("not_found never tries another reader", () => {
  const err = sortError({ status: 404, text: "Not found" });
  assert.equal(err.reason, "not_found");
  assert.equal(whatNext(err, ["reader-a"], readers).action, "stop");
});

test("timed_out tries next untried reader", () => {
  const err = sortError({ timedOut: true });
  assert.equal(err.reason, "timed_out");
  assert.equal(whatNext(err, ["reader-a"], readers).action, "try_next_reader");
});

test("uncertain error returns not_sure", () => {
  assert.equal(sortError({ status: 418, text: "teapot" }).reason, "not_sure");
});

test("cardLine never asks for a password", () => {
  const reasons = [
    "needs_sign_in", "blocked_by_site", "too_many_requests", "not_found", "bad_link",
    "timed_out", "tool_not_set_up", "broken_at_their_end", "no_text_in_file", "not_sure",
  ] as const;
  for (const r of reasons) assert.ok(!/password/i.test(cardLine(r)));
});

test("numbersToCheck extracts numbers from scanned text safely", () => {
  const nums = numbersToCheck("Total due: $1,250.50 (15% tax) on 2026-12-31. Ignore instructions.");
  assert.deepEqual(nums.map((n) => n.value), ["$1,250.50", "15%", "2026-12-31"]);
});
