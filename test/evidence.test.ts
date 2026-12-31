// Runway 201: evidence is ranked, and work stops when it stops helping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rankEvidence, evidenceLine, decideStop, newFactCounts, inAllowed, safeLink, type Round } from "../src/evidence.ts";

const A = ["src/evidence.ts", "test/"];
const run = (name: string, status: "pass" | "fail", at: number, check: "test" | "types" = "test") => ({ kind: "run" as const, name, check, status, at, ref: "https://example.com/run/1" });
const dry: Round = { facts: [] };
const commit = (sha: string): Round => ({ facts: [{ kind: "commit", sha }] });
const stop = (rounds: Round[], o: Partial<{ maxRounds: number; spent: number; budget: number }> = {}) => decideStop({ rounds, maxRounds: 10, spent: 0, budget: 100, ...o });

test("saying 'fully tested' with no run on record ranks lowest", () => {
  assert.equal(rankEvidence([{ kind: "message", text: "fully tested" }], { allowed: A }).rank, "none");
  assert.equal(rankEvidence([], { allowed: A }).rank, "none");
  assert.equal(rankEvidence(null as any).rank, "none");
});
test("red then green ranks top, with its link", () => {
  const e = rankEvidence([run("t", "pass", 2), run("t", "fail", 1)], { allowed: A });
  assert.equal(e.rank, "red-green");
  assert.match(evidenceLine(e), /^Evidence: red-green \(4\/4\).*https:\/\/example\.com\/run\/1\.$/);
});
test("green then red, or red and green at the same instant, is not red-green", () => {
  assert.notEqual(rankEvidence([run("t", "pass", 1), run("t", "fail", 2)]).rank, "red-green");
  assert.notEqual(rankEvidence([run("t", "pass", 5), run("t", "fail", 5)]).rank, "red-green");
});
test("tests, types and a change inside allowed files = verified; outside = not", () => {
  const ok = [run("a", "pass", 1), run("tsc", "pass", 1, "types"), { kind: "diff", files: ["src/evidence.ts", "test/evidence.test.ts"] }];
  assert.equal(rankEvidence(ok, { allowed: A }).rank, "verified");
  assert.equal(rankEvidence([...ok, { kind: "diff", files: [".github/workflows/x.yml"] }], { allowed: A }).rank, "none");
  assert.equal(rankEvidence([run("a", "pass", 1), run("tsc", "pass", 1, "types"), { kind: "diff", files: ["test/../.github/x"] }], { allowed: A }).rank, "none");
  assert.equal(rankEvidence([run("a", "pass", 1), { kind: "diff", files: ["src/evidence.ts"] }], { allowed: A }).rank, "none");
});
test("review counts only from another agent that approves; no errors is next; a failing run blocks it", () => {
  assert.equal(rankEvidence([{ kind: "review", reviewer: "Gemini", author: "gemini", verdict: "approve" }]).rank, "none");
  assert.equal(rankEvidence([{ kind: "review", reviewer: "Gemini", author: "claude", verdict: "approve" }]).rank, "reviewed");
  assert.equal(rankEvidence([{ kind: "review", reviewer: "Gemini", author: "claude", verdict: "changes" }]).rank, "none");
  assert.equal(rankEvidence([{ kind: "log", errors: 0 }]).rank, "no-errors");
  assert.equal(rankEvidence([{ kind: "log", errors: 0 }, run("t", "fail", 1)]).rank, "none");
});
test("odd names and links cannot inject into the line", () => {
  const e = rankEvidence([run("@everyone [x](http://e.vil) `a`\n#1", "fail", 1), run("@everyone [x](http://e.vil) `a`\n#1", "pass", 2)]);
  const l = evidenceLine({ ...e, ref: "javascript:alert(1)" });
  assert.ok(!/[@\[\]`\n]/.test(l) && !l.includes("javascript"));
  assert.equal(safeLink("http://x.test"), "");
  assert.equal(safeLink("https://x.test/a b"), "");
  assert.equal(inAllowed("test/é ü.ts", A), true);
  assert.equal(inAllowed("", A), false);
});
test("malformed records are ignored", () => {
  assert.equal(rankEvidence([null, 3, "x", { kind: "run" }, { kind: "run", name: "t", status: "pass", at: NaN }]).rank, "none");
});

test("two dry rounds stop; three rounds with one new commit do not", () => {
  assert.deepEqual([stop([dry, dry]).stop, stop([dry, dry]).reason, stop([dry, dry]).next], [true, "no-news", "person"]);
  assert.equal(stop([dry, commit("abc1234"), dry]).stop, false);
  assert.equal(stop([commit("abc1234"), dry, dry]).reason, "no-news");
  assert.equal(stop([dry]).stop, false);
  assert.equal(stop([]).stop, false);
});
test("a longer message, a repeat commit, or a finding with no repro is not news", () => {
  assert.deepEqual(newFactCounts([commit("abc1234"), commit("ABC1234"), { facts: [{ kind: "finding", id: "f1", repro: "" }, { kind: "commit", sha: "nope" }] }]), [1, 0, 0]);
  assert.deepEqual(newFactCounts([{ facts: [{ kind: "finding", id: "f1", repro: "npm test" }] }, { facts: [{ kind: "finding", id: "f1", repro: "npm test again" }] }]), [1, 0]);
  assert.equal(stop([commit("abc1234"), commit("abc1234"), { facts: [{ kind: "message", text: "a much longer message" } as any] }]).reason, "no-news");
});
test("a changed check is news; the same state again is not; flipping back is", () => {
  const c = (state: string): Round => ({ facts: [{ kind: "check", name: "Test", state }] });
  assert.deepEqual(newFactCounts([c("fail"), c("FAIL"), c("pass"), c("fail")]), [1, 0, 1, 1]);
});
test("two facts in one round count once as a round, and a commit by short or long sha is one fact", () => {
  assert.deepEqual(newFactCounts([{ facts: [{ kind: "commit", sha: "abc1234" }, { kind: "commit", sha: "abc1234ffffffffffffffffffffffffffffffff" }] }]), [1]);
});
test("budget reached exactly stops; one under does not; bad numbers stop", () => {
  assert.equal(stop([commit("abc1234")], { spent: 100, budget: 100 }).reason, "budget");
  assert.equal(stop([commit("abc1234")], { spent: 99.99, budget: 100 }).stop, false);
  assert.equal(stop([], { spent: NaN }).reason, "budget");
  assert.equal(stop([], { budget: undefined as any }).reason, "budget");
  assert.equal(stop([], { spent: -1 }).reason, "budget");
});
test("round limit stops at the limit, not after; budget wins a tie", () => {
  const r = [commit("aaaaaaa"), commit("bbbbbbb"), commit("ccccccc")];
  assert.equal(stop(r, { maxRounds: 3 }).reason, "round-limit");
  assert.equal(stop(r, { maxRounds: 4 }).stop, false);
  assert.equal(stop(r, { maxRounds: 0 }).reason, "round-limit");
  assert.equal(stop([dry, dry], { maxRounds: 2, spent: 5, budget: 5 }).reason, "budget");
});
test("a restart replays the history to the same answer", () => {
  const h = [commit("abc1234"), dry, dry];
  assert.deepEqual(stop(h), stop(JSON.parse(JSON.stringify(h))));
});

test("a check failing now beats everything else on record", () => {
  const run = (name: string, status: "pass" | "fail", at: number) => ({ kind: "run" as const, name, check: "test" as const, status, at });
  const e = rankEvidence([run("a", "fail", 1), run("a", "pass", 2), run("b", "fail", 3), { kind: "review", reviewer: "grok", author: "claude", verdict: "approve" }]);
  assert.equal(e.rank, "none"); assert.match(e.basis, /failing/);
});
