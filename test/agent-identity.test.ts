// Runway 195 (part 1): tests for agent-identity checks, narrowest, whoDidIt, and rotateList.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ROTATE_LINES,
  ROTATE_SOON_MS,
  STALE_KEY_MS,
  checkIdentities,
  looksLikeRealKey,
  narrowest,
  rotateList,
  whoDidIt,
} from "../src/agent-identity.ts";

const NOW = 1_700_000_000_000;

test("two agents on one key id are both named", () => {
  const list = [
    { agentId: "claude", keyId: "k-shared", owner: "connor", job: "repo-read", scopes: ["repo.read"], expiresAt: NOW + 100_000 },
    { agentId: "gemini", keyId: "k-shared", owner: "connor", job: "repo-read", scopes: ["repo.read"], expiresAt: NOW + 100_000 },
  ];
  const res = checkIdentities(list, NOW);
  assert.equal(res.status, "faults");
  const shared = res.faults.find((f) => f.kind === "shared-key");
  assert.ok(shared);
  assert.deepEqual(shared.agents, ["claude", "gemini"]);
  assert.deepEqual(whoDidIt({ keyId: "k-shared" }, list), {
    status: "two could have done it",
    agents: ["claude", "gemini"],
  });
});

test("mail-read never gets a send scope and unknown scopes are 'not known'", () => {
  const n = narrowest("mail-read", ["gmail.readonly", "gmail.send", "mystery.scope"]);
  assert.deepEqual(n.scopes, ["gmail.readonly"]);
  assert.ok(n.dropped.includes("gmail.send"));
  assert.deepEqual(n.unknown, [{ scope: "mystery.scope", status: "not known" }]);
});

test("missing end date, stale key, and shared vendor client are flagged", () => {
  const res = checkIdentities(
    [
      {
        agentId: "a1",
        keyId: "k-1",
        owner: "connor",
        job: "mail-read",
        scopes: ["gmail.readonly"],
        expiresAt: null,
        lastUsedAt: NOW - STALE_KEY_MS,
        sharedVendorClient: true,
        vendorName: "Acme",
      },
    ],
    NOW,
  );
  const kinds = res.faults.map((f) => f.kind);
  assert.ok(kinds.includes("no-end-date"));
  assert.ok(kinds.includes("stale-key"));
  assert.ok(kinds.includes("shared-vendor-client"));
  assert.match(res.sharedVendorWarnings[0], /stop for everyone at once/i);
});

test("value that looks like a real key is refused and never echoed back", () => {
  const fakeSecret = "sk-live-1234567890abcdefghijklmnop";
  const res = checkIdentities(
    [{ agentId: "a1", keyId: fakeSecret, owner: "connor", job: "mail-read", scopes: ["gmail.readonly"], expiresAt: NOW + 1000 }],
    NOW,
  );
  assert.equal(res.faults.some((f) => f.kind === "real-key-refused"), true);
  assert.equal(JSON.stringify(res).includes(fakeSecret), false);
  const rot = rotateList([{ agentId: "a1", keyId: fakeSecret, scopes: [], expiresAt: NOW + 1000 }], NOW);
  assert.equal(rot.join(" ").includes(fakeSecret), false);
});

test("rotateList orders ended, soon, and no-date and caps at 10 lines", () => {
  const many = Array.from({ length: 15 }, (_, i) => ({
    agentId: `agent-${i}`,
    keyId: `k-${i}`,
    scopes: ["mail.read"],
    expiresAt: i === 0 ? NOW - 1 : i === 1 ? null : NOW + ROTATE_SOON_MS - i * 1000,
  }));
  const lines = rotateList(many, NOW);
  assert.equal(lines.length, MAX_ROTATE_LINES);
  assert.match(lines[0], /^\[ended\]/);
  assert.deepEqual(rotateList([], NOW), ["nothing found"]);
  assert.deepEqual(rotateList(null, NOW), ["could not read"]);
});

test("review: an ended key is a fault, and a key pasted as a scope is never said back", () => {
  const now = 1_800_000_000_000, r = checkIdentities([{ agentId: "grok", keyId: "k1", owner: "Connor", job: "mail-read", scopes: ["mail.read", "github_pat_11ABCDEFG0123456789abc"], expiresAt: now - 1 }], now);
  assert.ok(r.faults.some((f) => f.kind === "ended")); assert.doesNotMatch(JSON.stringify(r), /11abcdefg|11ABCDEFG/); assert.equal(looksLikeRealKey("xai-abcdefghijkl1234"), true); assert.equal(looksLikeRealKey("grok-mail-key"), false);
});
