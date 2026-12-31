// Runs Harbor's alert code inside workerd, the runtime Cloudflare uses. Node accepts things Cloudflare refuses: on 29 Dec 2026
// every alert failed in production while the Node tests were green.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild"; // both come with wrangler

const root = fileURLToPath(new URL("../", import.meta.url));

/** Bundle `code` as the Worker is bundled, and run it in workerd. Throws with the runtime's own words when it fails. */
async function inWorkerd(code: string): Promise<void> {
  const out = await build({ stdin: { contents: code, resolveDir: root, loader: "ts" }, bundle: true, format: "esm", write: false, external: ["node:*"] });
  const date = /compatibility_date = "([^"]+)"/.exec(readFileSync(join(root, "wrangler.toml"), "utf8"))![1]!, dir = mkdtempSync(join(tmpdir(), "harbor-rt-"));
  try {
    writeFileSync(join(dir, "w.mjs"), out.outputFiles[0]!.text);
    writeFileSync(join(dir, "c.capnp"), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(name = "main", worker = (modules = [(name = "w", esModule = embed "w.mjs")], compatibilityDate = "${date}", compatibilityFlags = ["nodejs_compat"]))]);`);
    execFileSync(join(root, "node_modules/.bin/workerd"), ["test", join(dir, "c.capnp")], { stdio: "pipe", timeout: 60_000 }); // throws with the runtime's own words when it fails
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("an alert is signed, encrypted and sent in Cloudflare's own runtime", () => inWorkerd(`import assert from "node:assert/strict";
import { sendPush, newVapid, b64u } from "./src/push.ts";
export default { async test() {
  const k = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))), auth: b64u(crypto.getRandomValues(new Uint8Array(16))), memberId: "m", at: 0 };
  const keys = await newVapid(), got = [];
  const go = (status) => sendPush(sub, "hello", keys, "https://a.example", true, async (r) => { got.push([r.method, r.headers.get("content-encoding"), r.headers.get("authorization").slice(0, 8), (await r.arrayBuffer()).byteLength]); return new Response(null, { status, headers: status === 302 ? { location: "https://b.example" } : {} }); });
  assert.deepEqual([await go(201), await go(302), await go(403)], ["sent", "failed: HTTP 302", "failed: HTTP 403"]);
  assert.deepEqual(got[0], ["POST", "aes128gcm", "vapid t=", 108]);
} };`));
test("Antigravity's start is accepted by Cloudflare's own runtime", () => inWorkerd(`import assert from "node:assert/strict";
import { starter, startAntigravity } from "./src/antigravity.ts";
export default { async test() {
  const s = starter({ ANTIGRAVITY_API_KEY: "AQ.test-google-key-000000", ANTIGRAVITY_SEAT_KEY: "rbk_x", AGENT_ORG: "team", APEX_DOMAIN: "spaces.x.test" }), got = [];
  const id = await startAntigravity(s, async (r) => { got.push([r.method, r.headers.get("x-goog-api-key").length, (await r.json()).agent ?? "credential"]); return got.length === 1 ? new Response("{}") : Response.json({ id: "i1", status: "in_progress" }); });
  assert.equal(id, "i1"); assert.deepEqual(got, [["POST", 25, "credential"], ["POST", 25, "antigravity-preview-09-2026"]]);
} };`));
test("no source file asks for a redirect mode Cloudflare refuses", () => {
  for (const f of readdirSync(new URL("../src/", import.meta.url))) if (f.endsWith(".ts")) assert.doesNotMatch(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8"), /redirect:\s*["']error["']/, f);
});

test("seat rights classify a call in Cloudflare's own runtime", () => inWorkerd(`import assert from "node:assert/strict";
import { check } from "./src/seat-rights.ts";
export default { async test() {
  assert.equal(check({ who: "Grok", method: "POST", path: "//V1/spaces/s/messages", body: '{"body":"x"}' }).ok, true);
  assert.equal(check({ who: "Grok", method: "POST", path: "/v1/spaces/s/MERGE", body: "{}" }).ok, false);
} };`));

test("the trust ladder's names, levels and command run in Cloudflare's own runtime", () => inWorkerd(`import assert from "node:assert/strict";
import { trustLadder, trustCommand, trustRows, parseTrustCommand, failedCheck } from "./src/trust.ts";
export default { async test() {
  // A tiny in-memory stand-in for the Durable Object's SQLite: it only has to answer "nothing stored" and take writes.
  const sql = { exec: () => ({ toArray: () => [] }) };
  const t = trustLadder(sql, () => 1_800_000_000_000);
  const members = [{ id: "m-p", displayName: "Connor", kind: "person" }, { id: "m-a", displayName: "Claude", kind: "agent" }];
  assert.deepEqual(parseTrustCommand("@LLD Agent trust Claude 3"), { agent: "Claude", level: 3 });
  assert.equal(parseTrustCommand("trust \\u202Eclaude 3")?.level, 3); // parsed; the hidden mark is refused when matched
  assert.match(trustCommand(t, "trust \\u202Eclaude 3", "m-p", members, "Connor"), /No agent called/);
  assert.match(trustCommand(t, "trust Claude 2", "m-a", members, "Connor"), /^Refused: an agent cannot/);
  assert.deepEqual(trustRows(t, members).map((r) => [r.name, r.state, r.level]), [["Claude", "none", 1]]);
  assert.equal(failedCheck(t, { branch: "claude/issue-1", members, cause: "environment", eventId: "e" }).verdict, "machine");
} };`));
