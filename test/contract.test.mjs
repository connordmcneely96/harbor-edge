import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { CONTRACT_VERSION, EXCLUDED_EFFECTS, buildContract, checkContract, renderContract, specDigest } from "../src/spec.ts";

const goal = "# GOAL — Add a status line\n\n## Acceptance criteria\n- [ ] status shows the deploy time";
const base = async (over = {}) => {
  const digest = await specDigest(goal);
  return {
    digest,
    c: buildContract({
      itemId: "url:https://example.com/a", approver: "member_connor", agent: "claude", title: "Add a status line", goal, digest,
      source: "https://example.com/a", repo: "connordmcneely96/harbor-edge", privateSpace: false, effort: "S", lane: "engine", laneWip: 2, ...over,
    }),
  };
};

describe("GOAL contract block (633B)", () => {
  test("a clean contract passes and carries every field the builder reads", async () => {
    const { c, digest } = await base();
    assert.deepEqual(checkContract(c, goal, digest), []);
    assert.equal(c.harbor_contract, CONTRACT_VERSION);
    assert.match(c.input.spec_digest, /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(c.policy.excluded, [...EXCLUDED_EFFECTS]);
    assert.equal(c.recovery.idempotency_key, "harbor-item:url:https://example.com/a");
    assert.deepEqual([c.scheduling.max_minutes, c.budget.max_usd], [20, 1]);
  });

  test("GOAL text changed after approval is refused", async () => {
    const { c, digest } = await base();
    const r = checkContract(c, goal + "\n- [ ] and also deploy it", await specDigest(goal + "\n- [ ] and also deploy it"));
    assert.ok(r.some((x) => x.includes("digest doesn't match")), r.join("; "));
    assert.deepEqual(checkContract(c, goal, digest), []);
  });

  test("a missing approver, agent or block is refused", async () => {
    const { c, digest } = await base({ approver: "" });
    assert.ok(checkContract(c, goal, digest).some((x) => x.startsWith("no approver")));
    const { c: c2 } = await base({ agent: "" });
    assert.ok(checkContract(c2, goal, digest).includes("no agent named"));
    assert.deepEqual(checkContract(null, goal, digest), ["no contract block"]);
  });

  test("dropping an excluded effect, or allowing one, is refused", async () => {
    const { c, digest } = await base();
    const loose = { ...c, policy: { ...c.policy, excluded: ["secrets"], allowed: [...c.policy.allowed, "secrets"] } };
    const r = checkContract(loose, goal, digest);
    assert.ok(r.includes("excluded effects must list deploy.production"));
    assert.ok(r.includes("excluded effects must list .github/"));
    assert.ok(r.some((x) => x.startsWith("allowed and excluded at once: secrets")));
  });

  test("deploy work is flagged for a person, not silently allowed", async () => {
    const g = goal + "\n- [ ] add a binding in wrangler.toml";
    const digest = await specDigest(g);
    const { c } = await base({ goal: g, digest });
    assert.equal(c.policy.needs_person.length, 1);
    assert.deepEqual(checkContract(c, g, digest), []);
  });

  test("a card from someone's own space is recorded as owner-space", async () => {
    const { c, digest } = await base({ privateSpace: true });
    assert.equal(c.policy.data_class, "owner-space");
    assert.deepEqual(checkContract(c, goal, digest), []);
  });

  test("the issue shows the block as JSON that parses back", async () => {
    const { c } = await base();
    const md = renderContract(c);
    assert.match(md, /^## Contract \(harbor\.execution\/1\)/);
    const json = md.split("```json\n")[1].split("\n```")[0];
    assert.deepEqual(JSON.parse(json), c);
  });
});
