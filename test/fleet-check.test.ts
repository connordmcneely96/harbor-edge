// #425 (runway 173, part 1): fleet check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFleet, DAY_MS } from "../src/fleet-check.ts";

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

test("proof: an agent with no usage record is not called unused", () => {
  const report = checkFleet(
    [{ id: "a1", name: "Scout", description: "Reads news", owner: "Connor", permissions: ["read"] }],
    {},
    NOW,
  );
  const row = report.rows[0]!;
  assert.equal(row.lastUsed, "not on record");
  assert.equal(row.usesThisMonth, "not on record");
  assert.equal(row.costThisMonth, "not on record");
  assert.equal(row.findings.some((f) => f.kind === "unused-30-days"), false);
});

test("proof: day 30 is allowed and day 31 is flagged as unused", () => {
  const report = checkFleet(
    [
      { id: "d30", name: "Day30", description: "Reads logs", owner: "Connor" },
      { id: "d31", name: "Day31", description: "Reads logs", owner: "Connor" },
    ],
    {
      d30: { lastUsed: NOW - 30 * DAY_MS, usesThisMonth: 1, costThisMonth: 0.1 },
      d31: { lastUsed: NOW - 31 * DAY_MS, usesThisMonth: 0, costThisMonth: 0 },
    },
    NOW,
  );
  assert.equal(report.rows[0]!.findings.some((f) => f.kind === "unused-30-days"), false);
  assert.equal(report.rows[1]!.findings.some((f) => f.kind === "unused-30-days"), true);
});

test("proof: a planted key is found and never printed beyond first two characters", () => {
  const secret = "ghp_" + "abcdefghijklmnop1234567890";
  const report = checkFleet(
    [{ id: "k1", name: "Leaky", description: "Helper", owner: "Connor", prompt: `use ${secret}` }],
    {},
    NOW,
  );
  const finding = report.rows[0]!.findings.find((f) => f.kind === "not-safe-to-share")!;
  assert.ok(finding);
  assert.equal(finding.where, "prompt");
  assert.match(finding.detail, /"gh"/);
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test("proof: different wording with same tools and output is maybe the same job", () => {
  const report = checkFleet(
    [
      { id: "a", name: "Digest A", description: "Summarizes links", owner: "Connor", tools: ["fetch", "read"], output: "markdown" },
      { id: "b", name: "Digest B", description: "Creates daily briefs", owner: "Connor", tools: ["read", "fetch"], output: "markdown" },
    ],
    {},
    NOW,
  );
  assert.ok(report.rows[0]!.findings.some((f) => f.kind === "maybe-same-job"));
  assert.ok(report.rows[1]!.findings.some((f) => f.kind === "maybe-same-job"));
});

test("over-privileged read-only agent, private address, email, and private name are flagged", () => {
  const report = checkFleet(
    [
      {
        id: "p1",
        name: "Watcher",
        description: "Watch pull requests and report",
        owner: "Connor",
        permissions: ["read", "post", "delete"],
        notes: "Send to admin@example.com or http://192.168.1.5 for Jordan",
      },
    ],
    {},
    NOW,
    { privateNames: ["Jordan"] },
  );
  const kinds = report.rows[0]!.findings.map((f) => f.kind);
  assert.ok(kinds.includes("over-privileged"));
  assert.equal(report.rows[0]!.findings.filter((f) => f.kind === "not-safe-to-share").length, 3);
});

test("break cases: empty input, invalid clock, and missing fields", () => {
  assert.equal(checkFleet([], {}, NOW).status, "nothing found");
  assert.equal(checkFleet(null, {}, NOW).status, "could not read");
  assert.equal(checkFleet([{ name: "X" }], {}, NaN).status, "could not read");
  const missing = checkFleet([{ name: "Bare" }], {}, NOW).rows[0]!;
  assert.ok(missing.findings.some((f) => f.kind === "no-description"));
  assert.ok(missing.findings.some((f) => f.kind === "no-owner"));
});

test("review: a bad date does not stop the check, a short name is matched whole, and lost entries are counted", () => {
  const r = checkFleet([{ name: "Scout", description: "reads all mail", owner: "C" }, 7], { Scout: { lastUsed: 9e15 } }, 1e12, { privateNames: ["Al"] });
  assert.deepEqual([r.rows[0]!.lastUsed, r.rows[0]!.findings.length, r.unreadable, r.usageRead], ["not on record", 0, 1, true]);
  const named = checkFleet([{ name: "Scout", description: "Reads mail for Al.", owner: "C" }], null, 1e12, { privateNames: ["Al"] });
  assert.deepEqual([named.rows[0]!.findings.map((f) => f.kind), named.usageRead], [["not-safe-to-share"], false]);
});
