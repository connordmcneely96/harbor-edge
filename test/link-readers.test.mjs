import { test } from "node:test";
import assert from "node:assert/strict";
import { check, key, kindOf, linksIn, plan } from "../scripts/link-readers.mjs";

test("each kind of link has its own reader", () => {
  const p = plan("https://x.com/a/status/1?s=20 https://twitter.com/a/status/1 (https://youtu.be/abc), https://github.com/a/b. https://docs.x.ai/grok https://docs.google.com/document/d/1");
  assert.deepEqual(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.length])), { Grok: 1, Gemini: 1, Claude: 2, "a person": 1 });
  assert.equal(kindOf("https://x.com/a/status/1/video/1"), "x"); assert.equal(kindOf("https://notx.com/a"), "web"); assert.equal(kindOf("https://x.com.evil.io/a"), "web");
  assert.equal(kindOf("javascript:alert(1)"), null); assert.equal(kindOf("https://me:pw@site.com"), "private");
});
test("two spellings are one link, two videos are two", () => {
  assert.equal(key("https://x.com/Ab/status/1?s=20"), key("https://twitter.com/ab/status/1/photo/1"));
  assert.notEqual(key("https://youtube.com/watch?v=Aa"), key("https://youtube.com/watch?v=aa"));
});
const L = "https://x.com/a/status/1", head = "Build it.\n\n## Sources read\n";
test("an order with an unread link may not be filed", () => {
  assert.equal(check("Build it.").ok, false); assert.equal(check(head).ok, false);
  assert.equal(check(head + "No links behind it.\n").ok, true);
  assert.equal(check(head + `- ${L} | Grok | full | 2027-01-01 | took: a limit of 3\n\n## Files\n- src/a.ts\n`).ok, true);
  assert.match(check(head + `- ${L} | Grok | full | 2027-01-01 |\n`).faults.join(), /nothing under took/);
  assert.match(check(head + `- ${L} | Grok | part | 2027-01-01 | took: x | missed: the picture\n`).faults.join(), /only one reader tried. Next: Claude/);
  assert.equal(check(head + `- ${L} | Grok | part | 2027-01-01 | took: x | missed: the picture\n- ${L} | Claude | part | 2027-01-01 | took: y | missed: the video\n`).ok, true);
  assert.match(check(head + "No links behind it.\n", [L]).faults.join(), /behind this sprint/);
});
test("links lose the full stop after them, not their own brackets' text", () => assert.deepEqual(linksIn("see (https://a.io/b). and https://a.io/b"), ["https://a.io/b"]));
