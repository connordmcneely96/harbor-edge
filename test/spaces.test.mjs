// Runway 303: Harbor's own Spaces, Activity and conversation screens.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { atWord, dayWord, follows, isDecision, mergePage, nativeHref, parseSpaceHash, pollOpen, SAFE } from "../harbor-app/chat.js";
import { counts, gist, itemHref, orderSpaces, splitActivity } from "../harbor-app/spaces.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const m = (offset, x = {}) => ({ id: `m${offset}`, offset, author: { memberId: "u1" }, postedAt: "2026-12-29T18:00:00Z", body: "x", ...x });

describe("what a person can do in a conversation", () => {
  test("no reaction offered here can decide a build", () => {
    const src = read("../src/intake.ts"), sets = [...src.matchAll(/^const (?:APPROVE|CAPTURE|[A-Z_]+) = new Set\(\[([^\]]*)\]\);/gm)].map((x) => x[1]).join(",");
    assert.match(sets, /👍/, "the thumbs-up approves a card, so it must stay off the list");
    for (const e of SAFE) assert.ok(!sets.includes(e), e);
    assert.match(read("../harbor-app/chat.js"), /safe \? "button" : "span"/, "any other reaction is shown, not tappable");
  });
  test("a build decision goes to the deck; an ordinary poll is answered in place", () => {
    const bot = { ownerId: "u1" }, q = (question) => ({ poll: { question } });
    assert.equal(isDecision(q('Build "A card"?'), bot), true); assert.equal(isDecision(q('Spec for "A card"?'), bot), true);
    assert.equal(isDecision(q("Lunch?"), bot), false); assert.equal(isDecision(q('Build "A card"?'), { id: "u2" }), false); assert.equal(isDecision({}, bot), false);
    assert.equal(pollOpen({ expiresAt: "2026-01-01T00:00:00Z" }), false); assert.equal(pollOpen({ expiresAt: "2999-01-01T00:00:00Z" }), true); assert.equal(pollOpen({ expiresAt: "2999-01-01T00:00:00Z", endedAt: "x" }), false);
  });
  test("a new page keeps the older ones, and a gap never hides itself", () => {
    const ids = (l) => l.map((x) => x.offset);
    assert.deepEqual(ids(mergePage([m(1), m(2), m(3)], [m(4), m(3)])), [1, 2, 3, 4]);
    assert.deepEqual(ids(mergePage([m(1), m(2), m(3)], [m(2)])), [1, 2], "one deleted since is gone");
    assert.deepEqual(ids(mergePage([m(1), m(2)], [m(80), m(81)])), [80, 81]); assert.deepEqual(mergePage([m(1)], []), []);
  });
  test("names, days and the @ list", () => {
    assert.equal(follows(m(1), m(2)), true); assert.equal(follows(m(1), m(2, { postedAt: "2026-12-29T18:06:00Z" })), false); assert.equal(follows(m(1), m(2, { author: { memberId: "u2" } })), false); assert.equal(follows(null, m(1)), false);
    const now = new Date(2026, 11, 29, 12); assert.equal(dayWord(new Date(2026, 11, 29, 1), now), "Today"); assert.equal(dayWord(new Date(2026, 11, 28, 23), now), "Yesterday"); assert.equal(dayWord("nope"), "");
    assert.equal(atWord("hey @Cla"), "cla"); assert.equal(atWord("@"), ""); assert.equal(atWord("mail a@b"), null); assert.equal(atWord("no"), null);
  });
});
describe("lists", () => {
  test("links open our own screens, others stay in the frame", () => {
    assert.equal(nativeHref("/lld-team/s/a/t/b"), "#/chat/a/b"); assert.equal(nativeHref("/lld-team/s/a"), "#/space/a"); assert.equal(nativeHref("/lld-team/s/a/files"), "#/r/lld-team/s/a/files"); assert.equal(nativeHref(null), null);
    assert.deepEqual(parseSpaceHash("#/space/a1"), { space: "a1", root: null }); assert.equal(parseSpaceHash("#/space/a/b"), null); assert.equal(parseSpaceHash("#/space/a%2Fb"), null);
  });
  test("a Space that names you comes first; archived ones are left out", () => {
    const S = (id, x = {}) => ({ id, createdAt: "2026-01-01T00:00:00Z", ...x }), un = { spaces: [{ spaceId: "b", unreadRoots: 4, unreadMentions: 0, threads: [] }, { spaceId: "c", unreadRoots: 0, unreadMentions: 1, threads: [{ unreadReplies: 2 }] }] };
    assert.deepEqual(orderSpaces([S("a"), S("b"), S("c"), S("d", { archived: true }), S("e")], un, new Map([["e", { postedAt: "2026-12-29T00:00:00Z" }]])).map((s) => [s.id, s.mentions, s.unread]), [["c", 1, 2], ["b", 0, 4], ["e", 0, 0], ["a", 0, 0]]);
    assert.deepEqual(counts(un), { mentions: 1, fresh: true }); assert.deepEqual(counts(null), { mentions: 0, fresh: false });
  });
  test("Activity: unread first with your name on top", () => {
    const i = (id, kind, unread, at) => ({ id, kind, unread, at: `2026-12-29T${at}:00:00Z` }), { fresh, rest } = splitActivity([i(1, "reply", true, "10"), i(2, "mention", true, "08"), i(3, "dm", false, "09"), i(4, "mention", true, "09")]);
    assert.deepEqual([fresh.map((x) => x.id), rest.map((x) => x.id)], [[4, 2, 1], [3]]);
    assert.equal(itemHref({ spaceId: "s", threadRootId: "r", message: { id: "m" } }), "#/chat/s/r"); assert.equal(itemHref({ spaceId: "s", message: { id: "m" } }), "#/chat/s/m");
    assert.equal(gist("**Hi** [@Kurt](#member:k1), see [the doc](https://x.example)\n> ok"), "Hi @Kurt, see the doc ok");
  });
  test("an alert's tap opens our screen; nothing is written as HTML", () => {
    assert.match(read("../harbor-app/sw.js"), /#\/chat\/\$\{at\[1\]\}\/\$\{at\[2\]\}/);
    assert.doesNotMatch(read("../harbor-app/spaces.js"), /innerHTML|insertAdjacentHTML|outerHTML/);
  });
});
