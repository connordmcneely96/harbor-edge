// Runway 172 (part 1): tests for forSpeech, leftOver, and chunks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chunks, forSpeech, leftOver } from "../src/speech-text.ts";

const FENCE = "`".repeat(3);

test("stage directions are removed while real bracket content stays", () => {
  const spoken = forSpeech("[pause] Result (two of three passed) [whispers] done.");
  assert.doesNotMatch(spoken, /pause/i);
  assert.doesNotMatch(spoken, /whispers/i);
  assert.match(spoken, /two of three passed/i);
  assert.deepEqual(leftOver(spoken), []);
});

test("warnings and 'not' are never dropped", () => {
  const spoken = forSpeech("Warning: [sighs] do not deploy until #668 passes.");
  assert.match(spoken, /\bwarning\b/i);
  assert.match(spoken, /\bdo not deploy\b/i);
  assert.match(spoken, /number 668/i);
});

test("code-only text says there is code in the message and is not empty", () => {
  const spoken = forSpeech(`${FENCE}ts\nconst x = 1;\n${FENCE}`);
  assert.ok(spoken.length > 0);
  assert.match(spoken, /there is code in the message/i);
  assert.deepEqual(leftOver(spoken), []);
});

test("emoji between words leaves one space", () => {
  const spoken = forSpeech("Hello🚀world");
  assert.equal(spoken, "Hello world");
});

test("links, commits, issue numbers, ratios, and times read naturally", () => {
  const spoken = forSpeech("See [](https://www.example.com/a), commit 61bdae4, #668, 3/5 at 16:44.");
  assert.match(spoken, /a link to example\.com/);
  assert.match(spoken, /a commit/);
  assert.match(spoken, /number 668/);
  assert.match(spoken, /3 of 5/);
  assert.match(spoken, /4 44 PM/);
});

test("leftOver catches things a voice would stumble on", () => {
  const dirty = `[pause] check https://example.com ${FENCE}x${FENCE} 🚀 01M5VCZ41W4EZC60J0RFA53CJQ`;
  const issues = leftOver(dirty);
  assert.ok(issues.includes("code fence"));
  assert.ok(issues.includes("raw url"));
  assert.ok(issues.includes("emoji"));
  assert.ok(issues.includes("card id"));
  assert.ok(issues.some((i) => i.startsWith("stage direction: pause")));
});

test("chunks splits at sentence ends and never breaks numbers or abbreviations", () => {
  const text = "Version 3.14 is ready. Dr. Smith checked it. Next step is review.";
  const parts = chunks(text, 28);
  assert.ok(parts.every((p) => p.length <= 28));
  assert.ok(parts.some((p) => p.includes("3.14")));
  assert.ok(parts.some((p) => p.includes("Dr. Smith")));
  assert.deepEqual(chunks("", 20), []);
});

test("review: directions with a length, card ids, checkboxes and tables", () => {
  assert.equal(forSpeech("Wait. [long pause] Go. [pause 2 seconds] Now."), "Wait. Go. Now."); assert.equal(forSpeech("(two of three passed)"), "two of three passed"); assert.equal(forSpeech("(brief notes)"), "brief notes");
  assert.equal(forSpeech("Approve H-7D6VKE today"), "Approve today"); assert.equal(forSpeech("- [ ] Do not deploy"), "Do not deploy");
  const t = forSpeech("| Name | State |\n|---|---|\n| Night check | red |"); assert.equal(t, "Name, State. Night check, red."); assert.deepEqual(leftOver(t), []); assert.ok(leftOver("| a | b |").includes("markdown mark"));
});
