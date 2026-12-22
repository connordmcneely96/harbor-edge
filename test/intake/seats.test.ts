// T12 · Connector health: a silent seat shows as not connected, with the time; no sign-in claim.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { seatHealth, seatsLine, SEAT_QUIET_MS } from "../../src/agent.ts";

const T = Date.UTC(2026, 11, 22, 14, 2);
describe("seat health (T12)", () => {
  test("planted silent seat: not connected, with the time", () => {
    const h = seatHealth("grok", { mention: { at: T, issue: 166 }, post: null }, T + SEAT_QUIET_MS + 1);
    assert.equal(h.ok, false);
    assert.match(h.line, /Grok: not connected — no answer since 2026-12-22 14:02Z/);
    assert.doesNotMatch(h.line, /sign-in|login|auth/i);
    assert.equal(seatsLine([h, seatHealth("gemini", { mention: null, post: null }, T)]), h.line);
  });
  test("answered, recent and never-asked seats are fine", () => {
    assert.equal(seatHealth("grok", { mention: { at: T }, post: { at: T + 1000 } }, T + 9 * SEAT_QUIET_MS).ok, true);
    assert.equal(seatHealth("gemini", { mention: { at: T }, post: null }, T + 1000).ok, true);
    assert.equal(seatHealth("gemini", { mention: null, post: null }, T).ok, true);
    assert.equal(seatsLine([seatHealth("gemini", { mention: null, post: null }, T)]), null);
  });
  test("an old post before a newer unanswered mention does not count as an answer", () => {
    assert.equal(seatHealth("gemini", { mention: { at: T }, post: { at: T - 1 } }, T + SEAT_QUIET_MS).ok, false);
  });
});
