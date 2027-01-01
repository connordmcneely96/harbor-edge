// #421 (runway 164, part 1): play an old event again on this computer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLocalUrl, listEvents, replayEvent, saveEvent, scrub, signBody } from "../scripts/replay-event.mjs";

test("proof: outside addresses and localhost look-alikes are refused", () => {
  for (const ok of ["http://localhost:8787/hook", "http://127.0.0.1:3000/a", "http://[::1]:8080/x", "https://localhost/hook"]) {
    assert.equal(isLocalUrl(ok), true, ok);
  }
  for (const bad of [
    "https://example.com/hook",
    "http://localhost.evil.com/hook",
    "http://127.0.0.1.evil.com/hook",
    "http://user:pass@localhost:8787/hook",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "",
  ]) {
    assert.equal(isLocalUrl(bad), false, bad);
  }
});

test("proof: nested tokens, keys, signatures, cookies, and emails are scrubbed", () => {
  const secretToken = "ghp_" + "abcdefghijklmnop1234567890";
  const input = {
    kind: "pull_request",
    nested: {
      headers: {
        authorization: "Bearer abc.def.ghi",
        cookie: "session=xyz",
        "x-hub-signature-256": "sha256=deadbeef",
      },
      note: "Contact dev@example.com with " + secretToken,
      api_key: "dummy-key-value",
    },
  };
  const { event: out, removed } = scrub(input);
  assert.ok(removed >= 5);
  const dump = JSON.stringify(out);
  assert.equal(dump.includes(secretToken), false);
  assert.equal(dump.includes("dev@example.com"), false);
  assert.equal(dump.includes("session=xyz"), false);
  assert.equal(dump.includes("deadbeef"), false);
  assert.equal(dump.includes("dummy-key-value"), false);
});

test("proof: empty REPLAY_SECRET stops replay and never prints secret", async () => {
  let called = false;
  const res = await replayEvent({
    event: { kind: "ping" },
    to: "http://localhost:8787/hook",
    secret: "",
    fetchImpl: async () => {
      called = true;
      return new Response("ok", { status: 200 });
    },
  });
  assert.equal(res.ok, false);
  assert.equal(called, false);
  assert.match(res.refused, /REPLAY_SECRET/);
  assert.throws(() => signBody("{}", ""), /REPLAY_SECRET/);
});

test("proof: a redirect to an outside address is not followed", async () => {
  let calls = 0;
  const res = await replayEvent({
    event: { kind: "ping" },
    to: "http://localhost:8787/hook",
    secret: "test-secret",
    fetchImpl: async () => {
      calls++;
      return new Response("", { status: 302, headers: { location: "https://evil.example/steal" } });
    },
  });
  assert.equal(calls, 1);
  assert.equal(res.ok, false);
  assert.equal(res.status, 302);
  assert.match(res.refused, /non-local/);
});

test("returns status and first 300 characters of response body", async () => {
  const longBody = "x".repeat(500);
  const res = await replayEvent({
    event: { kind: "ping" },
    to: "http://127.0.0.1:8787/hook",
    secret: "test-secret",
    fetchImpl: async (_url, opts) => {
      assert.equal(opts.redirect, "manual");
      assert.match(opts.headers["x-hub-signature-256"], /^sha256=[0-9a-f]{64}$/);
      return new Response(longBody, { status: 202 });
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, 202);
  assert.equal(res.preview.length, 300);
});

test("saveEvent scrubs before writing and listEvents reports kind, time, and size", () => {
  const dir = mkdtempSync(join(tmpdir(), "replay-421-"));
  try {
    const empty = listEvents(dir);
    assert.equal(empty.status, "nothing found");
    const file = join(dir, "ev1.json");
    const saved = saveEvent(file, { kind: "issues", time: "2026-12-30T10:00:00Z", email: "a@b.com" });
    assert.equal(saved.removed, 1);
    assert.equal(readFileSync(file, "utf8").includes("a@b.com"), false);
    writeFileSync(join(dir, "bad.json"), "{broken", "utf8");
    const listed = listEvents(dir);
    assert.equal(listed.status, "ok");
    const bad = listed.items.find((i) => i.file === "bad.json");
    assert.equal(bad.status, "could not read");
    const good = listed.items.find((i) => i.file === "ev1.json");
    assert.equal(good.kind, "issues");
    assert.ok(good.sizeBytes > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break cases: empty input, two replays at once, and missing folder", async () => {
  assert.equal(listEvents("").status, "could not read");
  assert.equal(listEvents(join(tmpdir(), "replay-421-missing-folder")).status, "nothing found");
  const mock = async () => new Response("ok", { status: 200 });
  const [a, b] = await Promise.all([
    replayEvent({ event: { n: 1 }, to: "http://localhost:1/a", secret: "s", fetchImpl: mock }),
    replayEvent({ event: { n: 2 }, to: "http://localhost:1/b", secret: "s", fetchImpl: mock }),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
});

test("review: names written in one word are scrubbed too, and an install id is kept", () => {
  const r = scrub({ accessToken: "abc123", clientSecret: "zzz", authorEmail: "x", nested: { sessionCookie: "c" }, installation: { id: 1 }, author: "Kurt" });
  assert.equal(r.removed, 4);
  assert.doesNotMatch(JSON.stringify(r.event), /abc123|zzz|"c"/);
  assert.deepEqual([r.event.installation.id, r.event.author], [1, "Kurt"]);
});

test("part 2: the script cleans with the same code Harbor keeps copies with", async () => {
  const { scrub: worker } = await import("../src/event-copy.ts");
  const input = { a: { refreshToken: "x", n: "mail me@example.com" } };
  assert.deepEqual(scrub(input), worker(input));
});
