// 638H: Rowboat activity → phone pings (who and where, never what was said); Harbor actions ping too.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";

function brainWith(env: Record<string, string>) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", PRIVATE_SPACES: "connors-space", ...env } as never) as unknown as IntakeBrain & Record<string, unknown>;
  const sent: { title: string; priority: string; body: string }[] = [];
  globalThis.fetch = (async (r: Request) => {
    sent.push({ title: r.headers.get("title") ?? "", priority: r.headers.get("priority") ?? "", body: await r.text() });
    return new Response("ok");
  }) as typeof fetch;
  Object.assign(brain, {
    harbor: async (_m: string, path: string) => {
      if (path === "/v1/me") return { member: { id: "agent" } };
      if (path === "/v1/spaces") return { spaces: [{ id: "s-team", name: "team", kind: "channel" }, { id: "s-mine", name: "Connor's Space", kind: "channel" }, { id: "s-dm", name: "dm", kind: "direct" }] };
      if (path === "/v1/members") return { members: [{ id: "m-kurt", displayName: "Kurt Smith" }, { id: "m-connor", displayName: "Connor Dale McNeely" }] };
      return {};
    },
  });
  return { brain, sent, kv };
}

describe("activity pings (638H)", () => {
  test("a reply in #team pings with who and where, never the text", async () => {
    const { brain, sent } = brainWith({ NTFY_TOPIC: "t" });
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-team", reply: true, authorId: "m-kurt" }), "sent");
    assert.deepEqual(sent[0], { title: "Kurt replied in #team", priority: "3", body: "Open Harbor to see it." });
  });
  test("reactions and button taps", async () => {
    const { brain, sent } = brainWith({ NTFY_TOPIC: "t" });
    await brain.onActivity({ kind: "reaction", spaceId: "s-team", emoji: "✅", authorId: "m-connor" });
    assert.equal(sent[0]!.title, "Connor reacted in #team"); // ntfy titles are ASCII; the emoji is dropped in the header
    const { brain: b2, sent: s2 } = brainWith({ NTFY_TOPIC: "t" });
    await b2.onActivity({ kind: "vote", spaceId: "s-team", authorId: "m-kurt" });
    assert.equal(s2[0]!.title, "Kurt tapped a button in #team");
  });
  test("private spaces, DMs and Harbor's own posts never ping", async () => {
    const { brain, sent } = brainWith({ NTFY_TOPIC: "t" });
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-mine", authorId: "m-connor" }), "private space");
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-dm", authorId: "m-kurt" }), "private space");
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "agent" }), "Harbor itself");
    assert.equal(sent.length, 0);
  });
  test("a burst in one space becomes one ping, then “+N more”", async () => {
    const { brain, sent, kv } = brainWith({ NTFY_TOPIC: "t" });
    await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "m-kurt" });
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "m-kurt" }), "batched");
    assert.equal(await brain.onActivity({ kind: "reaction", spaceId: "s-team", emoji: "👍", authorId: "m-connor" }), "batched");
    const k = kv.get("act:s-team") as { at: number; pending: number };
    kv.set("act:s-team", { ...k, at: k.at - 31_000 }); // 31 seconds later
    await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "m-kurt" });
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.title, "Kurt posted in #team (+2 more)");
  });
  test("status shows the last activity and what happened to it", async () => {
    const { brain, kv } = brainWith({ NTFY_TOPIC: "t" });
    assert.equal(await (brain as never as { lastActivityLine(): Promise<string> }).lastActivityLine(), "Activity pings: no Rowboat activity seen since the last reset.");
    await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "m-kurt" });
    assert.equal((kv.get("act:last") as { outcome: string }).outcome, "sent");
    assert.match(await (brain as never as { lastActivityLine(): Promise<string> }).lastActivityLine(), /^Activity pings: last message at \d\d:\d\dZ → sent\.$/);
  });
  test("a failed send is reported, not called sent", async () => {
    const { brain } = brainWith({ NTFY_TOPIC: "t" });
    globalThis.fetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "m-kurt" }), "ntfy failed (500)");
  });
  test("alert test with a bot token but no chat ID names the group to save", async () => {
    const { brain } = brainWith({ TELEGRAM_BOT_TOKEN: "123:abc" });
    globalThis.fetch = (async () => Response.json({ result: [{ my_chat_member: { chat: { id: -100777, title: "Connor and Kurt" } } }] })) as typeof fetch;
    assert.equal(await brain.testAlert("Connor"), "🧭 Telegram needs the chat ID. The bot can see: Connor and Kurt → -100777. Save the group's number as the TELEGRAM_CHAT_ID secret in GitHub, then run Deploy Harbor.");
  });
  test("one channel failing doesn't hide another that worked", async () => {
    const { brain } = brainWith({ NTFY_TOPIC: "t", TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "-1" });
    globalThis.fetch = (async (r: Request) => new Response("", { status: new URL(r.url).host === "ntfy.sh" ? 429 : 200 })) as typeof fetch;
    assert.equal(await brain.testAlert("Connor"), "🟡 Test alert: ntfy failed (429: rate-limited, add the NTFY_TOKEN secret), Telegram sent. Check your phone.");
  });
  test("alerts off: nothing is looked up or sent", async () => {
    const { brain, sent } = brainWith({});
    assert.equal(await brain.onActivity({ kind: "message", spaceId: "s-team", authorId: "m-kurt" }), "alerts off");
    assert.equal(sent.length, 0);
  });
});
