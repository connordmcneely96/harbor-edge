// Runway 310: offline keep rules.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ageWords, mayAct, onSignOut, plan, type OfflineItem } from "../src/offline-keep.ts";

const T0 = Date.UTC(2027, 0, 10, 14, 5, 0);
const item = (over: Partial<OfflineItem> = {}): OfflineItem => ({
  id: "i1",
  kind: "thread",
  owner: "me",
  private: false,
  size: 100,
  lastReadAt: T0 - 60_000,
  copiedAt: T0 - 60_000,
  ...over,
});
const limits = (maxBytes: number) => ({ maxBytes });

describe("plan", () => {
  test("proof: another person's private card is never kept", () => {
    const p = plan("me", [item({ id: "mine", private: true, owner: "me" }), item({ id: "theirs", private: true, owner: "kurt" })], limits(1_000), T0);
    assert.deepEqual(p.keep.map((d) => d.id), ["mine"]);
    assert.deepEqual(p.drop.map((d) => [d.id, d.reason]), [["theirs", "private to another person"]]);
  });

  test("secret items are never kept, even when marked", () => {
    const p = plan("me", [item({ id: "k", secret: true, keepOffline: true })], limits(1_000), T0);
    assert.deepEqual(p.keep, []);
    assert.equal(p.drop[0]!.id, "k");
    assert.match(p.drop[0]!.reason, /secret/);
  });

  test("waiting comes first, then keep offline, then the newest", () => {
    const items = [
      item({ id: "old", kind: "thread", copiedAt: T0 - 5 * 86_400_000, lastReadAt: T0 - 5 * 86_400_000 }),
      item({ id: "new", kind: "thread", copiedAt: T0 - 20_000, lastReadAt: T0 - 20_000 }),
      item({ id: "marked", kind: "spec", copiedAt: T0 - 90_000_000, lastReadAt: T0 - 90_000_000, keepOffline: true }),
      item({ id: "wait", kind: "waiting", owner: "me", copiedAt: T0 - 80_000_000, lastReadAt: T0 - 80_000_000 }),
      item({ id: "wait-other", kind: "waiting", owner: "kurt", copiedAt: T0 - 10_000, lastReadAt: T0 - 10_000 }),
    ];
    const p = plan("me", items, limits(1_000), T0);
    assert.deepEqual(p.keep.map((d) => d.id), ["wait", "marked", "wait-other", "new", "old"]);
  });

  test("proof: a full phone keeps what waits and drops the oldest thread", () => {
    const items = [
      item({ id: "wait", kind: "waiting", size: 60, copiedAt: T0 - 100_000, lastReadAt: T0 - 100_000 }),
      item({ id: "new-thread", kind: "thread", size: 50, copiedAt: T0 - 20_000, lastReadAt: T0 - 20_000 }),
      item({ id: "old-thread", kind: "thread", size: 50, copiedAt: T0 - 5 * 86_400_000, lastReadAt: T0 - 5 * 86_400_000 }),
    ];
    const p = plan("me", items, limits(110), T0);
    assert.deepEqual(p.keep.map((d) => d.id), ["wait", "new-thread"]);
    assert.deepEqual(p.drop.map((d) => [d.id, d.reason]), [["old-thread", "over the size limit"]]);
  });

  test("never cuts an item in half and stops at the limit", () => {
    const p = plan("me", [item({ id: "a", size: 70 }), item({ id: "b", size: 40 }), item({ id: "c", size: 10 })], limits(100), T0);
    assert.deepEqual(p.keep.map((d) => d.id), ["a"]);
    assert.deepEqual(p.drop.map((d) => [d.id, d.reason]), [["b", "over the size limit"], ["c", "over the size limit"]]);
    const exact = plan("me", [item({ id: "a", size: 100 })], limits(100), T0);
    assert.deepEqual(exact.keep.map((d) => d.id), ["a"]);
    const zero = plan("me", [item({ id: "z", size: 0 })], limits(0), T0);
    assert.deepEqual(zero.keep.map((d) => d.id), ["z"]);
  });

  test("seven days is the edge; marked items are kept past it", () => {
    const exact = plan("me", [item({ id: "edge", copiedAt: T0 - 7 * 86_400_000, lastReadAt: T0 - 60_000 })], limits(1_000), T0);
    assert.deepEqual(exact.keep.map((d) => d.id), ["edge"]);
    const old = plan("me", [item({ id: "old", copiedAt: T0 - 7 * 86_400_000 - 1, lastReadAt: T0 - 60_000 })], limits(1_000), T0);
    assert.deepEqual(old.keep, []);
    assert.equal(old.drop[0]!.reason, "older than seven days");
    const marked = plan("me", [item({ id: "old", kind: "spec", copiedAt: T0 - 30 * 86_400_000, keepOffline: true })], limits(1_000), T0);
    assert.deepEqual(marked.keep.map((d) => d.id), ["old"]);
  });

  test("empty, unreadable and missing fields are different answers", () => {
    const empty = plan("me", [], limits(1_000), T0);
    assert.deepEqual(empty, { keep: [], drop: [] });
    const bad = plan("me", "nope" as unknown as OfflineItem[], limits(1_000), T0);
    assert.equal(bad.drop[0]!.reason, "could not read items");
    const junk = plan("me", [null as unknown as OfflineItem], limits(1_000), T0);
    assert.equal(junk.drop[0]!.reason, "could not read item");
    const missing = plan("me", [{ ...item(), copiedAt: undefined } as unknown as OfflineItem], limits(1_000), T0);
    assert.equal(missing.drop[0]!.reason, "copy time not on record");
    const noSize = plan("me", [{ ...item(), size: undefined } as unknown as OfflineItem], limits(1_000), T0);
    assert.equal(noSize.drop[0]!.reason, "size not on record");
    const noLimit = plan("me", [item()], {} as unknown as { maxBytes: number }, T0);
    assert.equal(noLimit.keep.length, 0);
    assert.equal(noLimit.drop[0]!.reason, "size limit not on record");
  });

  test("future copied time and two events at once", () => {
    const future = plan("me", [item({ copiedAt: T0 + 1 })], limits(1_000), T0);
    assert.equal(future.keep.length, 0);
    assert.equal(future.drop[0]!.reason, "copy time is in the future");
    const same = plan(
      "me",
      [item({ id: "b", copiedAt: T0 - 1_000, lastReadAt: T0 - 1_000 }), item({ id: "a", copiedAt: T0 - 1_000, lastReadAt: T0 - 1_000 })],
      limits(1_000),
      T0,
    );
    assert.deepEqual(same.keep.map((d) => d.id), ["a", "b"]);
  });

  test("odd names match exactly and are never guessed", () => {
    const odd = "zoë 🚀 / ..";
    const p = plan(odd, [item({ owner: odd, private: true }), item({ id: "other", owner: "zoe", private: true })], limits(1_000), T0);
    assert.deepEqual(p.keep.map((d) => d.id), ["i1"]);
    assert.deepEqual(p.drop.map((d) => d.id), ["other"]);
  });

  test("newest uses the latest of last read and copied", () => {
    const p = plan(
      "me",
      [
        item({ id: "read-recently", copiedAt: T0 - 4 * 86_400_000, lastReadAt: T0 - 1_000 }),
        item({ id: "copied-recently", copiedAt: T0 - 2_000, lastReadAt: T0 - 3 * 86_400_000 }),
      ],
      limits(1_000),
      T0,
    );
    assert.deepEqual(p.keep.map((d) => d.id), ["read-recently", "copied-recently"]);
  });
});

test("one huge card never empties the phone", () => {
  const p = plan("me", [item({ id: "huge", kind: "waiting", size: 5_000 }), item({ id: "small", kind: "waiting", size: 50, copiedAt: T0 - 90_000, lastReadAt: null })], limits(100), T0);
  assert.deepEqual(p.keep.map((d) => d.id), ["small"]);
  assert.deepEqual(p.drop, [{ id: "huge", reason: "bigger than the whole limit" }]);
});

test("a teammate's card kept for me goes when I sign out", () => {
  assert.deepEqual(onSignOut([{ id: "kurts-card", owner: "kurt", keptFor: "me" }], "me")!.map((c) => c.id), ["kurts-card"]);
});

describe("onSignOut", () => {
  test("proof: sign-out leaves nothing of that person and deletes copies with no person", () => {
    const copies = [
      { id: "a", keptFor: "me" },
      { id: "b", keptFor: "kurt" },
      { id: "c" },
      { id: "d", keptFor: null },
      { id: "e", keptFor: "" },
      { id: "f", keptFor: "zoe", extra: true },
    ];
    assert.deepEqual(onSignOut(copies, "me")!.map((c) => c.id), ["a", "c", "d", "e"]);
    assert.deepEqual(onSignOut(copies, "zoë")!.map((c) => c.id), ["c", "d", "e"]);
    assert.deepEqual(onSignOut([], "me"), []);
    assert.equal(onSignOut(null as unknown as never[], "me"), null, "not read is not nothing to delete");
  });

  test("an odd-character name only deletes that exact name", () => {
    const copies = [{ id: "1", keptFor: "a\nb" }, { id: "2", keptFor: "a b" }, { id: "3", keptFor: "a\nb" }];
    assert.deepEqual(onSignOut(copies, "a\nb")!.map((c) => c.id), ["1", "3"]);
  });
});

describe("ageWords", () => {
  test("now, minutes, yesterday and days", () => {
    assert.equal(ageWords(T0, T0, "UTC"), "now");
    assert.equal(ageWords(T0 - 30_000, T0, "UTC"), "now");
    assert.equal(ageWords(T0 - 60_000, T0, "UTC"), "1 minute ago");
    assert.equal(ageWords(T0 - 12 * 60_000, T0, "UTC"), "12 minutes ago");
    assert.equal(ageWords(T0 - 3 * 3_600_000, T0, "UTC"), "3 hours ago");
    assert.equal(ageWords(Date.UTC(2027, 0, 9, 14, 5), T0, "UTC"), "yesterday at 14:05");
    assert.equal(ageWords(T0 - 3 * 86_400_000, T0, "UTC"), "3 days ago");
  });

  test("the time zone changes yesterday and the hour", () => {
    const copied = Date.UTC(2027, 0, 9, 20, 5); // 14:05 in Chicago
    const now = Date.UTC(2027, 0, 10, 15, 0); // 09:00 in Chicago
    assert.equal(ageWords(copied, now, "America/Chicago"), "yesterday at 14:05");
    assert.equal(ageWords(copied, now, "UTC"), "yesterday at 20:05");
  });

  test("proof: a wrong clock or missing time says time not known", () => {
    for (const bad of [T0 + 1, null, undefined, NaN, "0"]) assert.equal(ageWords(bad as never, T0, "UTC"), "time not known");
    assert.equal(ageWords(T0, null as never, "UTC"), "time not known");
    assert.equal(ageWords(T0 - 1_000, T0, "Mars/Base"), "time not known");
    assert.equal(ageWords(T0 - 1_000, T0, ""), "time not known");
  });

  test("clock at the edge of a day and a minute", () => {
    const midnight = Date.UTC(2027, 0, 10, 0, 0, 0);
    assert.equal(ageWords(midnight - 1, midnight, "UTC"), "yesterday at 23:59");
    assert.equal(ageWords(midnight, midnight, "UTC"), "now");
    assert.equal(ageWords(midnight - 3_600_000, midnight, "UTC"), "yesterday at 23:00");
  });
});

describe("mayAct", () => {
  test("with no signal a person may read, write an idea, write a message and vote", () => {
    for (const kind of ["read", "write-idea", "write-message", "vote"]) {
      assert.deepEqual(mayAct(kind), { allowed: true });
    }
  });

  test("proof: merge is refused with no signal, with one plain line", () => {
    const r = mayAct("merge");
    assert.equal(r.allowed, false);
    if (r.allowed) return;
    assert.equal(r.line, "Merge needs a connection.");
    assert.equal(r.line.includes("\n"), false);
  });

  test("deploy, spending, sign-in and settings are refused with a plain line", () => {
    for (const kind of ["deploy", "spending", "sign-in", "settings"]) {
      const r = mayAct(kind);
      assert.equal(r.allowed, false, kind);
      if (r.allowed) continue;
      assert.equal(r.line.split("\n").length, 1, kind);
      assert.ok(r.line.length > 0, kind);
    }
  });

  test("anything not on the list is no", () => {
    for (const kind of ["", "delete", "read ", "MERGE", "approve", "maybe"]) {
      const r = mayAct(kind);
      assert.equal(r.allowed, false, kind);
      if (!r.allowed) assert.equal(r.line.split("\n").length, 1);
    }
  });
});
