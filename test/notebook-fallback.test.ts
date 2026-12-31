// #494 (runway 45, part 1): when the notebook is down, use the plain document.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFeed, DAY_MS, feedEntry, missing, route, say, state, stateWithStatus } from "../src/notebook-fallback.ts";

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);

test("proof: one bad answer changes nothing", () => {
  const s = state(
    [
      { at: T0, ok: true },
      { at: T0 + 1000, ok: false },
    ],
    T0 + 2000,
  );
  assert.equal(s, "working");
  assert.equal(route(s), "notebook");
});

test("proof: 24 hours with only one try is shaky, not down", () => {
  const s = state(
    [
      { at: T0, ok: true },
      { at: T0 + DAY_MS, ok: false },
    ],
    T0 + DAY_MS + 1000,
  );
  assert.equal(s, "shaky");
  assert.equal(route(s), "notebook"); // shaky is not down: nothing moves yet
  const down = state(
    [
      { at: T0, ok: true },
      { at: T0 + 1000, ok: false },
      { at: T0 + 2000, ok: false },
      { at: T0 + DAY_MS, ok: false },
    ],
    T0 + DAY_MS + 1000,
  );
  assert.equal(down, "down");
});

test("proof: it says so once when changing and explains what still works", () => {
  assert.equal(say("working", "working"), null);
  const msg = say("working", "down");
  assert.ok(msg);
  assert.match(msg, /questions answered from the document/i);
  assert.match(msg, /no audio/i);
});

test("proof: coming back requires two good answers in a row and lists what was missed", () => {
  const base = [
    { at: T0, ok: true },
    { at: T0 + 1000, ok: false },
    { at: T0 + 2000, ok: false },
    { at: T0 + DAY_MS, ok: false },
  ];
  assert.equal(state([...base, { at: T0 + DAY_MS + 1000, ok: true }], T0 + DAY_MS + 2000), "shaky");
  assert.equal(
    state([...base, { at: T0 + DAY_MS + 1000, ok: true }, { at: T0 + DAY_MS + 2000, ok: true }], T0 + DAY_MS + 3000),
    "working",
  );
  const f1 = appendFeed([], { title: "One", link: "https://example.test/1", date: T0, lines: ["a", "b", "c"] }).feed;
  const f2 = appendFeed(f1, { title: "One dup", link: "https://example.test/1/", date: T0, lines: ["a", "b", "c"] }).feed;
  assert.equal(f2.length, 1);
  const f3 = appendFeed(f2, { title: "Two", link: "https://example.test/2", date: T0, lines: ["d", "e", "f"] }).feed;
  assert.deepEqual(missing([{ link: "https://example.test/1" }], f3).map((e) => e.title), ["Two"]);
});

test("proof: a private source never goes to the shared document", () => {
  assert.equal(feedEntry({ title: "Secret", link: "https://example.test/s", private: true }), null);
});

test("break cases: never set up, unreadable, empty", () => {
  assert.equal(state({ configured: false, events: [] }, T0), "never set up");
  assert.equal(stateWithStatus(null, T0).status, "not on record");
  assert.equal(stateWithStatus("bad", T0).status, "could not read");
  assert.equal(stateWithStatus([], T0).status, "nothing found");
});

test("review: two quick failures move nobody and say nothing; down says so once, and so does coming back", () => {
  assert.equal(route("shaky", "notebook"), "notebook"); assert.equal(route("shaky", "document feed"), "document feed");
  assert.equal(say("working", "shaky"), null); assert.equal(say("shaky", "working"), null);
  assert.match(say("shaky", "down")!, /is down/); assert.equal(say("down", "shaky"), null);
  assert.match(say("shaky", "working", "document feed")!, /working again/);
});
test("review: two links that differ by a capital in the path are two sources", () => {
  const f = appendFeed(appendFeed([], { title: "a", link: "https://youtu.be/AbC" }).feed, { title: "b", link: "https://YOUTU.be/abC" });
  assert.equal(f.added, true);
  assert.equal(appendFeed(f.feed, { title: "a", link: "https://YouTu.be/AbC/" }).added, false);
});
