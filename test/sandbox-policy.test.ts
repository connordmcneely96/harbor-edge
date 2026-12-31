import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBox,
  ticket,
  ticketOk,
  mayLeave,
} from "../src/sandbox-policy.ts";

test("token hidden in an env value is found", () => {
  const fakeVal = ["ghp", "A".repeat(24)].join("_");
  const res = checkBox({
    runId: "run-1",
    boxId: "box-1",
    freshBox: true,
    now: 1000,
    endsAt: 5000,
    runDir: "/tmp/run-1",
    writablePaths: ["/tmp/run-1"],
    egressAllowlist: ["api.github.com"],
    env: { NORMAL_VAR: fakeVal },
  });
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((p) => p.includes("secret-like value")));
});

test("two different names are refused by mayLeave", () => {
  const res = mayLeave("good.com", "other.com", ["good.com"]);
  assert.equal(res.allowed, false);
  assert.ok(res.reason.includes("do not match"));
});

test("good.com.evil.com is not good.com", () => {
  const res = mayLeave("good.com.evil.com", "good.com.evil.com", ["good.com"]);
  assert.equal(res.allowed, false);
});

test("exact allowed host passes mayLeave", () => {
  const res = mayLeave("good.com", "GOOD.COM:443", ["good.com"]);
  assert.equal(res.allowed, true);
});

test("pass is refused one second after it ends", () => {
  const run = { runId: "run-1", boxId: "box-1", mayDo: ["read"] };
  const t = ticket(run, 10_000, 30_000);
  assert.equal(ticketOk(t, run, 40_000).ok, true);
  const late = ticketOk(t, run, 41_000);
  assert.equal(late.ok, false);
  assert.equal(late.reason, "expired");
});

test("old run pass is refused in a woken box", () => {
  const oldRun = { runId: "run-old", boxId: "box-1" };
  const newRun = { runId: "run-new", boxId: "box-1" };
  const t = ticket(oldRun, 10_000, 60_000);
  const res = ticketOk(t, newRun, 15_000);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "run_mismatch");
});

test("unreadable rule set means no start", () => {
  const res = checkBox(null);
  assert.equal(res.status, "could_not_read");
  assert.equal(res.ok, false);
});

test("overbroad egress, bare IP, and private IP are refused", () => {
  const res = checkBox({
    runId: "run-1",
    boxId: "box-1",
    freshBox: true,
    now: 1000,
    endsAt: 5000,
    runDir: "/tmp/run-1",
    writablePaths: ["/tmp/run-1", "/etc"],
    egressAllowlist: ["*", "127.0.0.1", "8.8.8.8"],
  });
  assert.equal(res.ok, false);
  assert.ok(res.problems.length >= 4);
});

test("review: a pass or a box that can't be read is refused, and an address has many spellings", async () => {
  const { checkBox, mayLeave, ticket, ticketOk } = await import("../src/sandbox-policy.ts");
  const run = { runId: "r1", boxId: "b1", mayDo: ["read"] }, t = ticket(run, 1000, 500);
  for (const bad of [{ ...t, expiresAt: NaN }, { ...t, issuedAt: undefined }, { ...t, runId: undefined }]) assert.equal(ticketOk(bad as never, run, 1200).ok, false);
  assert.equal(ticketOk(ticket({} as never, 0), {} as never, 1).ok, false);
  assert.equal(ticketOk(t, run, 1200, "read").ok, true);
  assert.equal(ticketOk(t, run, 1200, "write").reason, "action_not_on_ticket");
  for (const h of ["127.1", "2130706433", "0x7f000001", "metadata.google.internal", "printer.local", "db"]) assert.equal(mayLeave(h, h, [h]).allowed, false, h);
  assert.equal(mayLeave("api.good.com", "api.good.com", ["api.good.com"]).allowed, true);
  const box = { runId: "r", boxId: "b", freshBox: true, env: {}, egressAllowlist: ["api.good.com"], endsAt: 10, now: 1, runDir: "/work/r", writablePaths: ["/work/r"] };
  assert.equal(checkBox(box).ok, true);
  assert.equal(checkBox({ ...box, now: undefined }).ok, false);
  assert.equal(checkBox({ ...box, env: { X: "sk" + "-ant-" + "a1b2c3d4e5f6g7h8i9" } }).ok, false);
  assert.equal(checkBox({ ...box, env: "A=1" as never }).ok, false);
  assert.equal(checkBox({ ...box, runDir: "/work/../etc", writablePaths: ["/work/../etc"] }).ok, false);
});
