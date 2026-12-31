// Spot posts where people describe work they still do by hand (runway 210, part 1, #354).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { MANUAL_KINDS, NO_SOURCE, cardLine, compact, group, manualWork, quote, scan, weekLine, type ManualWorkHit } from "../src/manual-work.ts";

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

// ── part 2 ──
const pub = (text: unknown, extra: Record<string, unknown> = {}) => scan({ text, url: LINK, author: "ann", private: false, ...extra });

test("part 2: a post with no link gets no line", () => {
  assert.equal(pub("I copy this into a sheet every day.", { url: "" }), null);
  assert.equal(pub("I copy this into a sheet every day.", { url: "not a link" }), null);
  assert.equal(cardLine(manualWork("I copy this into a sheet every day.")[0]), "");
});

test("part 2: 'I love copying recipes' is not manual work, and a hit is one line with a short quote and the link", () => {
  assert.deepEqual(pub("I love copying recipes."), []);
  const hits = pub("I copy this into a sheet every day, and then I also copy it over to a second one, and a third, and a fourth, and a fifth.")!;
  const line = cardLine(hits[0]);
  assert.match(line, /\(copying\)/);
  assert.ok(line.endsWith(LINK));
  assert.equal(line.split("\n").length, 1);
  const q = /“(.*)”/.exec(line)![1]!;
  assert.ok(q.replace(/…/g, "").split(" ").length <= 14, q);
});

test("part 2: private saves are never searched; failed load is 'not read', not 'nothing found'", () => {
  assert.equal(pub("I copy this into a sheet every day.", { private: true }), null);
  assert.equal(scan({ text: "I copy this into a sheet.", url: LINK }), null); // privacy unstated = not searched
  assert.equal(pub(""), null);
  assert.equal(pub(undefined), null);
  assert.equal(pub("   \n"), null);
  assert.deepEqual(pub("Lovely weather today."), []);
});

test("part 2: the quote cannot ping an agent or break the line (odd characters)", () => {
  const h = pub("@Grok [x](http://evil.example) I copy `this` into a sheet \u202e\u0000 every day.")!;
  const line = cardLine(h[0]);
  assert.equal(line.includes("@Grok"), false);
  assert.equal(/\[|\]\(|\u202e|\u0000/.test(line), false);
  assert.equal(quote({ sentence: "", phrase: "" }), "");
  assert.ok(cardLine({ ...h[0]!, source: "http://a.example/x(1)" }).endsWith("x%281%29"));
});

test("part 2: '#ad' after a space is an ad (fault fixed in part 1)", () => {
  assert.deepEqual(manualWork("I copy this into a sheet every day. Buy now #ad", LINK), []);
});

test("part 2: the Sunday line says kinds only from three or more people", () => {
  const mk = (kind: string, author: string | null, source = LINK) => ({ kind, tool: "Excel", author, source, counts: true });
  assert.equal(weekLine([]), "");
  assert.equal(weekLine(undefined), "");
  assert.equal(weekLine([mk("copying", "a"), mk("copying", "b")]), "");
  assert.equal(weekLine([mk("copying", "a"), mk("copying", "A"), mk("copying", "@a")]), ""); // one person three times
  assert.equal(weekLine([mk("copying", null), mk("copying", null), mk("copying", null)]), ""); // no author proves nothing more
  assert.equal(weekLine([mk("copying", "a", NO_SOURCE), mk("copying", "b", NO_SOURCE), mk("copying", "c", NO_SOURCE)]), "");
  const three = [mk("copying", "a"), mk("copying", "b"), mk("copying", "c"), mk("checking", "a")];
  assert.match(weekLine(three), /copying \(3 people\)/);
  assert.equal(weekLine(three).includes("checking"), false);
});

test("part 2: compact keeps no words from the post", () => {
  const h = pub("I copy this into a sheet every day.")!;
  assert.equal(JSON.stringify(compact(h)).includes("sheet every day"), false);
});

test("part 2: empty and huge input are fine", () => {
  assert.deepEqual(pub(""), null);
  const big = "word ".repeat(20000) + "I copy this into a sheet.";
  const t = Date.now();
  assert.equal(pub(big)!.length, 1);
  assert.ok(Date.now() - t < 2000);
});

function brain(storage: Partial<{ put: unknown; list: unknown }> = {}) {
  const kv = new Map<string, unknown>(), db = new DatabaseSync(":memory:");
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: {
    sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
    list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null, ...storage,
  } };
  return { b: new IntakeBrain(ctx as never, {} as never) as any, kv };
}
const cand = (o: Record<string, unknown> = {}) => ({ id: "web:1", source: "web", url: LINK, title: "t", author: "ann", text: "I copy this into a sheet every day.", ...o });

test("part 2 in the brain: a public card gets one line and is recorded once; private and unread are not", async () => {
  const { b, kv } = brain();
  const line = await b.manualLine(cand());
  assert.match(line, /Done by hand \(copying\)/);
  await b.manualLine(cand());
  assert.equal(kv.size, 1);
  assert.equal(await b.manualLine(cand({ privateSpace: "sp1" })), "");
  assert.equal(await b.manualLine(cand({ url: "https://x.example/s?token=abc" })), ""); // secret link = team data
  assert.equal(await b.manualLine(cand({ source: "idea" })), "");
  assert.equal(await b.manualLine(cand({ text: "" })), "");
  assert.equal(await b.manualLine(cand({ url: "" })), "");
  assert.equal(kv.size, 1);
});

test("part 2 in the brain: a throw in this part never stops the card or the numbers", async () => {
  const bad = brain({ put: async () => { throw new Error("disk"); }, list: async () => { throw new Error("disk"); } });
  assert.match(await bad.b.manualLine(cand()), /Done by hand/); // the line survives a failed save
  assert.equal(await bad.b.manualWeek(), ""); // unreadable record: nothing said, never "0"
  const boom = cand(); Object.defineProperty(boom, "text", { get() { throw new Error("x"); } });
  assert.equal(await brain().b.manualLine(boom), "");
});
