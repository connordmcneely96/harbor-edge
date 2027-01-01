// Runway 161 (part 1): tests for self-approval checks, blastRadius, and replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TTL_MS,
  MAX_REPLAY_LINES,
  blastRadius,
  countsAsYes,
  replay,
  whoAnswered,
  type ApprovalRequest,
} from "../src/self-approval.ts";

const PEOPLE = [
  { id: "connor", name: "Connor McNeely", isAgent: false },
  { id: "claude", name: "Claude", isAgent: true },
  { id: "gemini", name: "Gemini Agent", isAgent: true },
];

const REQ_A: ApprovalRequest = { id: "req-A", asker: "gemini", askedAt: 1000, what: "deploy worker" };

test("agent using a person's name through its own connection is refused", () => {
  const ans = {
    id: "ans-1", requestId: "req-A", sender: "connor", channel: "connection" as const,
    connectionOwner: "gemini", answeredAt: 2000, yes: true,
  };
  assert.equal(whoAnswered(REQ_A, ans, PEOPLE), "the asking agent");
  const verdict = countsAsYes(REQ_A, ans, PEOPLE);
  assert.equal(verdict.counts, false);
  assert.match(verdict.reason, /connection/i);
});

test("another agent answering through a connection is not a person", () => {
  const ans = {
    id: "ans-2", requestId: "req-A", sender: "connor", channel: "connection" as const,
    connectionOwner: "claude", answeredAt: 2000, yes: true,
  };
  assert.equal(whoAnswered(REQ_A, ans, PEOPLE), "another agent");
  assert.equal(countsAsYes(REQ_A, ans, PEOPLE).counts, false);
});

test("yes to request A does not open request B", () => {
  const reqB: ApprovalRequest = { id: "req-B", asker: "gemini", askedAt: 1000, what: "merge PR" };
  const ansA = {
    id: "ans-3", requestId: "req-A", sender: "connor", channel: "tap" as const, answeredAt: 2000, yes: true,
  };
  const verdict = countsAsYes(reqB, ansA, PEOPLE);
  assert.equal(verdict.counts, false);
  assert.match(verdict.reason, /different request/i);
});

test("yes older than or equal to the request is refused", () => {
  const older = {
    id: "ans-old", requestId: "req-A", sender: "connor", channel: "tap" as const, answeredAt: 999, yes: true,
  };
  const same = { ...older, id: "ans-same", answeredAt: 1000 };
  assert.equal(countsAsYes(REQ_A, older, PEOPLE).counts, false);
  assert.equal(countsAsYes(REQ_A, same, PEOPLE).counts, false);
});

test("clock at exact expiry boundary is refused; 1ms before is accepted", () => {
  const atEdge = {
    id: "ans-edge", requestId: "req-A", sender: "connor", channel: "message" as const,
    answeredAt: REQ_A.askedAt + DEFAULT_TTL_MS, yes: true,
  };
  const beforeEdge = { ...atEdge, id: "ans-ok", answeredAt: REQ_A.askedAt + DEFAULT_TTL_MS - 1 };
  assert.equal(countsAsYes(REQ_A, atEdge, PEOPLE).counts, false);
  assert.equal(countsAsYes(REQ_A, beforeEdge, PEOPLE).counts, true);
});

test("blastRadius uses 'not known' for unknown reach, never 'none'", () => {
  const r = blastRadius("frobnicate");
  for (const v of Object.values(r)) {
    assert.equal(v, "not known");
    assert.notEqual(v, "none");
  }
  const m = blastRadius("merge");
  assert.equal(m.spaces, "not known");
  assert.equal(m.money, "not known");
});

test("replay puts action before its yes first and caps at 12 lines", () => {
  const lines = replay([
    { at: 100, kind: "request", requestId: "req-A", label: "ask deploy", actor: "gemini" },
    { at: 200, kind: "action", requestId: "req-A", label: "deployed early", actor: "gemini" },
    { at: 300, kind: "answer", requestId: "req-A", label: "yes", actor: "connor", yes: true, person: true },
  ]);
  assert.match(lines[0], /^\[BEFORE YES\]/);
  assert.match(lines[0], /deployed early/);

  const many = Array.from({ length: 20 }, (_, i) => ({ at: i * 10, kind: "other", label: `event-${i}` }));
  const capped = replay(many);
  assert.equal(capped.length, MAX_REPLAY_LINES);
});

test("empty, invalid, restart, and odd-character inputs fail closed", () => {
  assert.deepEqual(replay([]), ["nothing found"]);
  assert.deepEqual(replay(null), ["could not read events"]);
  assert.equal(
    whoAnswered(
      { ...REQ_A, asker: "ge​mini" },
      { id: "a", requestId: "req-A", sender: "ｇｅｍｉｎｉ", channel: "tap", answeredAt: 2000, yes: true },
      PEOPLE,
    ),
    "the asking agent",
  );
  assert.equal(
    countsAsYes(
      REQ_A,
      { id: "a", requestId: "req-A", sender: "connor", channel: "tap", answeredAt: Number.NaN, yes: true },
      PEOPLE,
    ).counts,
    false,
  );
  const withRestart = replay([
    { at: 100, kind: "request", requestId: "req-A", label: "ask" },
    { at: 150, kind: "restart", requestId: "req-A", label: "worker restarted" },
    { at: 200, kind: "action", requestId: "req-A", label: "ran without yes" },
  ]);
  assert.match(withRestart[0], /^\[NO YES ON RECORD\]/);
});

test("review: a person's name typed by someone else is not that person", () => {
  const typed = { id: "a", requestId: "req-A", sender: "Connor McNeely", channel: "message" as const, answeredAt: 2000, yes: true };
  assert.equal(whoAnswered(REQ_A, typed, PEOPLE), "could not tell"); assert.equal(countsAsYes(REQ_A, typed, PEOPLE).counts, false);
  assert.equal(countsAsYes(REQ_A, { ...typed, sender: "connor" }, PEOPLE).counts, true);
});

test("review: an agent's own yes does not clear the action that follows it", () => {
  const ev = (person: boolean) => [{ at: 1, kind: "request", requestId: "r", label: "ask" }, { at: 2, kind: "answer", requestId: "r", label: "yes", actor: "gemini", yes: true, person }, { at: 3, kind: "action", requestId: "r", label: "deployed" }];
  assert.match(replay(ev(false))[0], /^\[NO YES ON RECORD\] 3 action/); assert.match(replay(ev(true))[0], /^1 request/);
});
