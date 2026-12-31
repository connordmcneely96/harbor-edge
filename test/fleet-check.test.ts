// #425 (runway 173, part 1): fleet check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkFleet, DAY_MS, fleetReply, fleetText, shown } from "../src/fleet-check.ts";
import { SEATED_RECORDS, type AgentRecord } from "../src/agent-records.ts";
import { repoCommand } from "../src/agent.ts";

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
  assert.doesNotMatch(finding.detail, /"gh"|ghp/); // not even its first characters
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

// ── runway 173, part 2: "@LLD Agent check fleet" ──────────────────────────────────────────────────────────────────────
const rec = (o: Partial<AgentRecord> & { id: string }): AgentRecord => ({ names: [o.id], engine: o.id, reach: "poll", pays: null, harness: null, skills: null, mcp: null, work: null, ...o });
const week = [{ agent: "claude", runs: 3, merged: 1, nothing: 0, before: 0 }];

test("part 2: the command parses, and agent.ts calls the fleet check (or the command does not exist)", () => {
  for (const t of ["check fleet", "Check fleet.", "fleet check"]) assert.deepEqual(repoCommand(`@LLD Agent ${t}`, "LLD Agent"), { kind: "fleet" }, t);
  for (const t of ["check fleet now please do it", "check fleetwood", "fleet"]) assert.notEqual(repoCommand(`@LLD Agent ${t}`, "LLD Agent")?.kind, "fleet", t);
  const src = readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8");
  assert.match(src, /rc\.kind === "fleet" \? await this\.fleetReply\(intake\.fleetCheck/);
});

test("part 2: no use on record is not unused; a week's use shows; the three answers stay different", () => {
  const text = fleetText(SEATED_RECORDS, week, ["Claude", "Grok Bot"], NOW);
  assert.doesNotMatch(text, /unused|0 runs/i);
  assert.match(text, /Claude: .*week: 3 runs/);
  assert.match(text, /Not on record for any agent: owner, last use\.\n[^]*• Grok: tools not on record · week: no use on record/);
  assert.match(text, /Hermes: .*not in the members list/);
  assert.match(fleetText(SEATED_RECORDS, null, [], NOW), /week: could not read/);
  assert.doesNotMatch(fleetText(SEATED_RECORDS, null, [], NOW), /week: 0|no use on record/);
  assert.match(fleetText([], [], [], NOW), /nothing found/);
  assert.match(fleetText(null as never, [], [], NOW), /could not read the agent records/);
});

test("part 2: an unread members list is 'could not read', not 'none' and not 'not in the room'", () => {
  const unread = fleetText(SEATED_RECORDS, [], null, NOW);
  assert.match(unread, /Room members: could not read/);
  assert.match(unread, /in room: could not read/);
  assert.doesNotMatch(unread, /not in the members list|0 agents/);
  const empty = fleetText(SEATED_RECORDS, [], [], NOW);
  assert.match(empty, /Room members: 0 agents/);
  assert.match(empty, /not in the members list/);
});

test("part 2: at most 14 lines, worst first, the rest counted; a planted key is found and never printed", () => {
  const many = Array.from({ length: 30 }, (_, i) => rec({ id: `a${i}`, names: [i === 29 ? "Leaky ghp_abcdefghijklmnop1234567890" : `Agent ${i}`] }));
  const text = fleetText(many, [], [], NOW);
  const lines = text.split("\n");
  assert.equal(lines.length, 14);
  assert.match(lines[lines.length - 1]!, /…and 18 more not shown/);
  assert.match(lines[1]!, /Leaky \[key\].*⚠ key or token found in name/); // the worst is first, the key is gone
  assert.doesNotMatch(text, /ghp_|abcdefghijklmnop/);
});

test("part 2: a key anywhere in a record is not printed, and odd names cannot ping or break lines", () => {
  const odd = rec({ id: "odd", names: ["@everyone `x`\nsk-live_abcdefghijklmnop\u202e"], work: ["code"] });
  const text = fleetText([odd], [], [], NOW);
  assert.doesNotMatch(text, /sk-live|abcdefghijkl/);
  assert.equal(text.split("\n").length, 2);
  assert.doesNotMatch(text, /@everyone/);
  assert.equal(shown(undefined), "");
  assert.equal(shown("x".repeat(500)).length, 60);
});

test("part 2: it only reads — records are untouched, and a read that throws or a hostile list gives 'could not read', never a throw", () => {
  const before = JSON.stringify(SEATED_RECORDS);
  const sql = { exec: () => { throw new Error("db down"); } };
  const made: string[] = [];
  const ok = fleetReply({ exec: (q: string) => { made.push(q); return { toArray: () => [] }; } }, ["Claude"], NOW);
  assert.ok(made.every((q) => /^\s*SELECT/i.test(q)), "only SELECTs");
  assert.match(ok, /Fleet check: 6 agents/);
  assert.match(fleetReply(sql, null, NOW), /Room members: could not read[^]*week: could not read/);
  assert.doesNotMatch(fleetReply(sql, null, NOW), /no use on record/); // a failed read is not an empty week
  assert.match(fleetReply(sql, ["Claude", 7 as never, null as never], NOW), /Fleet check: 6 agents/);
  assert.match(fleetReply({ exec: () => { throw 1; } }, "x" as never, Number.NaN), /could not read the agent records/);
  assert.equal(JSON.stringify(SEATED_RECORDS), before);
});

test("part 2: two events at once and a restart give the same answer (no state)", () => {
  const sql = { exec: () => ({ toArray: () => [] }) };
  const [a, b] = [fleetReply(sql, ["Claude"], NOW), fleetReply(sql, ["Claude"], NOW)];
  assert.equal(a, b);
});

test("part 2: day 30 and day 31 still differ through checkFleet at the edge of the limit", () => {
  const r = checkFleet([{ id: "e", name: "E", description: "d", owner: "o" }], { e: { lastUsed: NOW - 30 * DAY_MS - 1 } }, NOW);
  assert.equal(r.rows[0]!.findings.some((f) => f.kind === "unused-30-days"), true);
  const r2 = checkFleet([{ id: "e", name: "E", description: "d", owner: "o" }], { e: { lastUsed: NOW - 30 * DAY_MS } }, NOW);
  assert.equal(r2.rows[0]!.findings.some((f) => f.kind === "unused-30-days"), false);
});
