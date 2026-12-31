// #500 (runway 181, part 1): one list of what waits for a person.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLater, bridgeView, cardItems, clear, collect, countWord, holdItems, limits, MAX_PHONE_LINES, merge, myListText, pullItems, questionItems, queueText, signInItems } from "../src/review-queue.ts";
import { listCommand } from "../src/agent.ts";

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

// ── runway 181, part 2 ──
const card = (id: string, extra: Record<string, unknown> = {}) => ({ kind: "card", id, title: `Card ${id}`, since: T0 - 1000, link: "/o/s/1/t/2", ...extra });

test("181-2: one card seen by two sources is one line, with both sources named", async () => {
  const src = await collect({ cards: () => cardItems([card("H-1")]), specs: () => cardItems([card("H-1")]) });
  const q = merge(src, T0);
  assert.equal(q.items.length, 1);
  assert.deepEqual(q.items[0]!.sources, ["cards", "specs"]);
  assert.equal(q.items[0]!.why, "a choice about the product");
});

test("181-2: a private item is never in the shared list, the agent's list or another person's list", async () => {
  const src = await collect({ cards: () => cardItems([card("H-1"), card("H-2", { title: "SECRET plan" })], (r) => r.id === "H-2") });
  for (const text of [myListText(src, T0, { name: "Kurt", kind: "person" }), myListText(src, T0, { name: "Gemini Agent", kind: "agent" }), myListText(src, T0, { name: "Claude" , isAgent: true })]) assert.doesNotMatch(text, /SECRET/);
  assert.equal(JSON.stringify(bridgeView(merge(src, T0))).includes("SECRET"), false);
  // a private item that names an owner shows to that owner only, even with odd characters in the name
  const owned = merge([{ name: "s", items: [{ id: "p", what: "SECRET", private: true, owner: "Zoë <b>O'Neil</b>" }] }], T0, "zoë <b>o'neil</b>");
  assert.equal(owned.items.length, 1);
  assert.equal(bridgeView(owned).hidden, 1, "a private item is counted, never shown");
  assert.equal(bridgeView(owned).items.length, 0, "the Bridge view drops private even when the viewer owns it");
  assert.equal(merge([{ name: "s", items: [{ id: "p", what: "SECRET", private: true, owner: "Zoë" }] }], T0, "Zoe").items.length, 0);
});

test("181-2: an unreadable source is never 'nothing waits', and the count says at least", async () => {
  const src = await collect({ cards: () => { throw new Error("db down"); }, specs: () => cardItems([card("H-3")]) });
  assert.deepEqual(src.map((s) => s.status), ["could not read", "ok"]);
  const q = merge(src, T0);
  assert.equal(countWord(q), "at least 1");
  assert.match(queueText(q), /^Could not read: cards\nWaiting for a person: at least 1/);
  const none = merge(await collect({ cards: () => { throw new Error("x"); } }), T0);
  assert.equal(none.status, "could not read");
  assert.equal(countWord(null), "could not read");
  assert.doesNotMatch(queueText(none), /^nothing found/);
});

test("181-2: could not read, not on record and nothing found are three answers", async () => {
  const src = await collect({ a: () => { throw new Error("x"); }, b: () => null, c: () => [], d: () => undefined });
  assert.deepEqual(src.map((s) => s.status), ["could not read", "not on record", "nothing found", "not on record"]);
  const q = merge(src, T0);
  assert.deepEqual(q.unreadableSources, ["a"]);
  assert.deepEqual(q.notOnRecord, ["b", "d"]);
  const text = queueText(q);
  assert.match(text, /Could not read: a\nNot on record: b, d\nNothing in the rest/);
  const onlyRecord = merge([{ name: "holds", status: "not on record" }], T0);
  assert.equal(onlyRecord.status, "nothing found");
  assert.deepEqual(onlyRecord.unreadableSources, [], "not on record is no longer read as could not read");
  assert.equal(countWord(onlyRecord), "0");
});

test("181-2: a snoozed item stays out until it is due, to the millisecond", () => {
  const q = merge([{ name: "s", items: [{ id: "H-1", what: "A" }, { id: "H-2", what: "B" }] }], T0);
  assert.deepEqual(applyLater(q, { "H-1": T0 + 1 }, T0).items.map((i) => i.id), ["H-2"]);
  assert.deepEqual(applyLater(q, { "H-1": T0 }, T0).items.map((i) => i.id), ["H-1", "H-2"], "due exactly now is back");
  assert.equal(applyLater(q, { "H-1": T0 + 1, "H-2": T0 + 5 }, T0).status, "nothing found");
  assert.equal(applyLater(q, { "__proto__": 1, constructor: T0 + 9 } as never, T0).items.length, 2);
  assert.equal(applyLater(q, "junk", T0), q);
  const withBad = merge([{ name: "x", status: "could not read" }, { name: "s", items: [{ id: "H-1", what: "A" }] }], T0);
  assert.equal(applyLater(withBad, { "H-1": T0 + 9 }, T0).status, "could not read", "all snoozed + unreadable is still not 'nothing'");
});

test("181-2: one failing reader never stops the others, empty and odd input never throw", async () => {
  const src = await collect({ a: () => { throw "boom"; }, b: () => holdItems([{ id: 4, state: "held", source: "email", heldAt: T0 - 5, from: "evil@x.test" }]), c: (() => 5) as never });
  assert.equal(src[1]!.status, "ok");
  assert.equal(src[2]!.status, "could not read");
  assert.doesNotMatch(JSON.stringify(src), /evil@x/);
  assert.deepEqual(await collect(undefined as never), []);
  assert.match(myListText(null, T0, { name: "Connor" }), /could not read/i);
  assert.match(myListText([], T0, { name: "Connor" }), /nothing found/);
  assert.match(myListText([], Number.NaN, { name: "Connor" }), /could not read/i);
  assert.deepEqual([cardItems(null), pullItems("x"), holdItems(7), questionItems({}), signInItems(null)], [[], [], [], [], []]);
});

test("181-2: every line says why a person, what a yes does and how to undo it; a bad link is dropped", () => {
  const q = merge([{ name: "s", items: [
    ...pullItems([{ repo: "o/harbor-edge", pr: 7, url: "javascript:alert(1)", state: "open", checks: "success" }, { repo: "o/r", pr: 8, state: "open", checks: "failure" }]),
    ...signInItems(["GitHub"]),
    ...questionItems([{ id: "H-9", title: "t", issue: "https://github.com/o/r/issues/1", blocked: { question: "Can we pay for the live database?" } }]),
  ] }], T0);
  assert.equal(q.items.length, 3);
  const by = Object.fromEntries(q.items.map((i) => [i.kind, i]));
  assert.equal(by["pull request"]!.link, null);
  assert.equal(by["pull request"]!.why, "deploy or settings");
  assert.equal(by["expired sign-in"]!.why, "access");
  assert.equal(by.question!.why, "money");
  for (const i of q.items) assert.ok(i.yesDoes !== "not on record" && i.howToUndo !== "not on record");
  assert.equal(q.items[0]!.placedBy, "stops other work");
});

test("181-2: a private build's question is never carried", () => {
  const q = merge([{ name: "s", items: questionItems([{ id: "H-9", blocked: { private: true, question: "SECRET" } }]) }], T0, "anyone");
  assert.equal(q.items.length, 0);
});

test("181-2: the phone text is at most 14 lines with unreadable and unrecorded sources on top", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `i-${i}`, what: `Item ${i}` }));
  const text = queueText(merge([{ name: "bulk", items: many }, { name: "bad", error: "x" }, { name: "none", status: "not on record" }], T0));
  assert.ok(text.split("\n").length <= MAX_PHONE_LINES);
  assert.match(text, /^Could not read: bad\nNot on record: none\nWaiting for a person: at least 30/);
  assert.match(text, /\.\.\. and \d+ more$/);
});

test("181-2: a restart in the middle gives the same list (pure: same input, same order)", async () => {
  const mk = () => collect({ cards: () => cardItems([card("H-b", { since: T0 - 5 }), card("H-a", { since: T0 - 5 })]) });
  assert.deepEqual(merge(await mk(), T0).items.map((i) => i.id), merge(await mk(), T0).items.map((i) => i.id));
});

test("181-2: @LLD Agent my list is its own command and nothing else", () => {
  for (const b of ["my list", "@LLD Agent my list", "[@LLD Agent](#member:x) Agent my list", "My list!", "`my list`"]) assert.equal(listCommand(b, "LLD Agent"), true, b);
  for (const b of ["list", "my list of things to buy", "show my list please", "waiting", "", "my  listing"]) assert.equal(listCommand(b, "LLD Agent"), false, b);
});

test("181-2: nothing in the new list can clear a line for an agent", async () => {
  const q = merge(await collect({ cards: () => cardItems([card("H-1")]) }), T0);
  assert.equal(clear(q, "H-1", { name: "Claude", kind: "agent" }).ok, false);
});
