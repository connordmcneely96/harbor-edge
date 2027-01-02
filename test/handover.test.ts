// Runway 139, part 2: the hand-over page, filled from the attempt record.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { HANDOVER_MARK, WORDS_MAX, buildHandover, faultKey, handoverIntent, sameFaultTwice } from "../src/handover.ts";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { attemptsFor } from "../src/attempts.ts";
import type { Attempt, AttemptSql } from "../src/attempts.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const row = (o: Partial<Attempt> = {}): Attempt => ({ repo: "o/r", issue: 5, agent: "claude", at: NOW - 1000, outcome: "failed", why: "builder stopped with an error after tests", ...o });
const page = (attempts: Attempt[] | null, o: Record<string, unknown> = {}) => buildHandover({ repo: "o/r", issue: 5, title: "Add a button", attempts, now: NOW, ...o });

describe("the same fault twice", () => {
  test("same message twice stops the order", () => {
    const h = page([row({ at: NOW - 1 }), row({ at: NOW - 2 })]);
    assert.equal(h.stop, true);
    assert.match(h.text, /needs from a person:\*\* yes/);
    assert.match(h.text, /Stop\. A person decides/);
  });
  test("two different faults are not the second try", () => {
    const h = page([row({ why: "missing file a.ts" }), row({ why: "tests failed" })]);
    assert.equal(h.stop, false);
    assert.match(h.text, /Start at the unfinished step/);
  });
  test("pull request numbers do not make a fault different", () => {
    assert.equal(faultKey("pull request 5 closed without merging"), faultKey("pull request 9 closed without merging"));
    assert.equal(sameFaultTwice([row({ why: "pull request 5 closed without merging" }), row({ why: "pull request 9 closed without merging" })]) !== null, true);
  });
  test("a try that worked between, no reason, one try or an unreadable record are not the same fault", () => {
    assert.equal(sameFaultTwice([row(), row({ outcome: "worked", why: "pull request 3 merged" })]), null);
    assert.equal(sameFaultTwice([row({ why: "no reason written" }), row({ why: "no reason written" })]), null);
    assert.equal(sameFaultTwice([row()]), null);
    assert.equal(sameFaultTwice([]), null);
    assert.equal(sameFaultTwice(null), null);
  });
});

describe("the page", () => {
  test("done needs a link that exists; a link that does not, or could not be checked, is left out and said", () => {
    const rows = [row({ outcome: "worked", why: "pull request 3 merged" }), row({ outcome: "worked", why: "pull request 4 merged", at: NOW - 5 }), row({ outcome: "worked", why: "pull request 6 merged", at: NOW - 6 })];
    const h = page(rows, { pulls: { 3: true, 4: false, 6: null } });
    assert.match(h.text, /https:\/\/github\.com\/o\/r\/pull\/3/);
    assert.doesNotMatch(h.text, /pull\/4|pull\/6/);
    assert.match(h.text, /pull request 4 .*does not exist/);
    assert.match(h.text, /pull request 6 .*could not be checked/);
    assert.match(h.text, /redo pull request 3/); // finished work is "don't do again"
  });
  test("a worked row with no pull request is not done", () => {
    const h = page([row({ outcome: "worked", why: "something" })]);
    assert.match(h.text, /no link, so it is not counted as done/);
  });
  test("three different answers: none, could not read, and a private task", () => {
    assert.match(page([]).text, /tried and failed:\*\*\n {2}- not on record/);
    const bad = page(null);
    assert.match(bad.text, /could not read the record/);
    assert.equal(bad.tries, null);
    assert.equal(page([]).tries, 0);
    assert.doesNotMatch(bad.text, /not on record\n {2}- could/);
    const priv = page([row({ why: "details kept in its own thread" })], { private: true, title: "secret plan" });
    assert.doesNotMatch(priv.text, /secret plan/);
  });
  test("no key gets through", () => {
    const h = page([row({ why: "failed with ghp_abcdefghijklmnopqrstuvwxyz123456 in the log" })], { title: "use token abcdefgh12345678" });
    assert.doesNotMatch(h.text, /ghp_|abcdefgh12345678/);
  });
  test("under 400 words even with odd names and many tries; carries the mark", () => {
    const many = Array.from({ length: 5 }, (_, i) => row({ agent: "a".repeat(24), at: NOW - i, why: `fault ${i} ` + "word ".repeat(40) }));
    const h = page(many, { title: "<b>@all</b> `x` " + "long ".repeat(100) });
    assert.ok(h.words <= WORDS_MAX, String(h.words));
    assert.ok(h.text.startsWith(HANDOVER_MARK));
    assert.doesNotMatch(h.text.split("\n").slice(1).join("\n"), /[<>@`]/);
  });
  test("odd repo name is not put in a link", () => {
    const h = page([row({ outcome: "worked", why: "pull request 3 merged" })], { repo: "o/r) evil", pulls: { 3: true } });
    assert.doesNotMatch(h.text, /evil/);
  });
  test("a new agent can read the next step from the page alone", () => {
    assert.match(page([row({ why: "missing file a.ts" })]).text, /The next step:\*\* Start at the unfinished step, first deal with: missing file a\.ts/);
  });
});

describe("the command", () => {
  test("hand over #12", () => {
    assert.deepEqual(handoverIntent("hand over #12"), { issue: 12 });
    assert.deepEqual(handoverIntent("handover 7"), { issue: 7 });
    assert.equal(handoverIntent("hand over"), null);
    assert.equal(handoverIntent("hand over #12 and merge"), null);
  });
});

// The Worker's hook, with a GitHub that remembers its comments.
const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
function brain() {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: wrap(db), list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null } };
  const comments: Array<Record<string, unknown>> = [];
  const calls: Array<{ path: string; method: string; body: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET", body = String(init?.body ?? "");
    calls.push({ path: url.pathname, method, body });
    if (method === "POST" && url.pathname.endsWith("/comments")) { comments.push({ id: comments.length + 1, body: JSON.parse(body).body, author_association: "OWNER", user: { type: "User" } }); return Response.json({}); }
    if (method === "PATCH") { comments[Number(url.pathname.split("/").pop()) - 1]!.body = JSON.parse(body).body; return Response.json({}); }
    if (url.pathname.endsWith("/comments")) return Response.json(comments);
    if (url.pathname.endsWith("/issues/5")) return Response.json({ title: "Add a button" });
    return Response.json({});
  }) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", APEX_DOMAIN: "x.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r" } as never) as any;
  const alerts: unknown[] = [];
  b.alert = async (a: unknown) => { alerts.push(a); return []; };
  return { b, sql: wrap(db), comments, calls, alerts };
}
const stop = (id: number, why = "boom") => ({ action: "created", repository: { full_name: "o/r" }, issue: { number: 5, html_url: "i", labels: [{ name: "engine:claude" }] }, comment: { id, user: { login: "claude[bot]", type: "Bot" }, body: why === "boom" ? "**Claude encountered an error after 9m** — [View job](https://github.com/o/r/actions/runs/1)" : why, created_at: "2027-01-01T09:00:00Z", html_url: "u" + id } });

describe("the Worker's hook", () => {
  test("one build failing twice with the same message: one comment, edited, one card, ready off", async () => {
    const { b, comments, calls, alerts } = brain();
    await b.onGitHub("issue_comment", "d1", stop(1));
    assert.equal(comments.length, 1);
    assert.equal(alerts.length, 0); // one try is not a stop
    assert.equal(calls.some((c) => c.method === "DELETE"), false);
    await b.onGitHub("issue_comment", "d2", stop(2));
    assert.equal(comments.length, 1); // edited, not a second comment
    assert.match(String(comments[0]!.body), /Stop\. A person decides/);
    assert.equal(alerts.length, 1);
    assert.ok(calls.some((c) => c.method === "DELETE" && c.path === "/repos/o/r/issues/5/labels/ready"));
    await b.onGitHub("issue_comment", "d3", stop(2)); // the same comment again
    await b.onGitHub("issue_comment", "d4", stop(3)); // a third stop: still one card
    assert.equal(comments.length, 1);
    assert.equal(alerts.length, 1);
  });
  test("two different faults: no card, no label change", async () => {
    const { b, comments, calls, alerts } = brain();
    await b.onGitHub("issue_comment", "d1", stop(1));
    await b.onGitHub("issue_comment", "d2", stop(2, "**Claude encountered an error after 3m** — [View job](https://github.com/o/r/actions/runs/2)"));
    assert.equal(comments.length, 1);
    assert.match(String(comments[0]!.body), /Start at the unfinished step/);
    assert.equal(alerts.length, 0);
    assert.equal(calls.some((c) => c.method === "DELETE"), false);
  });
  test("two events at once make one comment; a stranger's copy of the mark is not ours", async () => {
    const { b, comments } = brain();
    comments.push({ id: 1, body: "<!-- harbor-handover -->\nfake", author_association: "NONE", user: { type: "User" } });
    await b.onGitHub("issue_comment", "d1", stop(1));
    const [x, y] = await Promise.all([b.postHandover("o/r", 5), b.postHandover("o/r", 5)]);
    assert.ok([x, y].includes("busy"));
    assert.equal(comments.length, 2);
  });
  test("parked with no tries on record posts nothing; the command shows the page", async () => {
    const { b, comments, sql } = brain();
    assert.equal(await b.postHandover("o/r", 5, true), "nothing on record");
    assert.equal(comments.length, 0);
    assert.deepEqual(attemptsFor(sql, "o/r", 5), []);
    const text = await b.handoverReply(5);
    assert.match(text, /Goal:\*\* Add a button/);
    assert.doesNotMatch(text, /harbor-handover/);
  });
});

test("a person who starts it again after a stop is not stopped for the old fault; a private task keeps its reasons (review)", () => {
  const row = (at: number) => ({ agent: "Claude", at, outcome: "failed", why: "the Zephyr price table did not load" }) as never;
  const base = { repo: "o/r", issue: 5, title: "x", attempts: [row(2), row(1)], now: 1_800_000_000_000 };
  assert.equal(buildHandover(base).stop, true);
  const again = buildHandover({ ...base, resumed: true }); assert.equal(again.stop, false); assert.match(again.text, /A person started this again/); assert.doesNotMatch(again.text, /- \*\*The next step:\*\* Stop/);
  const p = buildHandover({ ...base, private: true }); assert.doesNotMatch(p.text + p.fault, /Zephyr/i); assert.equal(p.stop, true);
});
