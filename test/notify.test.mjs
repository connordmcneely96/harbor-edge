import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { alertChannels, alertsLine, notify, ntfyRequest, pushoverRequest } from "../src/notify.ts";
import { command } from "../src/agent.ts";

const ntfy = { NTFY_TOPIC: "harbor-test-topic-xyz" };
const both = { ...ntfy, PUSHOVER_TOKEN: "t", PUSHOVER_USER: "u" };

describe("phone alerts (630T)", () => {
  test("off when nothing is set: no request, status says how to turn it on", async () => {
    assert.equal(ntfyRequest({}, { level: "high", title: "x", body: "y" }), null);
    assert.deepEqual(alertChannels({}), []);
    assert.deepEqual(await notify({}, { level: "high", title: "x", body: "y" }, () => { throw new Error("must not send"); }), []);
    assert.match(alertsLine({}), /^📭 Phone alerts off: add the NTFY_TOPIC secret/);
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
    assert.equal(alertsLine(both), "📟 Phone alerts on: ntfy + Pushover.");
  });

  test('"@LLD Agent alert test" is a command', () => {
    assert.equal(command("@LLD Agent alert test", "LLD Agent"), "alerttest");
    assert.equal(command("test alert please"), "alerttest");
    assert.equal(command("alert the team about the test"), null);
  });
});
