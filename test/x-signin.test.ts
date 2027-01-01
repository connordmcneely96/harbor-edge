// Runway 184 (part 1): tests for pure X OAuth 2.0 + PKCE helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OLD_SIGNIN_END_DATE,
  STATE_MAX_AGE_MS,
  TOKEN_LIFETIME_MS,
  checkConfig,
  checkReturn,
  safeToShow,
  startSignIn,
  tokenState,
} from "../src/x-signin.ts";

const RANDOM = {
  stateBytes: Uint8Array.from({ length: 16 }, (_, i) => i + 1),
  verifierBytes: Uint8Array.from({ length: 32 }, (_, i) => i + 10),
};

const BASE_CONFIG = {
  clientId: "app-live-1",
  testClientId: "app-test-1",
  liveClientId: "app-live-1",
  redirectUri: "https://example.com/callback/",
  registeredRedirectUris: ["https://example.com/callback/", "http://127.0.0.1:8787/cb"],
  scopes: ["tweet.read", "users.read"],
};

test("a used state is refused the second time and expiry edge is enforced", () => {
  const started = startSignIn(RANDOM, BASE_CONFIG, 1000);
  assert.equal(started.ok, true);
  if (!started.ok) return;
  const first = checkReturn({ state: started.kept.state, code: "auth-code-secret" }, started.kept, 2000);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const second = checkReturn({ state: started.kept.state, code: "auth-code-secret" }, first.nextKept, 3000);
  assert.equal(second.ok, false);
  if (!second.ok) assert.match(second.reason, /already used/i);
  const expired = checkReturn(
    { state: started.kept.state, code: "auth-code-secret" },
    started.kept,
    1000 + STATE_MAX_AGE_MS,
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.match(expired.reason, /expired/i);
});

test("missing trailing slash, non-https non-loopback, and identical test/live ids fail", () => {
  const noSlash = checkConfig({ ...BASE_CONFIG, redirectUri: "https://example.com/callback" });
  assert.equal(noSlash.ok, false);
  const sameId = checkConfig({ ...BASE_CONFIG, testClientId: "dup", liveClientId: "dup" });
  assert.equal(sameId.ok, false);
  const httpRemote = checkConfig({
    ...BASE_CONFIG,
    redirectUri: "http://example.com/callback/",
    registeredRedirectUris: ["http://example.com/callback/"],
  });
  assert.equal(httpRemote.ok, false);
});

test("tweet.write and DM scopes are refused by name", () => {
  const write = checkConfig({ ...BASE_CONFIG, scopes: ["tweet.read", "tweet.write"] });
  assert.equal(write.ok, false);
  if (!write.ok) assert.match(write.reasons.join(" "), /tweet\.write/);
  const dm = checkConfig({ ...BASE_CONFIG, scopes: ["dm.read"] });
  assert.equal(dm.ok, false);
  if (!dm.ok) assert.match(dm.reasons.join(" "), /dm\.read/);
});

test("bad-code error never contains the code and safeToShow redacts secrets", () => {
  const started = startSignIn(RANDOM, BASE_CONFIG, 1000);
  assert.equal(started.ok, true);
  if (!started.ok) return;
  const badCode = "SUPER_SECRET_BAD_CODE WITH_SPACE";
  const res = checkReturn({ state: started.kept.state, code: badCode }, started.kept, 2000);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason.includes(badCode), false);
  const redacted = safeToShow({ code: badCode, ok: true, note: `url?code=${badCode}` }, [badCode]);
  assert.deepEqual(redacted, { code: "[redacted]", ok: true, note: "url?code=[redacted]" });
});

test("tokenState and undocumented constants never guess lifetimes", () => {
  assert.equal(TOKEN_LIFETIME_MS, 7_200_000);
  assert.equal(OLD_SIGNIN_END_DATE, "2027-03-31");
  assert.equal(safeToShow("sent Authorization: Bearer abcdef123456789"), "sent Authorization: Bearer [redacted]");
  assert.equal(tokenState({}, 1000), "no date on record");
  assert.equal(tokenState({ expiresAt: 1000 }, 1000), "ended");
  assert.equal(tokenState({ expiresAt: 2000 }, 1000, 1500), "about to end");
  assert.equal(tokenState({ expiresAt: 10_000 }, 1000, 1500), "good");
});
