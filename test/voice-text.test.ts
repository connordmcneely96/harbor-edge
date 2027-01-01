import { test } from "node:test";
import assert from "node:assert/strict";
import { DAILY_RECORDINGS, MAX_BYTES, addWords, dayOf, fits, heard, sizeCheck, toBase64 } from "../src/voice-text.ts";

test("size: the edge of 2 MB, empty and unknown are three answers", () => {
  assert.equal(sizeCheck(MAX_BYTES), "ok");
  assert.equal(sizeCheck(MAX_BYTES + 1), "too-big");
  assert.equal(sizeCheck(0), "empty");
  assert.equal(sizeCheck(null), "unknown");
  assert.equal(sizeCheck(Number.NaN), "unknown");
});
test("limit: recording 60 fits, recording 61 is refused, an unreadable count refuses", () => {
  assert.equal(fits(DAILY_RECORDINGS - 1), true);
  assert.equal(fits(DAILY_RECORDINGS), false);
  assert.equal(fits(null), false);
  assert.equal(fits(-1), false);
  assert.equal(fits(Number.NaN), false);
});
test("the day turns over at UTC midnight, to the millisecond", () => {
  assert.equal(dayOf(Date.UTC(2027, 0, 1, 23, 59, 59, 999)), "2027-01-01");
  assert.equal(dayOf(Date.UTC(2027, 0, 2, 0, 0, 0, 0)), "2027-01-02");
});
test("heard: words, silence and unreadable stay three different answers", () => {
  assert.deepEqual(heard({ text: "  hello   there " }), { kind: "words", text: "hello there" });
  assert.deepEqual(heard({ transcription_info: { text: "hi" } }), { kind: "words", text: "hi" });
  assert.deepEqual(heard({ text: "   " }), { kind: "silence" });
  assert.deepEqual(heard({ text: "" }), { kind: "silence" });
  assert.deepEqual(heard({}), { kind: "unreadable" });
  assert.deepEqual(heard(null), { kind: "unreadable" });
  assert.deepEqual(heard({ text: 5 }), { kind: "unreadable" });
});
test("saying 'approve H-123' only comes back as those words", () => {
  const h = heard({ text: "approve H-123 and merge and deploy" });
  assert.deepEqual(h, { kind: "words", text: "approve H-123 and merge and deploy" });
  assert.deepEqual(Object.keys(h).sort(), ["kind", "text"]); // nothing else can ride along
});
test("odd characters: control characters go, emoji and other scripts stay, length is capped", () => {
  const h = heard({ text: "a\u0000b‪c 日本語 🎤" });
  assert.equal(h.kind === "words" && h.text, "a b‪c 日本語 🎤".replace("‪", "‪"));
  const long = heard({ text: "x".repeat(20000) });
  assert.equal(long.kind === "words" && long.text.length, 8000);
});
test("addWords: new words go after what is in the box, nothing is dropped", () => {
  assert.equal(addWords("", "hello"), "hello");
  assert.equal(addWords("first", "second"), "first second");
  assert.equal(addWords("first ", "second"), "first second");
  assert.equal(addWords("first\n", "second"), "first\nsecond");
  assert.equal(addWords("keep me", "   "), "keep me");
});
test("toBase64 matches Buffer for a large input", () => {
  const b = new Uint8Array(100_000).map((_, i) => i % 251);
  assert.equal(toBase64(b), Buffer.from(b).toString("base64"));
});
