import test from "node:test";
import assert from "node:assert/strict";
import {
  newConnection,
  maySee,
  renew,
  cut,
  listText,
} from "../src/connection-scope.ts";

test("nothing picked means nothing seen, never everything", () => {
  const conn = newConnection("person-1", "MyApp", [], 1000);
  const res = maySee(conn, { id: "space-1", visibility: "open", memberIds: ["person-1"] }, "read", 1500);
  assert.equal(res.allowed, false);
  assert.equal(res.reason, "no_spaces_picked");
});

test("leaving a Space ends sight of it on the next question", () => {
  const conn = newConnection("person-1", "MyApp", ["space-1"], 1000);
  assert.equal(
    maySee(conn, { id: "space-1", memberIds: ["person-1"] }, "read", 2000).allowed,
    true,
  );
  const afterLeaving = maySee(conn, { id: "space-1", memberIds: ["person-2"] }, "read", 2001);
  assert.equal(afterLeaving.allowed, false);
  assert.equal(afterLeaving.reason, "person_left_space");
});

test("a new Space is not seen by an old connection", () => {
  const conn = newConnection("person-1", "MyApp", ["space-1"], 1000);
  const res = maySee(conn, { id: "space-new", visibility: "private", memberIds: ["person-1"] }, "read", 2000);
  assert.equal(res.allowed, false);
  assert.equal(res.reason, "private_space_not_picked");
});

test("one second past the end is denied", () => {
  const conn = newConnection("person-1", "MyApp", { spaceIds: ["space-1"], ttlMs: 10_000 }, 1000);
  assert.equal(maySee(conn, { id: "space-1" }, "read", 11_000).allowed, true);
  const late = maySee(conn, { id: "space-1" }, "read", 12_000);
  assert.equal(late.allowed, false);
  assert.equal(late.reason, "expired");
});

test("a renamed Space keeps its rule because matching uses ID", () => {
  const conn = newConnection("person-1", "MyApp", ["space-abc"], 1000);
  const renamed = maySee(conn, { id: "space-abc", name: "Brand New Name", memberIds: ["person-1"] }, "read", 2000);
  assert.equal(renamed.allowed, true);
});

test("renew only keeps what is still allowed and never grows", () => {
  const conn = newConnection("person-1", "MyApp", { spaceIds: ["s1", "s2"], actions: ["read"] }, 1000);
  const renewed = renew(conn, 5000, {
    stillAllowedSpaceIds: ["s1", "s3"],
    stillAllowedActions: ["read", "write"],
  });
  assert.equal(renewed.ok, true);
  assert.deepEqual(renewed.connection.spaceIds, ["s1"]);
  assert.deepEqual(renewed.connection.actions, ["read"]);
});

test("cut stops access at once and stays cut on renew", () => {
  const conn = newConnection("person-1", "MyApp", ["s1"], 1000);
  const stopped = cut(conn, 2000);
  assert.equal(maySee(stopped, { id: "s1" }, "read", 2001).allowed, false);
  const retry = renew(stopped, 3000);
  assert.equal(retry.ok, false);
  assert.equal(retry.reason, "connection_cut");
});

test("two connections to the same app have distinct names", () => {
  const a = newConnection("p1", "Notes", ["s1"], 1000);
  const b = newConnection("p1", "Notes", ["s2"], 1000);
  assert.notEqual(a.name, b.name);
  assert.notEqual(a.id, b.id);
});

test("listText distinguishes never used from not on record", () => {
  const a = newConnection("p1", "AppA", ["s1"], 1000, { lastUsedStatus: "never_used" });
  const b = newConnection("p1", "AppB", ["s1"], 1000, { lastUsedStatus: "not_on_record" });
  const text = listText([a, b]);
  assert.ok(text.includes("never used"));
  assert.ok(text.includes("not on record"));
});

test("review: renewing never makes a connection longer, and what isn't known is a no", async () => {
  const { listText, maySee, newConnection, renew } = await import("../src/connection-scope.ts");
  let c = newConnection("p", "app", { spaceIds: ["s"], ttlMs: 1000 }, 0);
  for (const at of [900, 1800, 2700]) { const r = renew(c, at, { stillAllowedSpaceIds: ["s"], ttlMs: 9e9 }); assert.equal(r.ok, true); c = r.connection; assert.equal(c.expiresAt, at + 1000); }
  assert.equal(renew(c, 3701, { stillAllowedSpaceIds: ["s"] }).reason, "ended_ask_a_person");
  assert.equal(renew(c, 3000).reason, "allowed_spaces_not_known");
  assert.equal(maySee({ ...c, expiresAt: NaN }, { id: "s" }, "read", 3000).allowed, false);
  assert.equal(maySee(c, { id: "s", visibility: "private" }, "read", 3000).reason, "members_not_known");
  assert.equal(maySee(c, { id: "s", visibility: "private", memberIds: ["p"] }, "read", 3000).allowed, true);
  assert.notEqual(newConnection("p", "app", ["s"], 1).id, newConnection("p", "app", ["s"], 2).id);
  assert.match(listText([c], 9999), /ends: ended/);
});
