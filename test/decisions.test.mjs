// T17 · one decision queue: the pure list and its command word (src/agent.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decides, renderDecisions, repoCommand } from "../src/agent.ts";

const NOW = 10 * 3_600_000;
const rows = [
  { kind: "spec", id: "H-AAAAAA", title: "Spec one", since: 1, repo: "harbor-edge", lane: "engine" },
  { kind: "card", id: "H-BBBBBB", title: "Card two", since: NOW - 3_600_000, repo: "harbor-edge", lane: null },
  { kind: "review", id: "H-CCCCCC", title: "Built three", since: null, repo: "harbor-edge", lane: null, pr: "https://github.com/o/r/pull/9" },
];

test("specs, cards and reviews show in one list, each with its own words", () => {
  const t = renderDecisions(rows, NOW);
  assert.match(t, /3 waiting for you/);
  assert.match(t, /`H-AAAAAA`.*· 9h → `approve H-AAAAAA` · `revise H-AAAAAA: …` · `skip H-AAAAAA`/);
  assert.match(t, /`H-BBBBBB`.*· 1h → `approve H-BBBBBB` · `skip H-BBBBBB`/);
  assert.match(t, /`H-CCCCCC`.* → https:\/\/github.com\/o\/r\/pull\/9/);
});

test("an empty queue says so", () => assert.match(renderDecisions([], NOW), /Nothing is waiting/));

test("the words that open the list; approve by ID is unchanged", () => {
  for (const w of ["decisions", "queue", "what's waiting?", "decision queue"]) assert.deepEqual(repoCommand(w), { kind: "decisions" });
  assert.deepEqual(repoCommand("approve H-AAAAAA"), { kind: "approve", id: "H-AAAAAA" });
});

test("what only a person may say: approving, skipping, choosing a repo, starting work", () => {
  for (const w of ["approve H-AAAAAA", "skip H-AAAAAA", "target H-AAAAAA harbor-edge", "connect sprints", "build this in harbor-edge", "approve both", "skip this", "resume", "run intake", "reassign idea:1:code grok"]) assert.equal(decides("chat", w), true, w);
  for (const w of ["decisions", "status", "pause", "repos", "trace H-AAAAAA", "revise: shorter", "what does the hub do?"]) assert.equal(decides("chat", w), false, w);
  for (const a of ["build", "skip", "run", "resume"]) assert.equal(decides(a, ""), true, a);
  for (const a of ["status", "pause", "repos"]) assert.equal(decides(a, ""), false, a);
});
