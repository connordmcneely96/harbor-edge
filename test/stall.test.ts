// T13 · stall alerts and the needs-human card (src/stall.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { issuesWithPull, needsHumanAlert, needsHumanCard, stallAlert, stallKey, stalledBuilds } from "../src/stall.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const issue = (n: number, labels: string[], updated: string, extra: Record<string, unknown> = {}) =>
  ({ number: n, title: `T${n}`, html_url: `https://github.com/o/r/issues/${n}`, state: "open", updated_at: updated, labels: labels.map((name) => ({ name })), ...extra });

describe("stalledBuilds", () => {
  test("a silent build is stalled; a recent one, a needs-human one, a PR and a closed one are not", () => {
    const got = stalledBuilds([
      issue(1, ["building"], "2026-12-22T05:00:00Z"),
      issue(2, ["building"], "2026-12-22T11:00:00Z"),
      issue(3, ["building", "needs-human"], "2026-12-22T01:00:00Z"),
      issue(4, ["building"], "2026-12-22T01:00:00Z", { pull_request: {} }),
      issue(5, ["building"], "2026-12-22T01:00:00Z", { state: "closed" }),
      issue(6, ["ready"], "2026-12-22T01:00:00Z"),
    ], NOW);
    assert.deepEqual(got.map((i) => i.number), [1]);
  });
  test("a build whose pull request waits for a merge is not stalled", () => {
    const quiet = [issue(1, ["building"], "2026-12-22T05:00:00Z"), issue(2, ["building"], "2026-12-22T05:00:00Z"), issue(3, ["building"], "2026-12-22T05:00:00Z")];
    const inReview = issuesWithPull([{ body: "Closes #40, Closes #1", head: { ref: "x" } }, { body: null, head: { ref: "claude/issue-2-20261222" } }]);
    assert.deepEqual(stalledBuilds(quiet, NOW, inReview).map((i) => i.number), [3]);
  });
  test("Grok and Gemini get 12 hours, Claude 3", () => {
    const at = "2026-12-22T05:00:00Z"; // 7 hours before
    assert.deepEqual(stalledBuilds([issue(1, ["building", "engine:claude"], at), issue(2, ["building", "engine:grok"], at)], NOW).map((i) => i.number), [1]);
    assert.deepEqual(stalledBuilds([issue(2, ["building", "engine:gemini"], "2026-12-21T23:00:00Z")], NOW).map((i) => i.number), [2]);
  });
  test("junk input gives nothing", () => assert.deepEqual(stalledBuilds(null as never, NOW), []));
  test("one alert per stall: same key until news, new key after", () => {
    const a = stalledBuilds([issue(1, ["building"], "2026-12-22T05:00:00Z")], NOW)[0]!;
    assert.equal(stallKey("O/R", a), stallKey("o/r", a));
    assert.notEqual(stallKey("o/r", a), stallKey("o/r", { ...a, updatedAt: "2026-12-22T06:00:00Z" }));
    assert.match(stallAlert(a, NOW).title, /7h: #1/);
  });
});

describe("needs-human card", () => {
  const hook = (label: string, extra: Record<string, unknown> = {}) => ({ action: "labeled", label: { name: label }, issue: issue(9, ["needs-human"], "2026-12-22T11:00:00Z", extra) });
  test("read from the label the dispatcher adds", () => {
    const c = needsHumanCard(hook("needs-human"))!;
    assert.equal(c.number, 9);
    assert.match(needsHumanAlert(c).title, /#9/);
  });
  test("other labels, PRs, closed issues, other actions: nothing", () => {
    assert.equal(needsHumanCard(hook("ready")), null);
    assert.equal(needsHumanCard(hook("needs-human", { pull_request: {} })), null);
    assert.equal(needsHumanCard(hook("needs-human", { state: "closed" })), null);
    assert.equal(needsHumanCard({ ...hook("needs-human"), action: "unlabeled" }), null);
  });
});

// runway 144, part 2
import { hungAlert, hungRules, lookFor, STALL_MS, STALL_SLOW_MS } from "../src/stall.ts";
describe("hung build decisions", () => {
  test("rules: the same silence as the stall alert, and the slow line is below it", () => {
    assert.equal(hungRules("claude").hungMs, STALL_MS); assert.equal(hungRules("Grok").hungMs, STALL_SLOW_MS);
    assert.ok(hungRules("gemini").slowMs < hungRules("gemini").hungMs);
  });
  test("look: unreadable is not none, a queued run is open, another issue's run is ignored", () => {
    assert.equal(lookFor(null, 1), "unreadable"); assert.equal(lookFor("x", 1), "unreadable");
    assert.equal(lookFor([], 1), "none");
    assert.equal(lookFor([{ status: "queued", name: "Claude Code" }], 1), "open");
    assert.equal(lookFor([{ status: "completed", name: "Claude Code" }], 1), "none");
    assert.equal(lookFor([{ status: "in_progress", name: "CI" }], 1), "none");
    assert.equal(lookFor([{ status: "in_progress", name: "Claude Code", head_branch: "claude/issue-2-a" }], 1), "none");
    assert.equal(lookFor([null, { status: "in_progress", name: "Claude Code", head_branch: "claude/issue-1-a" }], 1), "open");
  });
  test("the alert names the link and the last word; a private one names neither", () => {
    const a = hungAlert({ number: 5, title: "A\nB", url: "https://x/5", heard: "last  words", hours: 0, retry: false });
    assert.equal(a.url, "https://x/5"); assert.match(a.title, /1h: #5/); assert.match(a.body, /last words/); assert.match(a.body, /No further start/);
    const p = hungAlert({ number: 5, title: "Secret", url: "https://x/5", heard: null, hours: 4, retry: true, private: true });
    assert.ok(!("url" in p)); assert.doesNotMatch(p.body, /Secret/); assert.match(p.body, /Nothing was heard/);
  });
});

test("review: a private build's hung alert quotes nothing the builder said", () => {
  const a = hungAlert({ number: 5, title: "Secret plan", url: "https://x/5", heard: "Working on the secret plan", hours: 4, retry: false, private: true });
  assert.doesNotMatch(JSON.stringify(a), /secret plan/i);
  assert.match(a.body, /did answer earlier/);
});
