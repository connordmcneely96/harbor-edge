// Seat rights (runway 107, src/seat-rights.ts): a key that may only draft cannot send, whatever its prompt says.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { AGENT_RECORDS, type AgentRecord } from "../src/agent-records.ts";
import { bestRight, check, classify, normalizePath, rightOf } from "../src/seat-rights.ts";

const rec = (id: string, name: string, rights?: string[]): AgentRecord => ({ id, names: [name], engine: id, reach: "poll", pays: null, harness: null, skills: null, mcp: null, work: null, ...(rights ? { rights } : {}) });
const records = [rec("d", "Drafty", ["read", "draft"]), rec("r", "Reader", ["read"]), rec("u", "Weird", ["root", "post!"]), rec("p", "Poster", ["read", "draft", "post"])];
const post = (who: string, path = "/v1/spaces/s1/messages", body: unknown = { body: "hello", threadRoot: "m1", actingMode: "direct" }) => check({ who, method: "POST", path, body: JSON.stringify(body), records });

describe("rights", () => {
  test("no record, no name or an unknown right means read", () => {
    assert.equal(rightOf("Nobody", records), "read");
    assert.equal(rightOf("", records), "read");
    assert.equal(rightOf(undefined, records), "read");
    assert.equal(rightOf("Weird Bot", records), "read");
    assert.equal(bestRight(["root", 7, null]), "read");
    assert.equal(bestRight("post"), "read");
  });
  test("every seated agent of today keeps posting, drafting and reading", () => {
    for (const r of AGENT_RECORDS) {
      assert.equal(rightOf(r.names[0], AGENT_RECORDS), "post", r.id);
      assert.equal(check({ who: `Chief - ${r.names[0]}`, method: "POST", path: "/v1/spaces/s/messages", body: JSON.stringify({ body: "on it", threadRoot: "m", actingMode: "direct" }) }).ok, true, r.id);
      for (const [m, p] of [["GET", "/v1/spaces/s/threads/m"], ["POST", "/v1/agent/invocations/i/ack"], ["POST", "/v1/agent/invocations/i/update"], ["GET", "/v1/agent/invocations"], ["GET", "/api/v1/briefing"]]) assert.equal(check({ who: r.names[0], method: m, path: p }).ok, true, `${r.id} ${m} ${p}`);
    }
  });
});

describe("a draft-only key", () => {
  test("posting is refused, names the right, and keeps the text", () => {
    const v = post("Drafty Bot");
    assert.equal(v.ok, false);
    if (!v.ok) { assert.equal(v.lacks, "post"); assert.match(v.reason, /"post"/); assert.equal(v.keep, "hello"); }
  });
  test("a draft passes", () => assert.equal(post("Drafty Bot", undefined, { body: "x", actingMode: "draft" }).ok, true));
  test("over MCP too", () => {
    const call = (args: object) => post("Drafty", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_message", arguments: args } });
    const v = call({ spaceId: "s", body: "hi" });
    assert.equal(v.ok, false);
    if (!v.ok) assert.equal(v.keep, "hi");
    assert.equal(call({ spaceId: "s", body: "hi", actingMode: "draft" }).ok, true);
  });
  test("a batch with one post in it is a post", () => {
    const v = post("Drafty", "/mcp", [{ method: "tools/list" }, { method: "tools/call", params: { name: "post_message", arguments: { body: "z" } } }]);
    assert.equal(v.ok, false);
  });
});

describe("a read key", () => {
  test("reads, but can't draft or post, and nothing is kept", () => {
    assert.equal(check({ who: "Reader", method: "GET", path: "/v1/spaces/s/stream?limit=40", records }).ok, true);
    const d = post("Reader", undefined, { body: "x", actingMode: "draft" });
    assert.equal(d.ok === false && d.lacks, "draft");
    const p = post("Reader");
    assert.equal(p.ok === false && p.keep, undefined);
  });
});

describe("never, at every level", () => {
  test("merge, deploy, delete, members and settings are refused even for post", () => {
    for (const [m, p] of [["POST", "/v1/spaces/s/merge"], ["POST", "/deploy"], ["DELETE", "/v1/spaces/s/messages/m"], ["POST", "/v1/members"], ["POST", "/v1/members/x/role"], ["POST", "/v1/settings"], ["POST", "/api/v1/pull/merge"], ["PATCH", "/v1/spaces/s"], ["GET", "/v1/org/settings"]]) {
      const v = check({ who: "Poster", method: m, path: p, body: "{}", records });
      assert.equal(v.ok, false, `${m} ${p}`);
      assert.match(v.ok ? "" : v.reason, /No agent right covers/, `${m} ${p}`);
    }
  });
});

describe("unknown paths", () => {
  test("refused for an agent, however high its right; people are never asked", () => {
    for (const p of ["/v1/new-thing", "/v1/spaces/s/reactions", "/", "/v1/spaces/s/messages/m/extra/more"]) {
      const v = check({ who: "Poster", method: "POST", path: p, body: "{}", records });
      assert.equal(v.ok, false, p);
      assert.match(v.ok ? "" : v.reason, /new or unknown/);
    }
  });
  test("letter case, //, trailing slash, dots and encoded slashes do not get past it", () => {
    assert.equal(check({ who: "Drafty", method: "POST", path: "/V1/Spaces/S1/Messages", body: JSON.stringify({ body: "a" }), records }).ok, false);
    assert.equal(check({ who: "Drafty", method: "POST", path: "//v1//spaces/s1//messages//", body: JSON.stringify({ body: "a" }), records }).ok, false);
    assert.equal(check({ who: "Poster", method: "POST", path: "/V1//SPACES/s/MERGE", body: "{}", records }).ok, false);
    assert.equal(check({ who: "Poster", method: "post", path: "/v1/spaces/s/Settings", body: "{}", records }).ok, false);
    for (const p of ["/v1/spaces/s/../members", "/v1/spaces/s%2f..%2fmembers", "/v1/spaces/%2e%2e/x", "/v1/spaces/%zz", "/v1/spaces/\0"]) assert.equal(normalizePath(p), null, p);
    assert.equal(check({ who: "Poster", method: "POST", path: "/v1/spaces/s/messages/../merge", body: "{}", records }).ok, false);
  });
});

describe("odd inputs", () => {
  test("empty and strange input is refused, never thrown", () => {
    for (const [m, p, b] of [["", "", ""], [undefined, undefined, undefined], ["POST", "/v1/spaces/s/messages", ""], ["POST", "/v1/spaces/s/messages", "not json"], ["POST", "/mcp", "[]"], ["POST", "/mcp", "null"], ["POST", "/mcp", "{}"], ["POST", 5, {}], ["TRACE", "/v1/me", ""]] as [unknown, unknown, unknown][]) {
      assert.equal(check({ who: "Poster", method: m, path: p, body: b, records }).ok, false, JSON.stringify([m, p, b]));
    }
    assert.equal(check({ who: undefined, method: "POST", path: "/v1/spaces/s/messages", body: "{}" }).ok, false);
    assert.doesNotThrow(() => rightOf("(((*[ \\ Grok 🤖 \u0000", records));
    assert.equal(rightOf("Bot (the \"Drafty\") ☃", records), "draft");
    assert.equal(rightOf("Chief of Staff - Grok", AGENT_RECORDS), "post");
  });
  test("a seat matching two records gets the lower right", () => {
    const two = [rec("a", "Twin", ["post"]), rec("b", "Twin Peaks", ["read"])];
    assert.equal(rightOf("Twin Peaks", two), "read");
  });
  test("a long text is clipped when kept", () => {
    const v = post("Drafty", undefined, { body: "x".repeat(9000) });
    assert.equal(v.ok === false && v.keep?.length, 4000);
  });
  test("classify never needs a record", () => assert.deepEqual(classify("GET", "/v1/spaces"), { kind: "right", right: "read" }));
});
