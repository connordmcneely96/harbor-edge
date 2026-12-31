// #500 (runway 181, part 1): one list of what waits for a person.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clear, limits, MAX_PHONE_LINES, merge, queueText } from "../src/review-queue.ts";

const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);

test("proof: two sources with one pull request make one line", () => {
  const q = merge(
    [
      { name: "github", items: [{ id: "pr-42", kind: "pull request", what: "PR 42", whoMayDecide: ["Connor"] }] },
      { name: "harbor", items: [{ id: "pr-42", kind: "pull request", what: "PR 42", proof: "tests green", whoMayDecide: ["Connor"] }] },
    ],
    T0,
  );
  assert.equal(q.items.length, 1);
  assert.deepEqual(q.items[0]!.sources, ["github", "harbor"]);
  assert.equal(q.items[0]!.proof, "tests green");
});

test("proof: an unread source is named at the top", () => {
  const q = merge(
    [
      { name: "cards", status: "could not read", error: "timeout" },
      { name: "prs", items: [{ id: "pr-1", kind: "pull request", what: "PR 1", whoMayDecide: ["Kurt"] }] },
    ],
    T0,
  );
  assert.deepEqual(q.unreadableSources, ["cards"]);
  assert.match(queueText(q), /^Could not read: cards/);
});

test("proof: an agent cannot clear a line and only a decider may", () => {
  const q = merge(
    [{ name: "s", items: [{ id: "x", kind: "card", what: "Card X", whoMayDecide: ["Connor"] }] }],
    T0,
  );
  assert.equal(clear(q, "x", { name: "Gemini Agent", kind: "agent" }).ok, false);
  assert.equal(clear(q, "x", { name: "Kurt", kind: "person" }).ok, false);
  const ok = clear(q, "x", { name: "Connor", kind: "person" });
  assert.equal(ok.ok, true);
  assert.equal(ok.queue.items.length, 0);
});

test("proof: a line with no proof says so, order is deterministic, private items stay owner-only", () => {
  const sources = [
    {
      name: "all",
      items: [
        { id: "age-old", what: "Old", createdAt: T0 - 10_000, whoMayDecide: ["Connor"] },
        { id: "stop", what: "Blocker", stopsWork: true, whoMayDecide: ["Connor"] },
        { id: "priv", what: "Private", private: true, owner: "Kurt", whoMayDecide: ["Kurt"] },
      ],
    },
  ];
  const forConnor = merge(sources, T0, "Connor");
  assert.equal(forConnor.items[0]!.id, "stop");
  assert.equal(forConnor.items[0]!.placedBy, "stops other work");
  assert.equal(forConnor.items[0]!.proof, "no proof given");
  assert.equal(forConnor.items.some((i) => i.id === "priv"), false);
  assert.equal(forConnor.skippedPrivateCount, 1);
  const again = merge(sources, T0, "Connor");
  assert.deepEqual(again.items.map((i) => i.id), forConnor.items.map((i) => i.id));
});

test("limits defaults to asking and queueText stays <= 14 lines", () => {
  const l = limits("New Helper");
  assert.match(l.ask, /default/i);
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `i-${i}`, what: `Item ${i}`, whoMayDecide: ["Connor"] }));
  const text = queueText(merge([{ name: "bulk", items: many }], T0));
  assert.ok(text.split("\n").length <= MAX_PHONE_LINES);
  assert.match(text, /more$/);
});

test("review: who is asking must be said; a bare name or an unmarked agent clears nothing", () => {
  const q = merge([{ name: "s", items: [{ id: "x", what: "X", whoMayDecide: ["Connor", "Claude"] }] }], T0);
  assert.equal(clear(q, "x", "Claude").ok, false);
  assert.equal(clear(q, "x", { name: "Claude" }).ok, false);
  assert.equal(clear(q, "x", { name: "Connor", kind: "person" }).ok, true);
});

test("review: one thing from two sources keeps the oldest date, the known undo and only the shared deciders", () => {
  const q = merge([
    { name: "a", items: [{ id: "p", what: "P", createdAt: T0, whoMayDecide: ["Connor", "Kurt"] }] },
    { name: "b", items: [{ id: "p", what: "P", createdAt: T0 - 5, howToUndo: "Revert it", risk: "medium", whoMayDecide: ["connor"] }] },
  ], T0);
  const i = q.items[0]!;
  assert.deepEqual([i.createdAt, i.howToUndo, i.risk, i.whoMayDecide], [T0 - 5, "Revert it", "medium", ["Connor"]]);
});

test("review: nothing found, could not read and an empty list stay apart", () => {
  const none = merge([{ name: "cards", status: "nothing found" }], T0);
  assert.equal(none.status, "nothing found");
  assert.deepEqual(none.unreadableSources, []);
  const bad = merge([{ name: "cards", error: "timeout" }], T0);
  assert.equal(bad.status, "could not read");
  assert.match(queueText(bad), /^Could not read: cards\nNothing in the rest\. The list is not complete\.$/);
});
