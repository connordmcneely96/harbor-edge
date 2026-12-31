// Spot posts where people describe work they still do by hand (runway 210, part 1, #354).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MANUAL_KINDS, NO_SOURCE, group, manualWork, type ManualWorkHit } from "../src/manual-work.ts";

const LINK = "https://example.com/post/1";

test("proof: each of the five kinds is found", () => {
  const sample = [
    "I export it and drop it into Google Sheets.",
    "I have to re-type every order into the billing portal.",
    "Every Monday I check each invoice by hand.",
    "We spend hours chasing people for approvals.",
    "Our workaround is we still do this in a spreadsheet.",
  ].join(" ");
  const hits = manualWork(sample, { link: LINK, author: "alice" });
  const kinds = new Set(hits.map((h) => h.kind));
  for (const k of MANUAL_KINDS) {
    assert.equal(kinds.has(k), true, `missing kind ${k}`);
  }
  assert.equal(hits.every((h) => h.counts && h.source === LINK), true);
});

test("proof: ads with the same words are not hits", () => {
  const ad = "Stop copying by hand, try our tool today!\nI export it and paste it no more — free trial.";
  assert.deepEqual(manualWork(ad, { link: LINK, author: "vendor" }), []);
});

test("proof: negatives like 'I no longer export' are not hits", () => {
  assert.deepEqual(manualWork("I no longer export it and paste it into Excel.", { link: LINK }), []);
  assert.deepEqual(manualWork("I no longer copy this into Sheets.", { link: LINK }), []);
});

test("jokes, code, and quoted text are ignored", () => {
  assert.deepEqual(manualWork("I copy this into Notion every hour /s", { link: LINK }), []);
  assert.deepEqual(manualWork("Our workaround is awesome (jk)", { link: LINK }), []);
  assert.deepEqual(manualWork("```\nI export it and copy this into Excel\n```", { link: LINK }), []);
  assert.deepEqual(manualWork("`we still do this in a spreadsheet`", { link: LINK }), []);
  assert.deepEqual(manualWork("> I copy this into Slack every morning", { link: LINK }), []);
  assert.deepEqual(manualWork('He said: "I export it and copy this into CSV."', { link: LINK }), []);
});

test("proof: a hit with no link is 'no source' and does not count", () => {
  const hits = manualWork("I copy this into Excel every week.", { author: "bob" });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.source, NO_SOURCE);
  assert.equal(hits[0]!.counts, false);
  assert.deepEqual(group(hits), []);
});

test("proof: ten posts by one author count as one", () => {
  const allHits: ManualWorkHit[] = [];
  for (let i = 0; i < 10; i++) {
    allHits.push(
      ...manualWork("I copy this into Excel.", { link: `https://example.com/post/${i}`, author: "Alice" }),
    );
  }
  const grouped = group(allHits);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0]!.kind, "copying");
  assert.equal(grouped[0]!.tool, "Excel");
  assert.equal(grouped[0]!.authors, 1);
  assert.equal(grouped[0]!.hits, 10);
  const twoAuthors = group([
    ...allHits,
    ...manualWork("I copy this into Excel.", { link: "https://example.com/post/99", author: "Bob" }),
  ]);
  assert.equal(twoAuthors[0]!.authors, 2);
});

test("proof: a 60,000-character text ends quickly", () => {
  const big = "Everything runs fine here.\n".repeat(2300) + "We still do this in a spreadsheet.";
  assert.ok(big.length >= 60_000);
  const start = Date.now();
  const hits = manualWork(big, { link: LINK, author: "carol" });
  const elapsed = Date.now() - start;
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.kind, "workaround");
  assert.ok(elapsed < 1000, `took ${elapsed}ms`);
});

test("break: empty input and invalid values", () => {
  for (const bad of ["", " ", null, undefined, 42, {}, []]) {
    assert.deepEqual(manualWork(bad, { link: LINK }), []);
  }
  assert.deepEqual(group(null), []);
  assert.deepEqual(group([]), []);
  assert.deepEqual(manualWork("I copy this into Excel.", { link: "javascript:alert(1)" })[0]!.source, NO_SOURCE);
});

test("break: two calls at once do not share state", async () => {
  const [a, b] = await Promise.all([
    Promise.resolve().then(() => manualWork("I copy this into Slack.", { link: LINK, author: "a" })),
    Promise.resolve().then(() => manualWork("Our workaround uses Airtable.", { link: LINK, author: "b" })),
  ]);
  assert.equal(a[0]!.kind, "copying");
  assert.equal(b[0]!.kind, "workaround");
});

test("break: odd characters in author and tool names", () => {
  const hits = manualWork("I copy this into Excel.", {
    link: LINK,
    author: "Alice\u200b\n@everyone",
    tool: "Excel\u0000Sheet",
  });
  assert.equal(hits.length, 1);
  assert.doesNotMatch(hits[0]!.author ?? "", /[\n\u0000]/);
  assert.doesNotMatch(hits[0]!.tool, /[\n\u0000]/);
});

test("real posts: one stray word is not an ad, an old habit in another clause is not a no, unknown authors count once", () => {
  const link = "https://x.com/a/status/1";
  const kinds = (t: string) => manualWork(t, { link, author: "a" }).map((h) => h.kind);
  assert.deepEqual(kinds("I copy this into Excel and then apply the discount"), ["copying"]);
  assert.deepEqual(kinds("I used to use Zapier, now I copy this into Excel"), ["copying"]);
  assert.deepEqual(kinds("I\u2019m copying rows from PDFs into Excel"), ["copying"]);
  assert.deepEqual(kinds("We used to copy this into Excel"), []);
  assert.deepEqual(kinds("I copy this into Excel. Get 20% off with our tool"), []);
  const same = ["@Bob", "bob"].flatMap((author) => manualWork("I copy this into Excel", { link, author }));
  assert.equal(group(same)[0]!.authors, 1);
  const unknown = [1, 2, 3].flatMap(() => manualWork("I copy this into Excel", { link }));
  assert.equal(group(unknown)[0]!.authors, 1);
});
