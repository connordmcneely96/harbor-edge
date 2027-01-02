// One connection record per agent (src/agent-records.ts): the list, its refusals, and a fifth agent added as one record.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { AGENT_RECORDS, assertRecords, looksLikeKey, recordProblems, type AgentRecord } from "../src/agent-records.ts";
import { wakesFor } from "../src/wake.ts";
import { engineMember } from "../src/train.ts";

const rec = (o: Partial<AgentRecord>): AgentRecord => ({ id: "x", names: ["Xena"], engine: "xena", reach: "webhook", pays: null, harness: null, skills: null, mcp: null, work: null, ...o });
const inv = (id: string, agentId: string) => ({ id, agentId, state: "pending", conversation: { spaceId: "s1", threadRootId: "m1" } });

describe("the records", () => {
  test("Harbor's four agents are there and valid", () => {
    assert.deepEqual(AGENT_RECORDS.map((r) => [r.id, r.reach]), [["claude", "builder"], ["grok-chief", "webhook"], ["gemini-agent", "email"], ["antigravity", "api"]]);
    assert.deepEqual(recordProblems(AGENT_RECORDS), []);
  });
  test("no record holds a key: only secret names", () => {
    for (const r of AGENT_RECORDS) {
      for (const v of [r.id, r.engine, r.harness ?? "", ...r.names, ...(r.work ?? []), r.secret ?? ""]) assert.equal(looksLikeKey(v), false, v);
    }
    assert.equal(looksLikeKey("sk-abcdefgh12345678"), true);
    assert.equal(looksLikeKey("xai-AbCdEfGh1234"), true);
    assert.equal(looksLikeKey("GROK_WAKE_KEY"), false);
  });
});

describe("bad records are refused with a plain reason", () => {
  test("unknown way in, repeated id, shared name, a key in a record", () => {
    assert.throws(() => assertRecords([rec({ reach: "carrier-pigeon" as never })]), /unknown way in "carrier-pigeon"/);
    assert.throws(() => assertRecords([rec({}), rec({ names: ["Other"] })]), /Two records have the id "x"/);
    assert.throws(() => assertRecords([rec({}), rec({ id: "y" })]), /both claim the name "Xena"/);
    assert.throws(() => assertRecords([rec({ secret: "sk-abcdefgh12345678" })]), /not hold a value/);
    assert.throws(() => assertRecords([rec({ harness: "ghp_abcdefghijklmnop1234" })]), /looks like a key/);
    assert.throws(() => wakesFor([], [], [rec({ reach: "nope" as never })]), /Agent records refused/);
  });
});

describe("a fifth agent is one record", () => {
  const records = [...AGENT_RECORDS, rec({ id: "xena", names: ["Xena"], engine: "xena", reach: "webhook", work: ["research"], secret: "XENA_WAKE_KEY" })];
  const members = [{ id: "xe", displayName: "Xena Bot", ownerId: "u" }, { id: "fan", displayName: "Xena Fan" }, { id: "g", displayName: "Chief of Staff - Grok", ownerId: "u" }];
  test("found and woken by its route; a person and the others are unchanged", () => {
    const got = wakesFor([inv("1", "xe"), inv("2", "fan"), inv("3", "g")], members, records);
    assert.deepEqual(got.map((w) => [w.id, w.engine, w.route]), [["1", "xena", "webhook"], ["3", "grok", "webhook"]]);
    assert.deepEqual(wakesFor([inv("1", "xe")], members), []); // no record, not woken
  });
  test("a hand-off finds its member", () => {
    assert.equal(engineMember([{ id: "xe", displayName: "Xena Bot" }], "xena", records)?.id, "xe");
    assert.equal(engineMember([{ id: "xe", displayName: "Xena Bot" }], "xena"), null);
  });
});

describe("payment rules at the record (runway 250, part 2)", () => {
  test("a record set to a way that is refused is not accepted", () => {
    const bad = rec({ id: "plan", names: ["Planner"], engine: "claude", pays: "plan-in-harbor" as never });
    assert.throws(() => assertRecords([bad]), /unknown payer "plan-in-harbor"/);
  });
  test("an unknown maker or a way nobody recorded is accepted here; the run asks a person", () => {
    assert.deepEqual(recordProblems([rec({ pays: "own-key" })]), []);
    assert.deepEqual(recordProblems([rec({ pays: null, engine: "claude" })]), []);
  });
});

describe("the four jobs (runway 138, part 2)", () => {
  test("each job names who does it today; nobody is 'nobody yet' (null); no agent is added", async () => {
    const { JOBS } = await import("../src/agent-records.ts");
    assert.deepEqual(JOBS.map((j) => j.id), ["spec-writer", "bug-reproducer", "pr-builder", "pr-checker"]);
    assert.equal(JOBS.find((j) => j.id === "bug-reproducer")!.who, null);
    assert.match(String(JOBS.find((j) => j.id === "pr-checker")!.who), /did not build/);
    assert.equal(AGENT_RECORDS.length, 4);
    for (const j of JOBS) assert.match(j.charter, /^docs\/charters\/[\w-]+\.md$/);
  });
});
