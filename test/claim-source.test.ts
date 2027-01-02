// No source, send it back (runway 147, part 2): the claim reader, the source reader, the thread rules and the path through a thread read.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { DAILY_CAP, FRESH_MS, PERSON_PREFIX, SENT_PREFIX, claimNotes, findClaim, hasSource } from "../src/claim-source.ts";
import type { BriefMsg } from "../src/handoff-brief.ts";

const NOW = 1_800_000_000_000;
const RUN = "https://github.com/o/r/actions/runs/123";
let n = 0;
const agent = (body: string, at = NOW - 60_000, to = "b", from = "a"): BriefMsg => ({ id: "m" + ++n, authorId: from, role: "agent", mentions: [to], body, at });
const person = (body = "go"): BriefMsg => ({ id: "m" + ++n, authorId: "p", role: "person", mentions: [], body, at: NOW - 90_000 });
const harbor = (body: string): BriefMsg => ({ id: "m" + ++n, authorId: "me", role: "harbor", mentions: [], body, at: NOW - 30_000 });

describe("findClaim", () => {
  test("a finished thing is a claim", () => {
    for (const t of ["Tests pass, please merge", "all tests are passing", "CI is green", "I merged it", "It's deployed", "The bug is fixed.", "I've verified this", "it works", "Merged."])
      assert.equal(findClaim(t).status, "claim", t);
  });
  test("the quote is just the claim, and is clean", () => {
    const r = findClaim("Tests pass, please merge @grok");
    assert.deepEqual(r, { status: "claim", claim: "Tests pass" });
  });
  test("questions, plans, denials, conditions, quotes, code and others' words are not claims", () => {
    for (const t of ["Do the tests pass?", "I will merge it", "tests do not pass", "tests don't pass yet", "merge it once tests pass", "if it works, deploy",
      'the doc says "tests pass"', "run `tests pass` first", "```\ntests pass\n```", "> tests pass", "Grok said tests pass", "it was deployed yesterday", "please verify", "a fixed width column", "- Done when: the upload tests pass", "**Return:** tests pass and merged"])
      assert.equal(findClaim(t).status, "nothing found", t);
  });
  test("could not read and nothing found are different", () => {
    for (const v of [undefined, null, 5, {}]) assert.deepEqual(findClaim(v), { status: "could not read" });
    assert.deepEqual(findClaim(""), { status: "nothing found" });
  });
  test("odd characters never reach the quote", () => {
    const r = findClaim("Tests pass‮ @here `x` <b>*_~");
    assert.equal(r.status, "claim");
    if (r.status === "claim") assert.doesNotMatch(r.claim, /[@`<>*_~‮]/);
  });
});

describe("hasSource", () => {
  test("a link to a pull request, issue, run, commit or file is a source", () => {
    for (const u of ["https://github.com/o/r/pull/7", "https://github.com/o/r/issues/7", RUN, "https://github.com/o/r/commit/abc1234", "https://github.com/o/r/blob/main/src/a.ts"])
      assert.equal(hasSource(`tests pass ${u}`), true, u);
  });
  test("a bare claim, a home page, http and a non-text are not", () => {
    for (const t of ["it works", "see https://github.com/o/r", "http://github.com/o/r/pull/7", "https://localhost/pull/7", "#12", 5, undefined]) assert.equal(hasSource(t), false, String(t));
  });
});

describe("claimNotes", () => {
  test("'Tests pass, please merge' from one agent to another: one send-back, with the claim in quotes", () => {
    const m = agent("Tests pass, please merge");
    const r = claimNotes([person(), m], false, NOW, 0);
    assert.equal(r.posts.length, 1);
    assert.ok(r.posts[0]!.startsWith(SENT_PREFIX));
    assert.match(r.posts[0]!, /"Tests pass"/);
    assert.ok(r.posts[0]!.endsWith(`(re ${m.id})`));
    assert.equal(r.posts[0]!.includes("\n"), false);
    assert.equal(r.posts[0]!.includes("@"), false);
  });
  test("the same with a link to the run: none; the link may be in the message it answers", () => {
    assert.deepEqual(claimNotes([agent(`Tests pass, please merge ${RUN}`)], false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([agent(`here is the run ${RUN}`, NOW - 90_000, "a", "b"), agent("Tests pass, please merge")], false, NOW, 0).posts, []);
  });
  test("the same message read again after a restart: none", () => {
    const m = agent("Tests pass, please merge");
    const first = claimNotes([m], false, NOW, 0).posts;
    assert.equal(first.length, 1);
    assert.deepEqual(claimNotes([m, harbor(first[0]!)], false, NOW, 1).posts, []);
    assert.deepEqual(claimNotes([m, m], false, NOW, 0).posts.length, 1); // given twice: once
  });
  test("an old thread, or a time that can't be read: none; the edge of 30 minutes", () => {
    assert.deepEqual(claimNotes([agent("Tests pass", NOW - 3 * 3600_000)], false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([{ ...agent("Tests pass"), at: undefined }], false, NOW, 0).posts, []);
    assert.equal(claimNotes([agent("Tests pass", NOW - FRESH_MS + 1)], false, NOW, 0).posts.length, 1);
    assert.equal(claimNotes([agent("Tests pass", NOW - FRESH_MS)], false, NOW, 0).posts.length, 0);
    assert.equal(claimNotes([agent("Tests pass", NOW + 5000)], false, NOW, 0).posts.length, 0); // from the future: can't be trusted
  });
  test("a person says it, a message to a person, a message to itself, a plain question: none", () => {
    assert.deepEqual(claimNotes([{ ...person("Tests pass, please merge"), at: NOW - 1000 }], false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([{ ...agent("Tests pass"), mentions: [] }], false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([agent("Tests pass", NOW - 1000, "a", "a")], false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([agent("Do the tests pass?")], false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([agent("Plan: build it, then tests will pass")], false, NOW, 0).posts, []);
  });
  test("a person's message starts over: an old claim before it is left alone", () => {
    assert.deepEqual(claimNotes([agent("Tests pass"), person()], false, NOW, 0).posts, []);
  });
  test("sent back twice: one line for a person, then silence", () => {
    const thread: BriefMsg[] = [];
    const step = (body: string) => {
      thread.push(agent(body));
      const r = claimNotes(thread, false, NOW, 0);
      for (const p of r.posts) thread.push(harbor(p));
      return r.posts;
    };
    assert.match(step("Tests pass")[0]!, /^↩️/);
    assert.match(step("Merged, done")[0]!, /^↩️/);
    const third = step("It works");
    assert.equal(third.length, 1); assert.ok(third[0]!.startsWith(PERSON_PREFIX));
    assert.deepEqual(step("Deployed"), []);
    assert.deepEqual(step("Fixed"), []);
    // a person wrote: the count starts over
    thread.push(person());
    assert.equal(step("Tests pass").length, 1);
  });
  test("two claims unanswered at once: each gets one reply and a third goes to a person", () => {
    const r = claimNotes([agent("Tests pass"), agent("Merged"), agent("Deployed")], false, NOW, 0);
    assert.equal(r.posts.length, 3);
    assert.ok(r.posts[2]!.startsWith(PERSON_PREFIX));
  });
  test("stopped by the loop guard, or a count that could not be read: none", () => {
    assert.deepEqual(claimNotes([agent("Tests pass")], true, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([agent("Tests pass")], false, NOW, null).posts, []);
    assert.deepEqual(claimNotes([agent("Tests pass")], false, NaN, 0).posts, []);
    assert.deepEqual(claimNotes(null as never, false, NOW, 0).posts, []);
    assert.deepEqual(claimNotes([], false, NOW, 0).posts, []);
  });
  test("at most 10 a day, at the edge", () => {
    assert.equal(claimNotes([agent("Tests pass")], false, NOW, DAILY_CAP - 1).posts.length, 1);
    assert.equal(claimNotes([agent("Tests pass")], false, NOW, DAILY_CAP).posts.length, 0);
    assert.equal(claimNotes([agent("Tests pass"), agent("Merged")], false, NOW, DAILY_CAP - 1).posts.length, 1);
  });
  test("a name with odd characters and a missing body don't break it", () => {
    assert.deepEqual(claimNotes([{ ...agent("x"), body: undefined }, { ...agent("x"), id: "" }], false, NOW, 0).posts, []);
    assert.equal(claimNotes([agent("Tests pass", NOW - 1000, "b‮", "a`")], false, NOW, 0).posts.length, 1);
  });
});

describe("through a thread read", () => {
  const brain = () => {
    const sql = new DatabaseSync(":memory:");
    const kv = new Map<string, unknown>();
    const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null } };
    return { b: new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", APEX_DOMAIN: "spaces.example.com", HARBOR: { testFetch: async () => Response.json({}) } } as never) as any, kv };
  };
  const msg = (id: string, author: string, mentions: string[], body: string, offset: number) => ({ id, author: { memberId: author }, mentions, body, offset, postedAt: new Date(Date.now() - 60_000).toISOString() });
  async function read(b: any, messages: unknown[]) {
    const posts: string[] = [];
    b.harbor = async (method: string, path: string, body?: { body?: string }) => {
      if (method === "POST") { posts.push(body?.body ?? ""); return {}; }
      return path.includes("/invocations") ? { invocations: [] } : { root: messages[0], messages: messages.slice(1) };
    };
    await b.loopSync("s", "r", { me: "me", agents: new Set(["a", "b", "me"]), names: new Map([["a", "Grok"], ["b", "Claude"]]) });
    return posts;
  }
  const root = msg("1", "kurt", ["a"], "do it", 1);
  const brief = "- Done when: x\n- Do not: y\n";
  test("one send-back, then none when read again; the day's count is kept", async () => {
    const { b, kv } = brain();
    const hop = msg("2", "a", ["b"], brief + "Tests pass, please merge", 2);
    const posts = await read(b, [root, hop]);
    assert.equal(posts.length, 1); assert.ok(posts[0]!.startsWith(SENT_PREFIX));
    assert.equal((kv.get("claimsrc") as { n: number }).n, 1);
    assert.deepEqual(await read(b, [root, hop, msg("3", "me", [], posts[0]!, 3)]), []);
  });
  test("with a link: nothing; a count that can't be read posts nothing", async () => {
    const { b, kv } = brain();
    assert.deepEqual(await read(b, [root, msg("2", "a", ["b"], brief + "Tests pass " + RUN, 2)]), []);
    kv.set("claimsrc", "garbage");
    assert.deepEqual(await read(b, [root, msg("2", "a", ["b"], brief + "Tests pass", 2)]), []);
  });
  test("a full day posts nothing more; a new day starts again", async () => {
    const { b, kv } = brain();
    const hop = msg("2", "a", ["b"], brief + "Tests pass", 2);
    kv.set("claimsrc", { day: new Date().toISOString().slice(0, 10), n: DAILY_CAP });
    assert.deepEqual(await read(b, [root, hop]), []);
    kv.set("claimsrc", { day: "2020-01-01", n: DAILY_CAP });
    assert.equal((await read(b, [root, hop])).length, 1);
  });
});

test("a pull request named by its number is a source; a bare number, or one inside a quote, is not (review)", () => {
  assert.equal(hasSource("PR #829 is merged"), true); assert.equal(hasSource("Fixed in pull request #7."), true);
  for (const t of ["#829 is merged", "`PR #829` merged", "> PR #829", "PR merged"]) assert.equal(hasSource(t), false, t);
});
