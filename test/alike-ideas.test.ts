// Runway 309: saved ideas that are like one, why, how they relate, and where their sprint is.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { NOTHING_LIKE, alike, relation, sprintState, type Idea } from "../src/alike-ideas.ts";

const idea = (over: Partial<Idea> & { id: string }): Idea => ({ title: "", ...over });
const plain = (x: ReturnType<typeof alike>) => x.map((m) => ({ id: m.idea.id, why: m.why, score: m.score }));

describe("alike ideas", () => {
  test("proof: one web address is the same link, however it was written, and comes first", () => {
    const me: Idea = { id: "a", title: "Offline maps", links: ["http://www.example.com/maps/?utm_source=x"], embedding: [1, 0] };
    const two: Idea = { id: "b", title: "Another", links: ["HTTPS://example.com/maps?utm_medium=y"] };
    const close: Idea = { id: "c", title: "Offline maps", links: ["https://example.com/other/"], embedding: [1, 0] };
    const out = alike(me, [close, two], "ann");
    assert.deepEqual(out.map((m) => [m.idea.id, m.why, m.score]), [["b", "same link", 1], ["c", "close in meaning", 1]]);
    assert.equal(alike(me, [idea({ id: "d", links: ["https://example.com/maps/extra"] })], "ann").length, 0);
  });

  test("numbers on both: cosine similarity, close in meaning only from 0.35", () => {
    const me = idea({ id: "me", title: "A", embedding: [1, 0] });
    const out = alike(me, [
      idea({ id: "near", title: "B", embedding: [1, 0.1] }),
      idea({ id: "edge", title: "C", embedding: [0.35, Math.sqrt(1 - 0.35 ** 2)] }),
      idea({ id: "far", title: "D", embedding: [0, 1] }),
    ], "ann");
    assert.deepEqual(out.map((m) => [m.idea.id, m.why]), [["near", "close in meaning"], ["edge", "close in meaning"]]);
    assert.ok(out[0]!.score > out[1]!.score);
  });

  test("words: title, summary and tags; small words left out; two shared words are the lowest mark", () => {
    const me = idea({ id: "me", title: "The offline phone map", summary: "Works with no signal", tags: ["maps"] });
    const other = idea({ id: "o", title: "Offline maps", summary: "A phone in the dark", tags: ["phone"] });
    const onlyOne = idea({ id: "one", title: "Offline recipe", summary: "A spoon in the dark" });
    const stopped = idea({ id: "stop", title: "The of and to", summary: "the and to of" });
    const out = alike(me, [onlyOne, other, stopped], "ann");
    assert.deepEqual(out.map((m) => [m.idea.id, m.why, m.score]), [["o", "shares: maps, offline, phone", 3]]);
    assert.equal(alike(stopped, [me], "ann").length, 0);
  });

  test("meaning and words may mix, but every result says which was used", () => {
    const me = idea({ id: "me", title: "Offline phone maps", embedding: [1, 0] });
    const meaning = idea({ id: "m", title: "Atlas", embedding: [0.99, 0.01] });
    const words = idea({ id: "w", title: "Offline phone notes" });
    const out = alike(me, [words, meaning], "ann");
    assert.deepEqual(out.map((m) => [m.idea.id, m.why]), [["m", "close in meaning"], ["w", "shares: offline, phone"]]);
  });

  test("different lengths, only zeros and empty lists fall back to words; no division by zero", () => {
    const me = idea({ id: "me", title: "Quiet radio voice", embedding: [0, 0] });
    const diff = idea({ id: "d", title: "Quiet radio music", embedding: [1, 0, 0] });
    const zeros = idea({ id: "z", title: "Quiet radio news", embedding: [0, 0] });
    const out = alike(me, [diff, zeros], "ann");
    assert.deepEqual(out.map((m) => [m.idea.id, m.why]), [["d", "shares: quiet, radio"], ["z", "shares: quiet, radio"]]);
    const sameLengthZeros = idea({ id: "me2", title: "Alpha beta", embedding: [0, 0] });
    assert.deepEqual(plain(alike(sameLengthZeros, [idea({ id: "x", title: "Alpha beta", embedding: [0, 0] })], "ann")), [{ id: "x", why: "shares: alpha, beta", score: 2 }]);
    assert.deepEqual(alike(idea({ id: "empty", title: "Alpha beta", embedding: [] }), [idea({ id: "y", title: "Alpha beta", embedding: [1, 2] })], "ann").map((m) => m.why), ["shares: alpha, beta"]);
  });

  test("at most max, five by default; none is 'Nothing like it yet'", () => {
    const me = idea({ id: "me", title: "Shared alpha beta" });
    const many = Array.from({ length: 8 }, (_, i) => idea({ id: `i${i}`, title: `Shared alpha beta ${i}` }));
    assert.equal(alike(me, many, "ann").length, 5);
    assert.equal(alike(me, many, "ann", 2).length, 2);
    assert.equal(alike(me, many, "ann", 0).length, 0);
    assert.deepEqual(alike(idea({ id: "me", title: "Nothing" }), many, "ann"), []);
    assert.equal(NOTHING_LIKE, "Nothing like it yet");
  });

  test("proof: another person's private idea is nowhere, not even with the same link; its owner sees it", () => {
    const me = idea({ id: "me", title: "Private plans", links: ["https://example.com/p"] });
    const secret = idea({ id: "s", title: "Private plans", owner: "sam", private: true, links: ["https://example.com/p"] });
    const visible = idea({ id: "v", title: "Private plans", links: ["https://example.com/v"] });
    assert.deepEqual(alike(me, [secret, visible], "ann").map((m) => m.idea.id), ["v"]);
    assert.deepEqual(alike(me, [secret], "sam").map((m) => m.idea.id), ["s"]);
    assert.deepEqual(alike(secret, [me], "ann"), []);
    assert.deepEqual(alike(idea({ id: "x", private: true, title: "x" }), [visible], "ann"), []);
  });

  test("empty, odd names and malformed lists do not throw", () => {
    assert.deepEqual(alike(null as never, [], "ann"), []);
    assert.deepEqual(alike(idea({ id: "x" }), "no" as never, "ann"), []);
    const odd = idea({ id: "üñî", title: "Café 東京 ✨", summary: "naïve — 地図", tags: ["café", "地図"] });
    const other = idea({ id: "other", title: "Café 地図", summary: "東京", tags: ["naïve"] });
    const out = alike(odd, [other, null as never, { title: "no id" } as never], "ann");
    assert.equal(out[0]!.idea.id, "other");
    assert.match(out[0]!.why, /^shares: /);
  });
});

describe("how ideas relate", () => {
  test("a person, a citation, or a suggestion (always marked as one)", () => {
    assert.equal(relation({ kind: "added by a person" }, null), "added by a person");
    assert.equal(relation(null, { kind: "cited" }), "cited");
    assert.equal(relation({ kind: "suggested" }, { kind: "suggested" }), "suggested");
    assert.equal(relation(null, null), null);
  });

  test("proof: a refused suggestion never returns; a yes is kept, still marked suggested", () => {
    assert.equal(relation({ kind: "suggested", answer: "no" }, { kind: "suggested" }), "refused");
    assert.equal(relation({ kind: "suggested" }, { kind: "suggested", answer: "no" }), "refused");
    assert.equal(relation({ kind: "suggested", answer: "yes" }, { kind: "added by a person" }), "suggested");
    assert.equal(relation({ kind: "suggested", answer: "no" }, { kind: "suggested", answer: "yes" }), "refused");
  });

  test("a person's link or citation wins over a suggestion; a wrong record is not on record", () => {
    assert.equal(relation({ kind: "suggested" }, { kind: "added by a person" }), "added by a person");
    assert.equal(relation({ kind: "suggested" }, { kind: "cited" }), "cited");
    assert.equal(relation({ kind: "cited" }, { kind: "added by a person" }), "added by a person");
    for (const bad of [{ kind: "maybe" }, { answer: "maybe" }, "nope", 7]) assert.equal(relation(bad as never, { kind: "suggested" }), "could not read");
  });
});

describe("the idea's sprint", () => {
  test("proof: a done sprint shows done; being built and waiting are read from the plan", () => {
    assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), [{ id: "s1", status: "done" }]), "done");
    for (const status of ["building", "built", "part", "review"]) assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), [{ id: "s1", status }]), "being built", status);
    for (const status of ["todo", "hold", "skip", "waiting"]) assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), [{ id: "s1", status }]), "waiting", status);
  });

  test("no sprint, nothing found and could not read stay three answers", () => {
    assert.equal(sprintState(idea({ id: "a" }), []), "no sprint");
    assert.equal(sprintState(idea({ id: "a", sprint: "" }), null), "no sprint");
    assert.equal(sprintState(idea({ id: "a", sprint: "s2" }), [{ id: "s1", status: "done" }]), "could not read");
    assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), null), "could not read");
    assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), "no" as never), "could not read");
    assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), [{ id: "s1" }]), "could not read");
    assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), [{ id: "s1", status: "weird" }]), "could not read");
    assert.equal(sprintState(idea({ id: "a", sprint: "s1" }), [{ id: "s1", status: "done" }, { id: "s1", status: "todo" }]), "could not read");
    assert.equal(sprintState(null as never, []), "could not read");
  });
});
