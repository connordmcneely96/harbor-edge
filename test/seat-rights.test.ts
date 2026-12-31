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

// ── Part 2: watching only ──
import { SEAT_GATE, MAX_WATCH_BODY, readCapped, watchCall, watchLabel, watchLine, type WatchStore } from "../src/seat-rights.ts";
import { SEATED_RECORDS } from "../src/agent-records.ts";

/** A store that behaves like Durable Object storage: sorted keys, transactions one at a time. */
function fake(opts: { failList?: boolean; failPut?: boolean } = {}): WatchStore & { m: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  return {
    m,
    async list(o) { if (opts.failList) throw new Error("storage down"); return new Map([...m].filter(([k]) => k.startsWith(o.prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, o.limit ?? 1e9)) as never; },
    async delete(keys) { for (const k of keys) m.delete(k); },
    transaction(fn) {
      const run = chain.then(() => fn({ get: async (k) => { await Promise.resolve(); return m.get(k) as never; }, put: async (k, v) => { if (opts.failPut) throw new Error("write failed"); await Promise.resolve(); m.set(k, v); } }));
      chain = run.catch(() => {});
      return run;
    },
  };
}
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const call = (o: Partial<Parameters<typeof watchCall>[1]> = {}) => ({ agent: true, who: "Claude", method: "POST", path: "/v1/spaces/s1/messages", body: JSON.stringify({ body: "hi", actingMode: "direct" }), ...o });

describe("watching", () => {
  test("it only watches", () => assert.equal(SEAT_GATE, "watch"));
  test("all six agents have a record and may post", () => {
    for (const n of ["Claude", "Grok", "Gemini", "Antigravity", "LLD Agent", "Hermes"]) assert.equal(rightOf(n), "post", n);
    assert.equal(SEATED_RECORDS.length, 6);
  });
  test("a post passes and is not listed; a delete is listed", async () => {
    const s = fake();
    await watchCall(s, call(), NOW);
    assert.equal(await watchLine(s, NOW), "Seat watch (7 days, watching only, nothing refused): none would have been refused.");
    await watchCall(s, call({ method: "DELETE", path: "/v1/spaces/s1/messages/m1", body: undefined }), NOW);
    assert.match(await watchLine(s, NOW), /1 call would have been refused: Claude DELETE \/v1\/spaces\/\*\/messages\/\* ×1\./);
  });
  test("a person is never checked", async () => {
    const s = fake();
    await watchCall(s, call({ agent: false, method: "DELETE" }), NOW);
    assert.equal(s.m.size, 0);
  });
  test("two at once add up; a restart (new reader, same store) sees them", async () => {
    const s = fake();
    await Promise.all([1, 2, 3, 4, 5].map(() => watchCall(s, call({ method: "DELETE", body: undefined }), NOW)));
    assert.match(await watchLine(s, NOW), /5 calls would have been refused: .* ×5\./);
  });
  test("a seat with no record is marked, not hidden", async () => {
    const s = fake();
    await watchCall(s, call({ who: "Stranger Bot" }), NOW);
    assert.match(await watchLine(s, NOW), /Stranger Bot \(no record\) POST/);
  });
  test("big bodies are counted as not checked, apart from none", async () => {
    const s = fake();
    await watchCall(s, call({ skipped: true, body: undefined }), NOW);
    const line = await watchLine(s, NOW);
    assert.match(line, /none would have been refused · 1 not checked \(body over 64 KB\)/);
  });
  test("a failing store is 'could not read', never 'none'; a failing write is counted, never thrown", async () => {
    assert.match(await watchLine(fake({ failList: true }), NOW), /could not read the log/);
    const s = fake({ failPut: true });
    await assert.doesNotReject(watchCall(s, call({ method: "DELETE" }), NOW));
    const s2 = fake();
    await watchCall(s2, call({ method: "DELETE" }), Number.NaN);
    assert.match(await watchLine(s2, Date.now()), /1 could not be checked/);
  });
  test("the seven day edge: 6d23h is in, 8 days is out", async () => {
    const s = fake();
    await watchCall(s, call({ method: "DELETE" }), NOW - (7 * 24 - 1) * 3_600_000);
    await watchCall(s, call({ method: "DELETE", path: "/v1/old" }), NOW - 8 * 24 * 3_600_000);
    const line = await watchLine(s, NOW);
    assert.match(line, /1 call would/);
    assert.doesNotMatch(line, /old/);
    assert.match(await watchLine(s, NOW + 2 * 24 * 3_600_000), /none would have been refused/);
  });
  test("odd names cannot break the line", async () => {
    const s = fake();
    await watchCall(s, call({ who: "[x](#member:1) `@everyone`\n:::🤖", method: "DELETE" }), NOW);
    await watchCall(s, call({ who: "", method: "DELETE", path: "/v1/%zz" }), NOW);
    await watchCall(s, call({ who: undefined as never, method: "PUT", path: 5 as never }), NOW);
    const line = await watchLine(s, NOW);
    assert.doesNotMatch(line, /[@`\[\]\n]/);
    assert.match(line, /unnamed/);
    assert.match(line, /path not readable/);
  });
  test("labels hide ids", () => {
    assert.equal(watchLabel("delete", "/v1/spaces/8f3c-1234/messages/abc9"), "DELETE /v1/spaces/*/messages/*");
    assert.equal(watchLabel("post", "/mcp"), "POST /mcp");
  });
  test("a body is read up to the limit, then dropped", async () => {
    const stream = (n: number) => new Response(new Uint8Array(n)).body!;
    assert.equal((await readCapped(stream(10), MAX_WATCH_BODY))!.length, 10);
    assert.equal(await readCapped(stream(MAX_WATCH_BODY + 1), MAX_WATCH_BODY), null);
    assert.equal((await readCapped(stream(MAX_WATCH_BODY), MAX_WATCH_BODY))!.length, MAX_WATCH_BODY);
    assert.equal(await readCapped(stream(0), MAX_WATCH_BODY), "");
  });
  test("a copy read for the check leaves the original whole (5 MB)", async () => {
    const big = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251);
    const req = new Request("https://x.test/v1/spaces/s/assets", { method: "POST", body: big });
    const copy = readCapped(req.clone().body!, MAX_WATCH_BODY);
    const got = new Uint8Array(await req.arrayBuffer());
    assert.equal(await copy, null);
    assert.equal(got.byteLength, big.byteLength);
    assert.ok(got.every((b, i) => b === big[i]));
  });
});
