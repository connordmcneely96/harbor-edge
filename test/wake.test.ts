// Wake on mention (src/wake.ts): who is woken, once, without the message's words; and the gateway's part of it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WAKE_SUBJECT, canWake, mailTarget, mcpPostSpace, sendWake, sendWakeMail, wakeTarget, wakesFor } from "../src/wake.ts";
import worker from "../src/worker.ts";

const URL_ = "https://api2.cursor.sh/automations/webhook/r1";
const env = { GROK_WAKE_URL: URL_, GROK_WAKE_KEY: "crsr_abc" };
const inv = (id: string, agentId: string, state = "pending") => ({ id, agentId, state, conversation: { spaceId: "s1", threadRootId: "m1" } });
const members = [{ id: "g", displayName: "Chief of Staff - Grok", ownerId: "u" }, { id: "c", displayName: "Claude", ownerId: "u" }, { id: "p", displayName: "Grok Fan" }];

describe("who is woken", () => {
  test("only an accepted mention of the Grok agent: not refused, done or queued, not Claude, not a person", () => {
    const got = wakesFor([inv("1", "g"), inv("2", "g", "refused"), inv("3", "g", "queued"), inv("4", "c"), inv("5", "p"), inv("6", "g", "done")], members);
    assert.deepEqual(got.map((w) => w.id), ["1"]);
    assert.deepEqual(wakesFor(undefined as never, members), []);
  });
  test("off without both secrets, and only for a plain https address; a pasted header works", () => {
    assert.equal(wakeTarget({}, "grok"), null);
    assert.equal(wakeTarget({ GROK_WAKE_URL: URL_ }, "grok"), null);
    assert.equal(wakeTarget({ ...env, GROK_WAKE_URL: "http://x.test" }, "grok"), null);
    assert.equal(wakeTarget({ ...env, GROK_WAKE_URL: "https://u:p@x.test" }, "grok"), null);
    assert.deepEqual(wakeTarget({ GROK_WAKE_URL: ` ${URL_}\n`, GROK_WAKE_KEY: "Bearer crsr_abc\n" }, "grok"), { url: URL_, key: "crsr_abc" });
  });
  test("an MCP post names its Space; other calls and junk don't", () => {
    const call = (name: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { spaceId: "s9", body: "hi" } } });
    assert.equal(mcpPostSpace(call("post_message")), "s9");
    assert.equal(mcpPostSpace(`[${call("post_message")}]`), "s9");
    assert.equal(mcpPostSpace(call("read_thread")), null);
    assert.equal(mcpPostSpace("not json"), null);
  });
});

describe("the wake itself", () => {
  const wake = { engine: "grok" as const, id: "1", spaceId: "s1", threadRootId: "m1" };
  test("carries the thread, not the words, and the key only in the header", async () => {
    let req: Request | undefined;
    await sendWake(wakeTarget(env, "grok")!, wake, "https://h/s/s1/m/m1", async (r) => { req = r; return new Response('{"success":true}', { status: 200 }); });
    assert.equal(req!.headers.get("authorization"), "Bearer crsr_abc");
    const body = await req!.text();
    assert.deepEqual(JSON.parse(body), { source: "harbor", event: "mention", invocationId: "1", spaceId: "s1", threadRootId: "m1", link: "https://h/s/s1/m/m1" });
    assert.doesNotMatch(body, /crsr_/);
  });
  test("a refusal says what to fix, and never the key", async () => {
    for (const [status, why] of [[401, /key is wrong/], [400, /switched off/], [404, /address is wrong/], [429, /did not take it/], [302, /did not take it/]] as const) {
      await assert.rejects(sendWake(wakeTarget(env, "grok")!, wake, "l", async () => new Response("", { status })), (e: Error) => why.test(e.message) && !/crsr_/.test(e.message));
    }
  });
});

describe("the gateway", () => {
  const run = async (path: string, body: unknown, answer: Response, extra = {}) => {
    const calls: [string, unknown][] = [], waits: Promise<unknown>[] = [];
    const stub = (n: string) => ({ idFromName: () => n, get: () => new Proxy({}, { get: (_t, k) => async (a: unknown) => { calls.push([String(k), a]); } }) });
    const res = await worker.fetch!(new Request(`https://team.x.test${path}`, { method: "POST", body: JSON.stringify(body) }) as never, {
      AGENT_ORG: "team", APEX_DOMAIN: "x.test", AGENT_KEY: "a", ...env, ...extra, INTAKE: stub("intake"), AGENT_BRAIN: stub("brain"),
      HARBOR: { testFetch: async () => answer },
    } as never, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never);
    await Promise.all(waits);
    return { res, calls };
  };
  test("secrets reach the Worker from the deploy, never from the config file", () => {
    const deploy = readFileSync(".github/workflows/deploy.yml", "utf8"), setup = readFileSync("setup.sh", "utf8");
    for (const k of ["GROK_WAKE_URL", "GROK_WAKE_KEY", "GEMINI_WAKE_EMAIL", "ANTIGRAVITY_API_KEY", "ANTIGRAVITY_SEAT_KEY"]) {
      assert.ok(deploy.includes(`${k}: \${{ secrets.${k} }}`));
      assert.match(setup, new RegExp(`const keys = \\[[^\\]]*"${k}"`));
      assert.doesNotMatch(readFileSync("harbor.config.env", "utf8"), new RegExp(`^${k}=`, "m"));
    }
  });
  test("a post in the app hands its accepted mentions to intake; the answer is untouched", async () => {
    const answer = { message: { author: { memberId: "u" } }, invocations: [inv("1", "g")] };
    const { res, calls } = await run("/v1/spaces/s1/messages", { body: "x" }, Response.json(answer));
    assert.deepEqual(await res.json(), answer);
    assert.deepEqual(calls.find(([k]) => k === "wakeFor")?.[1], answer.invocations);
  });
  test("an agent's post over MCP asks about that Space; its stream is passed on as it came", async () => {
    const answer = new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } });
    const { res, calls } = await run("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_message", arguments: { spaceId: "s9", body: "x" } } }, answer);
    assert.equal(res, answer);
    assert.deepEqual(calls.find(([k]) => k === "wakeSpace")?.[1], "s9");
  });
  test("a failed post, or no secrets, wakes nobody", async () => {
    const body = { message: {}, invocations: [inv("1", "g")] };
    assert.equal((await run("/v1/spaces/s1/messages", {}, Response.json(body, { status: 403 }))).calls.some(([k]) => /^wake/.test(k)), false);
    assert.equal((await run("/v1/spaces/s1/messages", {}, Response.json(body), { GROK_WAKE_KEY: "" })).calls.some(([k]) => /^wake/.test(k)), false);
  });
});

describe("Gemini's wake: an email to the inbox its task watches", () => {
  const wake = { engine: "gemini" as const, id: "9", spaceId: "s1", threadRootId: "m1" };
  const mails: any[] = [];
  const genv = { GEMINI_WAKE_EMAIL: " me@example.com\n", WAKE_FROM: "harbor@example.org", WAKE_MAIL: { send: async (m: unknown) => void mails.push(m) } };
  test("a mention of the Gemini agent is a Gemini wake; the LLD Agent and a person are not", () => {
    const got = wakesFor([inv("1", "gem"), inv("2", "g"), inv("3", "lld"), inv("4", "fan"), inv("5", "gem", "refused")], [...members, { id: "gem", displayName: "Gemini Agent", ownerId: "u" }, { id: "lld", displayName: "LLD Agent", ownerId: "u" }, { id: "fan", displayName: "Gemini Fan" }]);
    assert.deepEqual(got.map((w) => [w.id, w.engine]), [["1", "gemini"], ["2", "grok"]]);
  });
  test("off without the inbox, the sender or the binding, and for anything that isn't one address", () => {
    assert.equal(canWake(genv, "gemini"), true);
    assert.equal(canWake(genv, "grok"), false);
    for (const bad of [{ GEMINI_WAKE_EMAIL: "" }, { GEMINI_WAKE_EMAIL: "a@b.c, d@e.f" }, { GEMINI_WAKE_EMAIL: "me" }, { WAKE_FROM: "" }, { WAKE_MAIL: undefined }]) assert.equal(mailTarget({ ...genv, ...bad }), null);
  });
  test("carries the thread, never the words", async () => {
    await sendWakeMail(mailTarget(genv)!, wake, "https://h/s/s1/m/m1");
    assert.equal(mails[0].to, "me@example.com");
    assert.deepEqual(mails[0].from, { email: "harbor@example.org", name: "Harbor" });
    assert.equal(mails[0].subject, WAKE_SUBJECT);
    for (const w of ["spaceId: s1", "threadRootId: m1", "invocationId: 9", "https://h/s/s1/m/m1"]) assert.ok(mails[0].text.includes(w));
  });
  test("a refusal says what to fix, and never the address", async () => {
    for (const [code, why] of [["E_SENDER_DOMAIN_NOT_CONFIGURED", /Onboard Domain/], ["E_RECIPIENT_PLAN_RESTRICTED", /not verified/], ["E_DELIVERY_FAILED", /was not sent, E_DELIVERY/]] as const) {
      const mail = { send: async () => { throw Object.assign(new Error("no me@example.com"), { code }); } };
      await assert.rejects(sendWakeMail(mailTarget({ ...genv, WAKE_MAIL: mail })!, wake, "l"), (e: Error) => why.test(e.message) && !e.message.includes("me@example.com"));
    }
  });
});

test("a mention of Antigravity is its own wake: never Gemini's email, and off without its keys", () => {
  assert.deepEqual(wakesFor([inv("1", "ag")], [{ id: "ag", displayName: "Antigravity", ownerId: "u" }]).map((w) => [w.engine, w.route]), [["antigravity", "api"]]);
  assert.equal(canWake({ GEMINI_WAKE_EMAIL: "a@b.co", WAKE_FROM: "h@b.co", WAKE_MAIL: { send: async () => {} } }, "antigravity"), false);
});
