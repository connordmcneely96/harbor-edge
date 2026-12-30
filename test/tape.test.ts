// #314 (runway 94): show the tape. A number in an agent's result needs its source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.ts";
import { IntakeBrain } from "../src/intake.ts";
import { readTape, tapeLine } from "../src/tape.ts";

const LINE = "No source given for:";

// ---- Proof ----

test("proof: a result with '34 users signed up' and no source gets the line", () => {
  assert.equal(tapeLine("Done. 34 users signed up."), "No source given for: 34 users.");
});

test("proof: the same result with a link in that sentence does not", () => {
  assert.equal(tapeLine("Done. 34 users signed up, see https://example.com/signups."), "");
});

test("proof: '1277 of 1277 pass (`npm test`)' does not", () => {
  assert.equal(tapeLine("1277 of 1277 pass (`npm test`)"), "");
});

test("proof: 'about 12%, a guess' does not", () => {
  assert.equal(tapeLine("Latency dropped about 12%, a guess."), "");
});

test("proof: a table where one row lacks a source names only that row", () => {
  const t = ["| check | result |", "|---|---|", "| tests | 1277 pass (`npm test`) |", "| signups | 34 users |", "| errors | 3 errors, src/intake.ts |"].join("\n");
  assert.equal(tapeLine(t), "No source given for: 34 users.");
});

test("not claims: dates, clock times, versions, IDs, hashes, issue and PR numbers, line numbers, list numbering, code and quotes", () => {
  for (const s of [
    "Shipped 2026-12-30.", "Shipped on Dec 30, 2026.", "Due 12/30/2026.",
    "Met at 10:03.", "Met at 10:03 AM CT.", "Met at 9 pm.",
    "Now on v1.2.3.", "Now on 2.4.10.",
    "Card H-ABC123 moved.", "Commit ad796fe landed.",
    "Fixed #314.", "See PR 12.", "See issue 7.",
    "See line 42.", "See lines 10-20.",
    "1. first item\n2. second item",
    "Ran `34 users` here.", "```\n34 users\n```",
    'They said "34 users signed up".',
  ]) assert.equal(tapeLine(s), "", s);
});

test("claims: counts, percentages, durations, money and sizes without a source are named", () => {
  const got = readTape("Served 34 users, 12% faster, in 250 ms, for $40, using 3 MB.").map((c) => c.text);
  assert.deepEqual(got, ["34 users", "12%", "250 ms", "$40", "3 MB"]);
});

test("sources: a file path, a commit, an issue number, 'not checked' and 'estimate' each count", () => {
  for (const s of ["34 users signed up (docs/report.md)", "34 users signed up in ad796fe", "34 users signed up, #12", "34 users signed up, not checked", "34 users signed up, an estimate"]) assert.equal(tapeLine(s), "", s);
});

test("a source in another sentence does not cover this one", () => {
  assert.equal(tapeLine("34 users signed up. See https://example.com/report."), "No source given for: 34 users.");
});

test("the tape line names at most three numbers", () => {
  assert.equal(tapeLine("1 users, 2 users, 3 users, 4 users, 5 users."), "No source given for: 1 users, 2 users, 3 users.");
});

test("the tape line is plain words: no links, mentions or formatting", () => {
  const line = tapeLine("Grew 12% **fast** and @channel saw 5 **users**.");
  assert.ok(line.startsWith(LINE), line);
  assert.doesNotMatch(line, /[@\[\]<>`*_~]|https?:/);
});

// ---- Intake: posting ----

function brain() {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  const sql = { exec: (q: string, ...b: unknown[]) => { const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows, one: () => rows[0]! }; } };
  const storage = {
    sql, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k),
    getAlarm: async () => alarm, setAlarm: async (t: number) => void (alarm = t),
  };
  const ctx = { storage, blockConcurrencyWhile: (f: () => Promise<unknown>) => f() };
  const env = { HUB_AGENT_KEY_CLAUDE: "k", AGENT_ORG: "o", AGENT_KEY: "a", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", APEX_DOMAIN: "x.test" };
  const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)(ctx, env);
  const posts: { path: string; body: any }[] = [];
  const world = { invocations: [] as any[], failPost: false, privateSpaces: new Set<string>() };
  const members = [
    { id: "harbor", displayName: "Harbor" },
    { id: "u1", displayName: "Connor" },
    { id: "g", displayName: "Grok", kind: "agent", agentKind: "grok" },
    { id: "c", displayName: "Claude", kind: "agent", ownerId: "u1" },
  ];
  b.harbor = async (m: string, p: string, body?: any) => {
    if (m === "GET" && p.endsWith("/invocations")) return { invocations: world.invocations };
    if (p === "/v1/members") return { members };
    if (p === "/v1/me") return { member: { id: "harbor" } };
    if (m === "GET" && /\/v1\/spaces\/[^/]+$/.test(p)) return { space: { id: p.split("/").pop(), kind: world.privateSpaces.has(decodeURIComponent(p.split("/").pop()!)) ? "private" : "public" } };
    if (m === "POST" && /\/messages$/.test(p)) {
      if (world.failPost) throw new Error("post failed");
      posts.push({ path: p, body });
      return { message: { id: `p${posts.length}` } };
    }
    if (m === "POST") posts.push({ path: p, body });
    return {};
  };
  b.gh = async (m: string, p: string) => (m === "POST" ? { number: 99, html_url: "https://gh/99" } : /\/issues\/\d+$/.test(p) ? { state: "open" } : []);
  b.alert = async () => [];
  const tapes = () => posts.filter((x) => typeof x.body?.body === "string" && x.body.body.startsWith(LINE));
  return { b, posts, tapes, world, kv };
}

const reply = (over: Record<string, unknown> = {}) => ({ messageId: "m1", authorId: "g", body: "Done. 34 users signed up.", spaceId: "s1", threadRootId: "root1", ...over });

test("Harbor posts the line once, under the agent's result, in the same thread", async () => {
  const { b, tapes } = brain();
  assert.equal(await b.showTape(reply()), "No source given for: 34 users.");
  assert.equal(tapes().length, 1);
  assert.equal(tapes()[0]!.path, "/v1/spaces/s1/messages");
  assert.equal(tapes()[0]!.body.threadRoot, "root1");
});

test("proof: the same message delivered twice gets one line", async () => {
  const { b, tapes } = brain();
  await b.showTape(reply());
  await b.showTape(reply());
  assert.equal(tapes().length, 1);
});

test("proof: text with @everyone in it calls nobody", async () => {
  const { b, tapes } = brain();
  await b.showTape(reply({ body: "@everyone 34 users signed up. @here" }));
  assert.equal(tapes().length, 1);
  assert.doesNotMatch(tapes()[0]!.body.body, /@/);
});

test("never posted under a person's message", async () => {
  const { b, tapes } = brain();
  assert.equal(await b.showTape(reply({ authorId: "u1" })), "");
  assert.equal(await b.showTape(reply({ messageId: "m2", authorId: "nobody" })), "");
  assert.equal(tapes().length, 0);
});

test("never posted under Harbor's own message", async () => {
  const { b, tapes } = brain();
  assert.equal(await b.showTape(reply({ authorId: "harbor" })), "");
  assert.equal(tapes().length, 0);
});

test("a result whose numbers all have a source gets no line", async () => {
  const { b, tapes } = brain();
  assert.equal(await b.showTape(reply({ body: "1277 of 1277 pass (`npm test`)" })), "");
  assert.equal(tapes().length, 0);
});

test("a private Space reply stays in that Space", async () => {
  const { b, tapes, posts, world } = brain();
  world.privateSpaces.add("priv1");
  await b.showTape(reply({ spaceId: "priv1", threadRootId: "proot" }));
  assert.equal(tapes().length, 1);
  for (const p of posts) assert.match(p.path, /^\/v1\/spaces\/priv1\//);
  assert.equal(tapes()[0]!.body.threadRoot, "proot");
});

test("the hub sweep reads an agent's reply and posts the tape line under it", async () => {
  const { b, tapes, world } = brain();
  world.invocations = [{ id: "inv9", state: "pending", conversation: { spaceId: "s1", threadRootId: "root1" }, trigger: { messageId: "m9", authorId: "g", body: "Done. 34 users signed up." }, updatedAt: "" }];
  await b.hubSweepOnce();
  assert.equal(tapes().length, 1);
  assert.equal(tapes()[0]!.body.threadRoot, "root1");
});

test("it blocks nothing: a failed tape post does not stop the hub sweep", async () => {
  const { b, world } = brain();
  world.failPost = true;
  world.invocations = [{ id: "inv9", state: "pending", conversation: { spaceId: "s1", threadRootId: "root1" }, trigger: { messageId: "m9", authorId: "g", body: "Done. 34 users signed up." }, updatedAt: "" }];
  await assert.doesNotReject(() => b.hubSweepOnce());
});

// ---- Break tests ----

test("break: empty input", async () => {
  for (const s of ["", "   \n\t", null, undefined, 42]) assert.equal(tapeLine(s as never), "");
  assert.deepEqual(readTape(""), []);
  const { b, tapes } = brain();
  assert.equal(await b.showTape(reply({ body: "" })), "");
  assert.equal(await b.showTape(null as never), "");
  assert.equal(tapes().length, 0);
});

test("break: two at once", async () => {
  const { b, tapes } = brain();
  await Promise.all([b.showTape(reply()), b.showTape(reply())]);
  assert.equal(tapes().length, 1);
  await Promise.all([b.showTape(reply({ messageId: "a", threadRootId: "ra" })), b.showTape(reply({ messageId: "b", threadRootId: "rb" }))]);
  assert.equal(tapes().length, 3);
});

test("break: a restart in the middle", async () => {
  const { b, tapes, kv, world } = brain();
  world.failPost = true;
  assert.equal(await b.showTape(reply()), ""); // the post fails mid-way: nothing is marked as shown
  world.failPost = false;
  const again = brain();
  for (const [k, v] of kv) again.kv.set(k, v); // storage survives the restart
  assert.equal(await b.showTape(reply()), "No source given for: 34 users.");
  assert.equal(tapes().length, 1);
  await b.showTape(reply());
  assert.equal(tapes().length, 1);
  // A new instance over the same storage does not post it again.
  const fresh = brain();
  for (const [k, v] of kv) fresh.kv.set(k, v);
  await fresh.b.showTape(reply());
  assert.equal(fresh.tapes().length, 0);
});

test("break: a clock at a limit", async () => {
  const { b, tapes } = brain();
  const now = Date.now;
  try {
    Date.now = () => 8_640_000_000_000_000; // the largest time a Date can hold
    assert.equal(tapeLine("At 23:59 on 9999-12-31, 34 users signed up."), "No source given for: 34 users.");
    await b.showTape(reply());
    Date.now = () => 0;
    await b.showTape(reply());
    Date.now = () => -1;
    await b.showTape(reply());
  } finally { Date.now = now; }
  assert.equal(tapes().length, 1);
});

test("break: odd characters", async () => {
  const odd = "\u0000​﻿ ３４ users ‮ 34 users \u{1F600} <script> 34 users `unclosed \uD800";
  assert.doesNotThrow(() => tapeLine(odd));
  const line = tapeLine("34‮ users @everyone **x**");
  assert.doesNotMatch(line, /[@*]/);
  const { b } = brain();
  await assert.doesNotReject(() => b.showTape(reply({ body: odd, spaceId: "s/../x?y" })));
});

test("quiet on real agent reports: patch sizes, test counts, names with numbers, plain talk", () => {
  for (const t of ["Files: `src/explain.ts` (new, +167), test (new, +222), intake (+7)", "npm test went from 1265/1265 to 1279/1279, with 14 new tests", "5 files changed, 885 insertions", "Runway 94 is done", "Step 2 of 5 done", "See section 3.", "Node 22 works", "In 2026 we ship", "clips at 200 characters", "3 allowed parts", "HTTP 503", "sprint 36 is next"]) assert.equal(tapeLine(t), "", t);
  for (const [t, w] of [["34 users signed up", /34 users/], ["It costs $5 a run", /\$5/], ["Load fell by 12%", /12%/], ["It took 40 minutes", /40 minutes/], ["We reached 120 customers", /120 customers/]] as const) assert.match(tapeLine(t), w);
});

test("an answer through an agent's seat reaches the check, a patch and a person's top-level post don't", async () => {
  const run = async (body: object) => {
    const calls: any[] = [], waits: Promise<unknown>[] = [];
    const stub = { idFromName: () => "x", get: () => new Proxy({}, { get: (_t, k) => async (a: unknown) => { calls.push([String(k), a]); return ""; } }) };
    await worker.fetch!(new Request("https://team.x.test/v1/spaces/s1/messages", { method: "POST", body: JSON.stringify(body) }) as never, { AGENT_ORG: "team", APEX_DOMAIN: "x.test", AGENT_KEY: "a", INTAKE: stub, AGENT_BRAIN: stub, HARBOR: { testFetch: async () => Response.json({ message: { id: "m9", author: { memberId: "g" } } }) } } as never, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never);
    await Promise.all(waits); return calls.filter((c) => c[0] === "showTape").map((c) => c[1]);
  };
  assert.deepEqual(await run({ threadRoot: "r1", body: "34 users signed up" }), [{ messageId: "m9", authorId: "g", body: "34 users signed up", spaceId: "s1", threadRootId: "r1" }]);
  assert.deepEqual(await run({ body: "34 users signed up" }), []); assert.deepEqual(await run({ threadRoot: "r1", body: "no numbers" }), []);
});
