// Runway 298 to 301: deciding, starting, reviewing and alerts from inside the Harbor app.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { encryptFor, newVapid, pushHostOk, pushText, readSub, sendPush, vapidHeader, type PushSub } from "../src/push.ts";
import { chapterOf, checksWord, layOut } from "../src/review.ts";
import worker from "../src/worker.ts";
// @ts-expect-error plain browser module
import { cardText, livePoll, toneOf } from "../harbor-app/deck.js";
// @ts-expect-error plain browser module
import { placeFor, sharedText } from "../harbor-app/compose.js";
// @ts-expect-error plain browser module
import { patchLines, pullOf } from "../harbor-app/pull.js";
// @ts-expect-error plain browser module
import { pushBlock } from "../harbor-app/settings.js";

const read = (f: string) => readFileSync(new URL(`../harbor-app/${f}`, import.meta.url), "utf8");
const phone = () => { const e = createECDH("prime256v1"); e.generateKeys(); const auth = randomBytes(16); return { e, auth, sub: { endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: e.getPublicKey("base64url"), auth: auth.toString("base64url"), memberId: "m1", at: 0 } as PushSub }; };
/** The phone's half of RFC 8291, written apart from the code under test. */
function open(body: Uint8Array, e: ReturnType<typeof createECDH>, auth: Buffer): string {
  const b = Buffer.from(body), salt = b.subarray(0, 16), sender = b.subarray(21, 21 + b[20]!), box = b.subarray(21 + b[20]!);
  const mac = (k: Buffer, ...d: Buffer[]) => createHmac("sha256", k).update(Buffer.concat(d)).digest(), one = Buffer.from([1]);
  const ikm = mac(mac(auth, e.computeSecret(sender)), Buffer.from("WebPush: info\0"), e.getPublicKey(), sender, one), prk = mac(salt, ikm);
  const d = createDecipheriv("aes-128-gcm", mac(prk, Buffer.from("Content-Encoding: aes128gcm\0"), one).subarray(0, 16), mac(prk, Buffer.from("Content-Encoding: nonce\0"), one).subarray(0, 12));
  d.setAuthTag(box.subarray(-16));
  const plain = Buffer.concat([d.update(box.subarray(0, -16)), d.final()]); assert.equal(plain.at(-1), 2); return plain.subarray(0, -1).toString();
}

describe("alerts from Harbor itself (300)", () => {
  test("only that phone can open the message, and each one is locked differently", async () => {
    const p = phone(), a = await encryptFor(p.sub, "Spec waiting ⚓"), b = await encryptFor(p.sub, "Spec waiting ⚓");
    assert.equal(open(a, p.e, p.auth), "Spec waiting ⚓"); assert.notDeepEqual(a, b);
    assert.throws(() => open(a, phone().e, p.auth));
  });
  test("the sender's note is signed, names the push service and runs out within a day", async () => {
    const k = await newVapid(), now = Date.UTC(2026, 11, 29), h = await vapidHeader("https://fcm.googleapis.com/a/b", k, "https://app.example.com", now);
    const [, head, claims, sig] = /t=([\w-]+)\.([\w-]+)\.([\w-]+), k=/.exec(h)!;
    assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: { kty: "EC", crv: "P-256", x: k.privateJwk.x!, y: k.privateJwk.y! }, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url")));
    const c = JSON.parse(Buffer.from(claims!, "base64url").toString()); assert.equal(c.aud, "https://fcm.googleapis.com"); assert.ok(c.exp * 1000 - now <= 86_400_000);
    assert.ok(!h.includes(k.privateJwk.d!));
  });
  test("only the browsers' own push services are ever called", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x"]) assert.ok(pushHostOk(ok), ok);
    for (const no of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://169.254.169.254/", "x"]) assert.equal(pushHostOk(no), false, no);
    const { sub } = phone(), keys = { p256dh: sub.p256dh, auth: sub.auth };
    assert.ok(readSub({ endpoint: sub.endpoint, keys }));
    for (const bad of [null, {}, { endpoint: sub.endpoint }, { endpoint: sub.endpoint, keys: { ...keys, auth: "AA" } }, { endpoint: "https://evil.example/", keys }]) assert.equal(readSub(bad), null);
  });
  test("a browser that left is forgotten, a hiccup is not, and quiet alerts stay off the phone", async () => {
    const { sub } = phone(), k = await newVapid(), go = (status: number) => sendPush(sub, "x", k, "https://a.example", false, async () => new Response(null, { status }));
    assert.deepEqual([await go(201), await go(410), await go(404), await go(500)], ["sent", "gone", "gone", "failed: HTTP 500"]);
    assert.equal(await sendPush(sub, "x", k, "https://a.example", false, async () => { throw new Error("down"); }), "failed: down");
    assert.equal(pushText({ level: "quiet", title: "a", body: "b" }), null);
    assert.equal(JSON.parse(pushText({ level: "high", title: "a", body: "b" })!).urgent, true);
  });
});

describe("the doors (299, 300)", () => {
  const env = { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", WEB_DOMAIN: "app.example.com" } as never, ctx = { waitUntil() {} } as never;
  const ask = (path: string, init: RequestInit = {}) => worker.fetch!(new Request(`https://lld-team.spaces.example.com${path}`, init) as never, env, ctx) as Promise<Response>;
  test("signed out gets nothing; writing needs our own page, JSON and a person", async () => {
    assert.equal((await ask("/api/v1/pull?repo=a/b&pr=1")).status, 401);
    assert.equal((await ask("/api/v1/push")).status, 401);
    assert.equal((await ask("/api/v1/pull?repo=a/b&pr=1", { method: "DELETE" })).status, 405);
    const post = (headers: Record<string, string>) => ask("/api/v1/push", { method: "POST", headers, body: "{}" });
    assert.equal((await post({ "content-type": "application/json" })).status, 403);
    assert.equal((await post({ origin: "https://evil.example", "content-type": "application/json" })).status, 403);
    assert.equal((await post({ origin: "https://app.example.com", "content-type": "text/plain" })).status, 415);
    assert.equal((await post({ origin: "https://app.example.com", "content-type": "application/json", authorization: "Bearer k" })).status, 403);
  });
});

describe("a pull request on a phone (299)", () => {
  const f = (filename: string, n = 1, patch = "@@ -1 +1 @@\n+x") => ({ filename, status: "modified", additions: n, deletions: 0, patch });
  test("the change comes first, then tests, words, settings, and what machines write", () => {
    assert.deepEqual(["src/a.ts", "test/a.test.ts", "AGENTS.md", ".github/workflows/ci.yml", "setup.sh", ".claude/skills/x/SKILL.md", "harbor-app/icon.png"].map(chapterOf), ["code", "tests", "docs", "setup", "made", "made", "made"]);
    const c = layOut([f("test/a.test.ts"), f("src/small.ts", 2), f("src/big.ts", 90), f("setup.sh", 500)]);
    assert.deepEqual(c.map((x) => [x.key, x.files.map((y) => y.path)]), [["code", ["src/big.ts", "src/small.ts"]], ["tests", ["test/a.test.ts"]], ["made", ["setup.sh"]]]);
    assert.equal(c[2]!.files[0]!.patch, null);
  });
  test("a private repo's code never leaves GitHub, and a cut file says how much was cut", () => {
    assert.ok(layOut([f("src/a.ts")], { secret: true }).every((c) => c.files.every((x) => x.patch === null)));
    const long = layOut([f("src/a.ts", 900, Array(900).fill("+x").join("\n"))])[0]!.files[0]!;
    assert.equal(long.patch!.split("\n").length + long.cut, 900); assert.ok(long.cut > 0);
    assert.match(readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8"), /const secret = p\.base\.repo\.private !== false;/, "unknown counts as private");
  });
  test("checks: red beats running beats green, and none is not a pass", () => {
    const done = (conclusion: string) => ({ status: "completed", conclusion });
    assert.equal(checksWord([done("success"), { status: "in_progress" }, done("failure")]), "failed");
    assert.equal(checksWord([done("success"), { status: "queued" }]), "running"); assert.equal(checksWord([done("success"), done("skipped")]), "passed"); assert.equal(checksWord([]), "none");
  });
  test("links and lines are read exactly", () => {
    assert.deepEqual(pullOf("https://github.com/o/r/pull/12/files"), { repo: "o/r", pr: 12 });
    for (const no of ["https://github.com/o/r/issues/12", "https://github.com.evil/o/r/pull/1", "https://github.com/o/r/pull/12x", null]) assert.equal(pullOf(no), null);
    assert.deepEqual(patchLines("@@ -1,2 +1,2 @@ fn()\n a\n-b\n+c\n\\ No newline at end of file").map((l: { kind: string; text: string }) => [l.kind, l.text]), [["jump", "fn()"], ["same", "a"], ["del", "b"], ["add", "c"]]);
  });
});

describe("the Decide deck and New (298, 299)", () => {
  const now = Date.UTC(2026, 11, 29), poll = (id: string, x = {}) => ({ id, body: "q", poll: { answers: [], expiresAt: "2027-01-10T00:00:00Z", ...x } });
  test("only the newest open buttons that Harbor tied to this card are shown", () => {
    const m = [poll("a"), poll("b"), poll("other"), poll("c", { endedAt: "2026-12-01T00:00:00Z" }), poll("d", { expiresAt: "2026-12-01T00:00:00Z" })];
    assert.equal(livePoll(m, ["a", "b", "c", "d"], now)?.id, "b"); assert.equal(livePoll(m, [], now), null); assert.equal(livePoll(m, undefined, now), null);
  });
  test("a spec shows the text above its buttons; a card shows its own message", () => {
    const m = [{ id: "c1", body: "card" }, { id: "s", body: "the spec" }, poll("p")];
    assert.equal(cardText({ kind: "spec" }, m, m[2]), "the spec"); assert.equal(cardText({ kind: "card", message: "c1" }, m, m[2]), "card"); assert.equal(cardText({ kind: "card", message: "zz" }, m, m[2]), "");
  });
  test("the way out is quiet; swiping never votes", () => {
    assert.deepEqual(["Build in harbor-edge", "Revise (re-draft)", "Skip", "Drop it"].map(toneOf), ["main", "plain", "quiet", "quiet"]);
    const js = read("deck.js"), scroll = js.slice(js.indexOf('addEventListener("scroll"'), js.indexOf("{ passive: true }"));
    assert.doesNotMatch(scroll, /cast|flush|gone/); assert.match(js, /pagehide/);
  });
  test("ideas go to #inbox, questions to #team, never to a direct message", () => {
    const s = [{ id: "1", name: "inbox", kind: "direct" }, { id: "2", name: "#Inbox", kind: "public" }, { id: "3", name: "team", kind: "public" }];
    assert.equal(placeFor("idea", s).id, "2"); assert.equal(placeFor("ask", s).id, "3"); assert.equal(placeFor("idea", []), null);
  });
  test("a share arrives once, without repeating itself", () => {
    assert.equal(sharedText("?title=A&text=A+https%3A%2F%2Fx.example&url=https%3A%2F%2Fx.example"), "A https://x.example"); assert.equal(sharedText("?new=1"), "");
  });
  test("why alerts can't be on is said in words", () => {
    assert.equal(pushBlock({ sw: true, push: true, permission: "default" }), null); assert.match(pushBlock({ sw: true, push: true, permission: "denied" })!, /settings/); assert.match(pushBlock({ sw: true, push: false })!, /can't take alerts/);
  });
  test("message text is never treated as HTML", () => { for (const f of ["rich.js", "deck.js", "compose.js", "pull.js", "settings.js"]) assert.doesNotMatch(read(f), /innerHTML|insertAdjacentHTML|outerHTML/, f); });
});
