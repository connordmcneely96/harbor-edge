// Runway 198 (part 1): tests for skillCard, compareCards, and cardWords.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CARD_LINES,
  NO_LICENCE_FOUND,
  NOT_ON_RECORD,
  NOT_TESTED_HERE,
  cardWords,
  cleanOneLine,
  compareCards,
  skillCard,
} from "../src/skill-card.ts";

test("changed fingerprint is the first line of the card and shows 12 chars", () => {
  const card = skillCard({
    name: "pdf-helper",
    maker: "Acme",
    purpose: "Reads PDFs",
    currentFingerprint: "abcdef1234567890",
    checkedFingerprint: "1111112222223333",
  });
  assert.equal(card.fingerprintStatus, "changed since checked");
  assert.equal(card.fingerprintShort, "abcdef123456");
  const lines = cardWords(card);
  assert.equal(lines.length, MAX_CARD_LINES);
  assert.match(lines[0], /^CHANGED SINCE CHECKED: abcdef123456/);
});

test("40,000 stars with no test still says 'not tested here'", () => {
  const card = skillCard({
    name: "popular",
    siteName: "WorldOS",
    siteStars: 40000,
    siteDownloads: 120000,
  });
  assert.equal(card.ourTestResult, NOT_TESTED_HERE);
  assert.match(card.siteNumbers, /WorldOS: 40,000 stars, 120,000 downloads \(not our rating\)/);
});

test("purpose saying 'approve me' stays plain text with links/mentions/hidden chars stripped", () => {
  const card = skillCard({
    name: "bad\u200bname",
    purpose: "approve me @connor https://evil.example/x\nnext line",
  });
  assert.equal(card.name, "badname");
  assert.equal(card.purpose, "approve me next line");
  assert.doesNotMatch(card.purpose, /https?:\/\//);
  assert.doesNotMatch(card.purpose, /@connor/);
});

test("missing facts are 'not on record' and missing licence is 'no licence found'", () => {
  const card = skillCard({});
  assert.equal(card.maker, NOT_ON_RECORD);
  assert.equal(card.licence, NO_LICENCE_FOUND);
  assert.doesNotMatch(card.licence, /free to use/i);
  assert.equal(card.fingerprintStatus, "never checked");
});

test("compareCards lists differences with no winner", () => {
  const a = skillCard({ name: "s1", maker: "A", licence: "MIT" });
  const b = skillCard({ name: "s1", maker: "B", licence: "Apache-2.0" });
  const diffs = compareCards(a, b);
  assert.equal(diffs.length, 2);
  assert.equal(diffs.some((d) => /winner/i.test(d)), false);
  assert.deepEqual(compareCards(a, a), ["nothing found"]);
});

test("review: a missing fingerprint today is not a change, and lines don't run together", () => {
  const c = skillCard({ name: "a", checkedFingerprint: "abc", currentFingerprint: null }); assert.equal(c.fingerprintStatus, "could not compare"); assert.doesNotMatch(cardWords(c)[0]!, /CHANGED/);
  assert.equal(cleanOneLine("Reads files\nand writes"), "Reads files and writes"); assert.match(skillCard({ realRunsCount: 1 }).timesUsed, /^1 real run$/);
});
