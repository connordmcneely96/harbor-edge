import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { alertChannels, alertsLine, notify, ntfyRequest, pushoverRequest, telegramRequest, telegramChats, telegramDiagnose } from "../src/notify.ts";
import { command } from "../src/agent.ts";

const ntfy = { NTFY_TOPIC: "harbor-test-topic-xyz" };
const both = { ...ntfy, PUSHOVER_TOKEN: "t", PUSHOVER_USER: "u" };

describe("phone alerts (630T)", () => {
  test("off when nothing is set: no request, status says how to turn it on", async () => {
    assert.equal(ntfyRequest({}, { level: "high", title: "x", body: "y" }), null);
    assert.deepEqual(alertChannels({}), []);
    assert.deepEqual(await notify({}, { level: "high", title: "x", body: "y" }, () => { throw new Error("must not send"); }), []);
    assert.match(alertsLine({}), /^📭 Phone alerts off: add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID/);
  });

  test("ntfy gets the four levels as priorities 2 to 5, an ASCII title and the link", async () => {
    const pri = {};
    for (const level of ["quiet", "normal", "high", "emergency"]) pri[level] = ntfyRequest(ntfy, { level, title: "t", body: "b" }).headers.get("priority");
    assert.deepEqual(pri, { quiet: "2", normal: "3", high: "4", emergency: "5" });
    const r = ntfyRequest(ntfy, { level: "high", title: "🔴 Build checks failed: PR #41", body: "needs a look", url: "https://github.com/x/y/pull/41" });
    assert.equal(r.url, "https://ntfy.sh/harbor-test-topic-xyz");
    assert.equal(r.method, "POST");
    assert.equal(r.headers.get("title"), "Build checks failed: PR #41");
    assert.equal(r.headers.get("click"), "https://github.com/x/y/pull/41");
    assert.equal(await r.text(), "needs a look");
  });

  test("NTFY_TOKEN signs the request; a 429 without one says to add it", async () => {
    assert.equal(ntfyRequest(ntfy, { level: "normal", title: "t", body: "b" }).headers.get("authorization"), null);
    assert.equal(ntfyRequest({ ...ntfy, NTFY_TOKEN: " tk_abc " }, { level: "normal", title: "t", body: "b" }).headers.get("authorization"), "Bearer tk_abc");
    const r429 = async () => new Response("", { status: 429 });
    assert.deepEqual(await notify(ntfy, { level: "normal", title: "t", body: "b" }, r429), ["ntfy failed (429: rate-limited, add the NTFY_TOKEN secret)"]);
    assert.deepEqual(await notify({ ...ntfy, NTFY_TOKEN: "tk" }, { level: "normal", title: "t", body: "b" }, r429), ["ntfy failed (429)"]);
    assert.match(alertsLine(ntfy), /no NTFY_TOKEN/);
    assert.doesNotMatch(alertsLine({ ...ntfy, NTFY_TOKEN: "tk" }), /NTFY_TOKEN/);
  });

  test("Pushover emergency repeats every 5 minutes for an hour until acknowledged", async () => {
    const r = pushoverRequest(both, { level: "emergency", title: "L3 approval waiting", body: "b" });
    const f = new URLSearchParams(await r.text());
    assert.deepEqual([f.get("priority"), f.get("retry"), f.get("expire")], ["2", "300", "3600"]);
    assert.equal(new URLSearchParams(await pushoverRequest(both, { level: "quiet", title: "t", body: "b" }).text()).get("priority"), "-1");
  });

  test("sends to every channel and reports a failure instead of throwing", async () => {
    const seen = [];
    const out = await notify(both, { level: "normal", title: "t", body: "b" }, async (req) => {
      seen.push(new URL(req.url).host);
      if (seen.length === 2) throw new Error("offline");
      return new Response("ok");
    });
    assert.deepEqual(seen, ["ntfy.sh", "api.pushover.net"]);
    assert.equal(out[0], "ntfy sent");
    assert.match(out[1], /^Pushover failed \(Error: offline/);
    assert.equal(alertsLine({ ...both, NTFY_TOKEN: "tk" }), "📟 Phone alerts on: ntfy + Pushover.");
  });

  test("Telegram: needs token and chat; quiet arrives silent; Open button for https links", async () => {
    const tg = { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "-100777" };
    assert.equal(telegramRequest({ TELEGRAM_BOT_TOKEN: "123:abc" }, { level: "normal", title: "t", body: "b" }), null);
    assert.deepEqual(alertChannels({ TELEGRAM_BOT_TOKEN: "123:abc" }), []);
    assert.deepEqual(alertChannels(tg), ["Telegram"]);
    const r = telegramRequest(tg, { level: "quiet", title: "Kurt posted in #team", body: "Open Rowboat to see it.", url: "https://lld-team.example.com" });
    assert.equal(r.url, "https://api.telegram.org/bot123:abc/sendMessage");
    const j = JSON.parse(await r.text());
    assert.equal(j.chat_id, "-100777");
    assert.equal(j.text, "\u2693 Kurt posted in #team\nOpen Rowboat to see it.");
    assert.equal(j.disable_notification, true);
    assert.deepEqual(j.reply_markup, { inline_keyboard: [[{ text: "Open", url: "https://lld-team.example.com" }]] });
    const loud = JSON.parse(await telegramRequest(tg, { level: "high", title: "PR ready", body: "b" }).text());
    assert.equal(loud.disable_notification, false);
    assert.equal(loud.reply_markup, undefined);
    assert.deepEqual(await notify(tg, { level: "normal", title: "t", body: "b" }, async () => new Response("{}")), ["Telegram sent"]);
  });

  test("telegramChats lists the groups the bot has seen, once each", async () => {
    const updates = { result: [
      { my_chat_member: { chat: { id: -100777, title: "Connor and Kurt" } } },
      { message: { chat: { id: -100777, title: "Connor and Kurt" } } },
      { message: { chat: { id: 42, first_name: "Connor" } } },
    ] };
    assert.deepEqual(await telegramChats({ TELEGRAM_BOT_TOKEN: "x" }, async () => Response.json(updates)), [{ id: "-100777", title: "Connor and Kurt" }, { id: "42", title: "Connor" }]);
    assert.deepEqual(await telegramChats({}, async () => { throw new Error("must not call"); }), []);
    assert.deepEqual(await telegramChats({ TELEGRAM_BOT_TOKEN: "x" }, async () => { throw new Error("offline"); }), []);
  });

  test("telegramDiagnose names the actual problem", async () => {
    const env = { TELEGRAM_BOT_TOKEN: "x" };
    const reply = (me, up) => async (r) => Response.json(new URL(r.url).pathname.endsWith("/getMe") ? me : up);
    assert.match(await telegramDiagnose(env, reply({ ok: false, error_code: 401 })), /^Telegram rejected the bot token \(401\)/);
    assert.match(await telegramDiagnose(env, reply({ ok: true, result: { username: "lld_harbor_bot" } }, { ok: false, description: "Conflict: can't use getUpdates method while webhook is active" })), /token works \(@lld_harbor_bot\).*webhook is active/);
    assert.match(await telegramDiagnose(env, reply({ ok: true, result: { username: "lld_harbor_bot" } }, { ok: true, result: [] })), /send \/start@lld_harbor_bot there/);
    assert.equal(await telegramDiagnose({}), "No TELEGRAM_BOT_TOKEN is set.");
  });

  test('"@LLD Agent alert test" is a command', () => {
    assert.equal(command("@LLD Agent alert test", "LLD Agent"), "alerttest");
    assert.equal(command("test alert please"), "alerttest");
    assert.equal(command("alert the team about the test"), null);
  });
});
