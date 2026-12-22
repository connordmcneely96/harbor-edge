// T13 · stall alerts and the needs-human card (src/stall.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { needsHumanAlert, needsHumanCard, needsHumanKey, stallAlert, stallKey, stalledBuilds } from "../src/stall.ts";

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
    assert.equal(needsHumanKey("O/R", 9), "needs-human:o/r#9");
  });
  test("other labels, PRs, closed issues, other actions: nothing", () => {
    assert.equal(needsHumanCard(hook("ready")), null);
    assert.equal(needsHumanCard(hook("needs-human", { pull_request: {} })), null);
    assert.equal(needsHumanCard(hook("needs-human", { state: "closed" })), null);
    assert.equal(needsHumanCard({ ...hook("needs-human"), action: "unlabeled" }), null);
  });
});
