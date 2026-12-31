// #497 (runway 79, part 1): complaints about other tools, grouped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { card, isComplaint, MAX_QUOTE_WORDS, readPosts, themes } from "../src/complaints.ts";

test("proof: one loud person makes no theme", () => {
  const loud = Array.from({ length: 5 }, (_, i) => ({
    text: "This tool is way too expensive for what it gives",
    link: `https://example.test/p/${i}`,
    date: "2026-12-20",
    author: "same-person",
    public: true,
  }));
  const res = themes(readPosts(loud));
  assert.equal(res.status, "nothing found");
  assert.equal(res.singlePersonCount, 1);
});

test("proof: a quote is never longer than 14 words and card holds no contacts", () => {
  const longText = "This tool is so slow and sluggish every single morning when opening any big file please email bob@example.com";
  const posts = [
    { text: longText, link: "https://example.test/1", date: "2026-12-20", author: "alice", public: true },
    { text: "Very slow when loading reports", link: "https://example.test/2", date: "2026-12-21", author: "bob", public: true },
  ];
  const c = card(themes(readPosts(posts)));
  assert.equal(c.status, "ok");
  assert.equal(c.themes[0]!.theme, "slow");
  for (const q of c.themes[0]!.quotes) {
    assert.ok(q.text.split(/\s+/).length <= MAX_QUOTE_WORDS);
    assert.equal(q.text.includes("bob@example.com"), false);
  }
  assert.equal(JSON.stringify(c).includes("alice"), false);
});

test("proof: no link means it is not used and unread posts are counted", () => {
  const res = readPosts([
    { text: "Super expensive", date: "2026-12-20", public: true },
    { text: "Private note", link: "https://example.test/p", date: "2026-12-20", public: false },
  ]);
  assert.equal(res.status, "nothing found");
  assert.equal(res.counts.missingLink, 1);
  assert.equal(res.counts.notPublic, 1);
  assert.equal(res.counts.unread, 1);
});

test("proof: I love how fast it is is not a complaint", () => {
  assert.equal(isComplaint({ text: "I love how fast it is" }).verdict, "no");
  assert.equal(isComplaint({ text: "How do I export?" }).verdict, "no");
});

test("break cases: empty and unreadable input", () => {
  assert.equal(readPosts(null).status, "could not read");
  assert.equal(readPosts([]).status, "nothing found");
  assert.equal(themes(readPosts([{ text: "great tool", link: "https://example.test/x", date: "2026-12-20" }])).status, "nothing found");
});

test("review: a question or a plain fact about price is not a complaint; the same words said badly are", () => {
  for (const t of ["What does it cost?", "Pricing starts at $5 a month", "Their support is open on Monday"]) assert.notEqual(isComplaint({ text: t }).verdict, "yes", t);
  for (const t of ["Why does it cost so much, this is too expensive?", "Support never answered my ticket", "I was charged twice", "It crashed and I lost my draft"]) assert.equal(isComplaint({ text: t }).verdict, "yes", t);
});
test("review: posts with no name are one voice at most; a link must be a link; public must be said", () => {
  const p = (i: number, o = {}) => ({ text: "Way too expensive", link: `https://example.test/${i}`, date: "2026-12-20", public: true, ...o });
  assert.equal(themes(readPosts([p(1), p(2), p(3)])).status, "nothing found");
  assert.equal(themes(readPosts([p(1), p(2, { author: "a" })])).themes[0]!.peopleCount, 2);
  const c = readPosts([p(1, { link: "javascript:alert(1)" }), p(2, { public: undefined }), p(3, { public: undefined, visibility: "team" })]).counts;
  assert.deepEqual([c.kept, c.missingLink, c.notPublic], [0, 1, 2]);
});
