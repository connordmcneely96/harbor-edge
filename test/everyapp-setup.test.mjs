// 639H · EveryApp Gateway setup runner (scripts/everyapp-setup.mjs) and its workflow.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { channel, line, missingPermissions, outcome, ownerLink, redact, secretsIn, sendPrivately } from "../scripts/everyapp-setup.mjs";

const claim = {
  v: 1, type: "action_required", action: "claim_owner", message: "Create the owner account",
  data: { url: "https://apps.leadershiplegacydigital.com/setup#token=est_abcDEF123456789", expiresAt: "2026-11-10T00:00:00Z", waiting: true },
};

describe("the token's permissions are checked first", () => {
  const env = { CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" };
  const cf = (refuse, zone = true) => async (url) => {
    if (refuse.some((r) => url.includes(r))) return new Response("{}", { status: 403 });
    if (url.includes("/zones?name=")) return Response.json({ result: zone && url.endsWith("=example.com") ? [{ id: "z" }] : [] });
    return Response.json({ result: [] });
  };
  test("25 Dec: a token without D1 is named, before anything runs", async () => {
    assert.deepEqual(await missingPermissions(env, "apps.example.com", cf(["/d1/"])), ["Account · D1 · Edit"]);
  });
  test("every gap comes in one answer; a full token has none", async () => {
    assert.equal((await missingPermissions(env, "apps.example.com", cf(["/d1/", "/kv/", "/dns_records"]))).length, 3);
    assert.deepEqual(await missingPermissions(env, "apps.example.com", cf([])), []);
    assert.match((await missingPermissions(env, "apps.example.com", cf([], false)))[0], /Zone Resources/);
  });
  test("Cloudflare being down is not called a missing permission", async () => {
    assert.deepEqual(await missingPermissions(env, "apps.example.com", async () => { throw new Error("down"); }), []);
  });
  test("an error shows its reason, not only its first line", () => {
    assert.match(line({ type: "error", code: "X", message: "Couldn't check\nCloudflare refused to list its databases" }), /refused to list/);
  });
});

test("26 Dec: waiting for the owner account is not a failure; every other stop still is", () => {
  const waiting = { type: "action_required", action: "claim_owner" };
  assert.equal(outcome(2, waiting, true).exit, 0);
  assert.match(outcome(2, waiting, true).note, /installed.*24 hours/);
  assert.equal(outcome(2, waiting, false).exit, 2, "no link was sent, so nobody can finish");
  assert.equal(outcome(2, { type: "action_required", action: "cloudflare_login" }, true).exit, 2);
  assert.equal(outcome(1, { type: "error" }, true).exit, 1);
  assert.equal(outcome(null, null, false).exit, 1);
  assert.deepEqual(outcome(0, { type: "done" }, true), { exit: 0, note: null });
});

describe("owner link stays out of the log", () => {
  test("the claim link is found, masked and replaced", () => {
    assert.equal(ownerLink(claim), claim.data.url);
    assert.deepEqual([...secretsIn(claim)], [claim.data.url]);
    const printed = JSON.stringify(redact(claim)) + line(claim);
    assert.doesNotMatch(printed, /est_abc/);
    assert.doesNotMatch(printed, /#token=/);
    assert.match(JSON.stringify(redact(claim)), /\[sent to your phone\]/);
  });
  test("tokens and invite links anywhere in an event are caught; ordinary URLs are kept", () => {
    const ev = { type: "done", data: { gatewayUrl: "https://apps.example.com", next: ["invite: https://apps.example.com/invite/abc", "token epat_ZZZZyyyy1234"] } };
    const found = [...secretsIn(ev)];
    assert.equal(found.length, 2);
    assert.equal(redact(ev).data.gatewayUrl, "https://apps.example.com");
  });
  test("other events are not owner links", () => {
    assert.equal(ownerLink({ type: "action_required", action: "cloudflare_login", data: { url: "https://dash.cloudflare.com" } }), null);
    assert.equal(ownerLink({ type: "done", data: {} }), null);
  });
  test("log lines carry one status glyph and the headline only", () => {
    assert.equal(line({ type: "step", step: "setup.gateway", status: "ok", message: "Gateway up\ndetail" }), "🟢 setup.gateway ok: Gateway up");
    assert.match(line({ type: "error", code: "ZONE_NOT_FOUND", message: "x" }), /^🔴 ZONE_NOT_FOUND/);
  });
});

describe("private channel", () => {
  test("Telegram first, then ntfy, else none", () => {
    assert.equal(channel({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1", NTFY_TOPIC: "n" }), "telegram");
    assert.equal(channel({ TELEGRAM_BOT_TOKEN: "t", NTFY_TOPIC: "n" }), "ntfy");
    assert.equal(channel({}), null);
  });
  test("sends the link to Telegram's chat, not anywhere else", async () => {
    const calls = [];
    const via = await sendPrivately({ TELEGRAM_BOT_TOKEN: "bot1", TELEGRAM_CHAT_ID: "42" }, `link ${claim.data.url}`, async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true }; });
    assert.equal(via, "telegram");
    assert.equal(calls[0].url, "https://api.telegram.org/botbot1/sendMessage");
    assert.equal(calls[0].body.chat_id, "42");
  });
  test("ntfy uses the topic and its token", async () => {
    const calls = [];
    await sendPrivately({ NTFY_TOPIC: "my topic", NTFY_TOKEN: "tk" }, "x", async (url, init) => { calls.push({ url, init }); return { ok: true }; });
    assert.equal(calls[0].url, "https://ntfy.sh/my%20topic");
    assert.equal(calls[0].init.headers.Authorization, "Bearer tk");
  });
  test("a failed send throws (the run stops rather than losing the link)", async () => {
    await assert.rejects(sendPrivately({ NTFY_TOPIC: "n" }, "x", async () => ({ ok: false, status: 500 })), /ntfy answered 500/);
  });
});

describe("wiring", () => {
  const wf = readFileSync(".github/workflows/everyapp-setup.yml", "utf8");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  test("manual only, read-only token, pinned CLI, default domain", () => {
    assert.match(wf, /on:\n  workflow_dispatch:/);
    assert.doesNotMatch(wf, /\n  (push|pull_request|schedule):/);
    assert.match(wf, /permissions:\n  contents: read/);
    assert.match(wf, /default: "apps\.leadershiplegacydigital\.com"/);
    assert.match(pkg.config.everyappCli, /^\d+\.\d+\.\d+$/);
    assert.match(wf, /npm install -g "everyapp@\$v"/);
  });
  test("the setup step runs through the redacting script, never everyapp setup directly", () => {
    assert.match(wf, /node scripts\/everyapp-setup\.mjs --domain "\$DOMAIN"/);
    assert.doesNotMatch(wf, /everyapp setup/);
    assert.doesNotMatch(wf, /--force-dns|--yes|--allow-delete/);
  });
  test("skills are vendored with their license and source", () => {
    for (const s of ["everyapp", "build-every-app"]) {
      assert.ok(existsSync(`.claude/skills/${s}/SKILL.md`));
      assert.match(readFileSync(`.claude/skills/${s}/LICENSE`, "utf8"), /MIT License/);
      assert.match(readFileSync(`.claude/skills/${s}/VENDORED.md`, "utf8"), /5f19f30b/);
    }
  });
  test("the Gateway's MCP is on the agents' allowlist; its token is a secret", () => {
    assert.match(readFileSync("harbor.config.env", "utf8"), /^MCP_SERVERS=.*everyapp=https:\/\/apps\.leadershiplegacydigital\.com\/mcp/m);
    assert.match(readFileSync(".github/workflows/deploy.yml", "utf8"), /MCP_TOKEN_EVERYAPP: \$\{\{ secrets\.MCP_TOKEN_EVERYAPP \}\}/);
  });
});
