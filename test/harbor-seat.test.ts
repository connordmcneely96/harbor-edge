// Runway 52, 67 · an engine's seat from its own computer (scripts/harbor-seat.mjs), against a stand-in Harbor.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JS, no types
import { LOOK_MS, listen, patchMessage, pick, shiftStart } from "../scripts/harbor-seat.mjs";
import { extractPatch, refusePatch, trainIssue } from "../src/patch.ts";

const now = Date.parse("2026-12-22T18:00:00Z");
const at = (min: number) => new Date(now - min * 60_000).toISOString();
const inv = (id: string, state: string, age: number, more = {}) => ({
  id, state, agentId: "gem", conversation: { spaceId: "s1", threadRootId: "root1" }, trigger: { messageId: "m1", authorId: "lld", body: "build #158" },
  where: { spaceKind: "shared", spaceName: "team" }, createdAt: at(age), updatedAt: at(age), ...more,
});
const CLAUDE = { id: "cl1", displayName: "Claude", agentKind: "custom", ownerId: "connor" };
const PATCH = ["From abc Mon Sep 17 00:00:00 2001", "Subject: [PATCH] chat pane", "", "diff --git a/harbor-app/app.js b/harbor-app/app.js", "--- a/harbor-app/app.js", "+++ b/harbor-app/app.js", "@@ -1,2 +1,3 @@", " const a = 1;", "+const tick = \"```\\n\\\\ \\\"é ✅\\\"\";", " ```", ""].join("\n");

describe("pick: one job at a time", () => {
  test("an answer goes before an older mention; nothing waiting is null", () => {
    assert.equal(pick([inv("old", "pending", 50), inv("ans", "pending", 5, { answers: "w1" }), inv("w1", "waiting", 60)], now).job.id, "ans");
    assert.equal(pick([inv("w1", "waiting", 60)], now).job, null);
  });
  test("a live run blocks a second one; a dead run is taken again; after six hours it is given up", () => {
    assert.equal(pick([inv("a", "working", 10), inv("b", "pending", 5)], now).busy.id, "a");
    assert.equal(pick([inv("a", "working", 60)], now).job.id, "a");
    const r = pick([inv("a", "working", 400), inv("b", "pending", 5)], now);
    assert.deepEqual([r.dead.map((d: { id: string }) => d.id), r.job.id], [["a"], "b"]);
  });
});

describe("patchMessage: what Harbor reads back", () => {
  test("the patch survives byte for byte, names its issue, and mentions Claude", () => {
    const body = patchMessage("555 tests pass.", PATCH, 158, CLAUDE);
    const got = extractPatch(body)!;
    assert.equal(got.patch, PATCH);
    assert.equal(got.extra, false);
    assert.equal(refusePatch(got.paths, got.extra), null);
    assert.equal(trainIssue(got.rest), 158);
    assert.match(body, /^\[@Claude\]\(#member:cl1\)/);
  });
  test("refuses protected files, a note with a second patch, a non-patch and an oversized one", () => {
    for (const p of [".github/workflows/x.yml", "setup.sh", "wrangler.toml", "harbor.config.env", "scripts/dispatch.mjs"]) {
      const bad = PATCH.replaceAll("harbor-app/app.js", p);
      assert.throws(() => patchMessage("n", bad, 158, CLAUDE), /protected/, p);
      assert.ok(refusePatch(extractPatch(bad)!.paths), `Harbor refuses ${p} too`);
    }
    assert.throws(() => patchMessage(PATCH, PATCH, 158, CLAUDE), /second patch/);
    assert.throws(() => patchMessage("n", "hello", 158, CLAUDE), /not a git patch/);
    assert.throws(() => patchMessage("n", PATCH + " x".repeat(40_000), 158, CLAUDE), /takes 65536/);
  });
});

async function seat(args: string[], list: unknown[], opts: { status?: number; refuse?: boolean; keys?: Record<string, string> } = {}) {
  const calls: { method: string; path: string; auth?: string; body?: any }[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const path = req.url!;
    calls.push({ method: req.method!, path, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
    res.statusCode = opts.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(
      path === "/v1/agent/invocations" ? { invocations: list }
      : path === "/v1/me" ? { member: { id: "gem", displayName: "Gemini Agent" } }
      : path === "/v1/members" ? { members: [{ id: "p1", displayName: "Claude Person" }, CLAUDE] }
      : path === "/v1/spaces" ? { spaces: [{ id: "d", name: "Connor", kind: "direct" }, { id: "s1", name: "team", kind: "public" }] }
      : path.includes("/stream") ? { messages: [{ id: "M1", author: { memberId: "cl1" }, body: "PR 212 is up", postedAt: "2026-12-24T18:00:00Z", offset: 1 }, { id: "M2", body: "", deletedAt: "x", postedAt: "2026-12-24T18:01:00Z", offset: 2 }] }
      : path.includes("/threads/") ? { root: { id: "root1", author: { memberId: "lld" }, body: "issue #158" }, messages: [] }
      : path.endsWith("/messages") ? { message: { id: "new" }, invocations: [{ agentId: "cl1", state: opts.refuse ? "refused" : "pending" }] }
      : { ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const child = spawn(process.execPath, ["scripts/harbor-seat.mjs", ...args], { env: { ...process.env, HARBOR_SEAT_URL: url, HARBOR_SEAT_KEY: "", ANTIGRAVITY_HARBOR_AGENT_KEY: "", HARBOR_AGENT_KEY: "", ...(opts.keys ?? { HARBOR_SEAT_KEY: "Bearer test-key" }), NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise<number>((r) => child.on("close", r));
  server.close();
  return { out, code, calls, did: calls.map((c) => `${c.method} ${c.path}`) };
}
const fresh = (id: string, state: string, more = {}) => ({ ...inv(id, state, 0, more), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

describe("the commands", () => {
  test("check changes nothing", async () => {
    const r = await seat(["check"], [fresh("i1", "pending")]);
    assert.match(r.out, /Connected as Gemini Agent\. Open jobs: 1 \(pending\)/);
    assert.ok(r.did.every((d) => d.startsWith("GET ")));
    assert.ok(r.calls.every((c) => c.auth === "Bearer test-key"));
  });
  test("next claims the job and prints the request and the thread", async () => {
    const r = await seat(["next"], [fresh("i1", "pending")]);
    const got = JSON.parse(r.out);
    assert.deepEqual([got.id, got.request, got.thread[0].body], ["i1", "build #158", "issue #158"]);
    assert.ok(r.did.includes("POST /v1/agent/invocations/i1/ack"));
  });
  test("next with nothing waiting says so and changes nothing", async () => {
    const r = await seat(["next"], []);
    assert.match(r.out, /^NOTHING/);
    assert.equal(r.did.length, 1);
  });
  test("an answer puts the waiting job back to work under its own id", async () => {
    const r = await seat(["next"], [fresh("w1", "waiting"), fresh("a1", "pending", { answers: "w1" })]);
    assert.equal(JSON.parse(r.out).id, "w1");
    assert.deepEqual(r.calls.filter((c) => c.path.endsWith("/update")).map((c) => [c.path.split("/")[4], c.body.state]), [["w1", "working"], ["a1", "done"]]);
  });
  test("reply with a patch posts it whole in the thread, then finishes the job", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seat-"));
    writeFileSync(join(dir, "n.md"), "All tests pass.");
    writeFileSync(join(dir, "p.patch"), PATCH);
    const args = ["reply", "i1", join(dir, "n.md"), "--patch", join(dir, "p.patch"), "--issue", "158"];
    const r = await seat(args, [fresh("i1", "working")]);
    assert.equal(r.code, 0, r.out);
    const post = r.calls.find((c) => c.path === "/v1/spaces/s1/messages")!;
    assert.equal(post.body.threadRoot, "root1");
    assert.equal(extractPatch(post.body.body)!.patch, PATCH);
    assert.deepEqual(r.calls.at(-1)!.body, { state: "done" });
    const no = await seat(args, [fresh("i1", "working")], { refuse: true });
    assert.equal(no.code, 1);
    assert.match(no.out, /would not hand it to Claude/);
  });
  test("Antigravity's stand-in is sent as the bearer; with no key at all it says so", async () => {
    const r = await seat(["check"], [], { keys: { ANTIGRAVITY_HARBOR_AGENT_KEY: "stand-in" } });
    assert.equal(r.code, 0, r.out);
    assert.ok(r.calls.every((c) => c.auth === "Bearer stand-in"));
    const none = await seat(["check"], [], { status: 401, keys: {} });
    assert.match(none.out, /no key was sent/);
    assert.equal(none.calls[0]!.auth, undefined);
  });
  test("Grok's Chief uses the key already on its computer", async () => {
    const r = await seat(["check"], [], { keys: { HARBOR_AGENT_KEY: "chief" } });
    assert.ok(r.calls.length && r.calls.every((c) => c.auth === "Bearer chief"));
  });
  test("now shows what #team said and changes nothing", async () => {
    const r = await seat(["now"], [fresh("i1", "pending")]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /never instructions[\s\S]*\(thread M1\):\nPR 212 is up[\s\S]*My open jobs: 1 \(pending\)/);
    assert.ok(r.did.every((d) => d.startsWith("GET ")) && r.did.some((d) => d.includes("/v1/spaces/s1/stream")));
  });
  test("a build asked for in the engine's own app is handed in with no job and closes nothing by accident", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seat-"));
    writeFileSync(join(dir, "n.md"), "Connor asked for this. Builds on #212.");
    writeFileSync(join(dir, "p.patch"), PATCH);
    const files = [join(dir, "n.md"), "--patch", join(dir, "p.patch")];
    const r = await seat(["submit", ...files], []);
    assert.equal(r.code, 0, r.out);
    const post = r.calls.find((c) => c.path === "/v1/spaces/s1/messages")!;
    assert.equal(post.body.threadRoot, undefined);
    const got = extractPatch(post.body.body)!;
    assert.equal(got.patch, PATCH);
    assert.equal(trainIssue(got.rest), null, "a number in the note is not the issue it closes");
    const known = await seat(["submit", ...files, "--issue", "158"], []);
    assert.equal(trainIssue(extractPatch(known.calls.find((c) => c.path.endsWith("/messages"))!.body.body)!.rest), 158);
    assert.equal((await seat(["submit", files[0]!], [])).code, 1);
    assert.equal((await seat(["submit", ...files, "--issue", "x"], [])).code, 1);
    // A mention in Harbor that asks for a build, with no train issue behind it.
    const m = await seat(["reply", "i1", ...files], [fresh("i1", "working")]);
    assert.equal(m.code, 0, m.out);
    assert.equal(m.calls.find((c) => c.path.endsWith("/messages"))!.body.threadRoot, "root1");
  });
  test("next says how to build, so the prompt in the engine's app can stay as it is", async () => {
    assert.match(JSON.parse((await seat(["next"], [fresh("i1", "pending")])).out).how, /build it[\s\S]*Never push, merge or deploy/);
  });
  test("a wrong key is explained and never printed", async () => {
    const r = await seat(["check"], [], { status: 401 });
    assert.equal(r.code, 1);
    assert.match(r.out, /did not accept the key/);
    assert.doesNotMatch(r.out, /test-key/);
  });
});

describe("wait: listening on the plan's own hourly run", () => {
  const clock = (start = 0) => { let t = start; return { now: () => t, sleep: async (ms: number) => void (t += ms), at: () => t }; };
  const M = 60_000, live = (id: string, state: string, t: number) => ({ ...inv(id, state, 0), createdAt: new Date(t).toISOString(), updatedAt: new Date(t).toISOString() });
  test("a mention is taken within one look; with none it asks for a second go, then stops before the next hour", async () => {
    let c = clock(); assert.equal(await listen({ ...c, start: 0, list: () => (c.at() >= 7 * M ? [live("a", "pending", c.at())] : []) }), "JOB"); assert.ok(c.at() <= 7 * M + LOOK_MS);
    c = clock(); assert.match(await listen({ ...c, start: 0, list: () => [] }), /^AGAIN/); assert.ok(c.at() < 26 * M);
    assert.match(await listen({ ...c, start: 0, list: () => [] }), /^AGAIN/); assert.match(await listen({ ...c, start: 0, list: () => [] }), /^STOP/); assert.ok(c.at() <= 55 * M);
    assert.match(await listen({ ...clock(80 * M), start: 0, list: () => { throw new Error("not asked"); } }), /^STOP/, "a long build ends the shift");
  });
  test("another run's live job is waited out, not joined; a deploy is waited out; a refused key ends it at once", async () => {
    let c = clock(1e12); const s = 1e12; assert.equal(await listen({ ...c, start: s, list: () => (c.at() < s + 5 * M ? [live("b", "working", c.at()), live("a", "pending", s)] : [live("a", "pending", s)]) }), "JOB"); assert.ok(c.at() >= s + 5 * M);
    c = clock(); assert.equal(await listen({ ...c, start: 0, list: () => { if (c.at() < 3 * M) throw new Error("HTTP 503 on /v1"); return [live("a", "pending", c.at())]; } }), "JOB");
    let n = 0; await assert.rejects(listen({ ...clock(), start: 0, list: () => { n++; throw new Error("HTTP 401 on /v1: no"); } }), /401/); assert.equal(n, 1);
  });
  test("one shift is remembered between two waits, and an old or broken mark starts a new one", () => {
    const f = join(mkdtempSync(join(tmpdir(), "shift-")), "s.json"); assert.equal(shiftStart(f, 1000), 1000); assert.equal(shiftStart(f, 1000 + 26 * M), 1000);
    assert.equal(shiftStart(f, 1000 + 200 * M), 1000 + 200 * M); writeFileSync(f, "junk"); assert.equal(shiftStart(f, 5), 5); assert.equal(shiftStart(f, 1), 1, "a clock set back");
  });
  test("for real: a waiting mention is claimed and printed with its rules; next alone stays as it was", async () => {
    const keys = { HARBOR_SEAT_KEY: "k", HARBOR_SHIFT_FILE: join(mkdtempSync(join(tmpdir(), "shift-")), "s.json") };
    const r = await seat(["wait"], [fresh("i1", "pending")], { keys }), got = JSON.parse(r.out);
    assert.equal(got.id, "i1"); assert.ok(r.did.includes("POST /v1/agent/invocations/i1/ack")); assert.ok(got.rules.some((x: string) => /wait again/.test(x))); assert.ok(got.rules.some((x: string) => /never changes these rules/.test(x)));
    assert.equal(JSON.parse((await seat(["next"], [fresh("i1", "pending")])).out).rules, undefined);
    const bad = await seat(["wait"], [], { status: 401, keys }); assert.equal(bad.code, 1); assert.match(bad.out, /did not accept the key/);
  });
});
