// T05 (runway 56) · The Atlas as a table (src/atlas.ts). Every row here is made up.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ATLAS_FIELDS, atlasForPhase, parseAtlas } from "../src/atlas.ts";

const HEADER = "| id | title | link | section | phase | licence word | held | care list |";
const SEP = "|---|---|---|---|---|---|---|---|";

// 8 made-up data rows: phase A has 4 (one Held, one care list), phase B has 2,
// and 2 rows cannot be read.
const TABLE = [
  "# Made-up Atlas",
  HEADER,
  SEP,
  "| a1 | Alpha one | https://example.com/a1 | Notes | A | open | no | no |",
  "| a2 | Alpha two | https://example.com/a2 | Notes | A | held | yes | no |",
  "| a3 | Alpha three | https://example.com/a3 | Tools | a | share | no | yes |",
  "| a4 | Alpha four | https://example.com/a4 | Tools | A | open | | |",
  "| b1 | Beta one | https://example.com/b1 | Notes | B | open | no | no |",
  "| b2 | Beta two | https://example.com/b2 | Notes | B | open | no | no |",
  "| b3 | Beta three | https://example.com/b3 | Notes | | open | no | no |",
  "| b4 | Beta four | | Notes | B | open | maybe | no |",
].join("\n");

describe("atlas table", () => {
  test("proof: one phase returns that phase's rows, the count matches the input, and no Held or care-list row comes back", () => {
    const r = atlasForPhase(TABLE, "A");
    assert.deepEqual(r.links, ["https://example.com/a1", "https://example.com/a4"]);
    assert.deepEqual(r.rows.map((x) => x.id), ["a1", "a4"]);
    for (const row of r.rows) {
      assert.equal(row.phase.toLowerCase(), "a");
      assert.equal(row.held, false);
      assert.equal(row.careList, false);
    }
    assert.ok(!r.links.includes("https://example.com/a2"));
    assert.ok(!r.links.includes("https://example.com/a3"));

    const c = r.counts;
    assert.equal(c.input, 8);
    assert.equal(c.read, 6);
    assert.equal(c.unreadable, 2);
    assert.equal(c.read + c.unreadable, c.input);
    assert.equal(c.returned + c.excluded + c.otherPhases + c.unreadable, c.input);
    assert.equal(c.inPhase, 4);
    assert.equal(c.returned, 2);
    assert.equal(c.excluded, 2);
    assert.equal(c.otherPhases, 2);
    assert.deepEqual(r.excluded, [
      { row: 2, id: "a2", why: ["held"] },
      { row: 3, id: "a3", why: ["care list"] },
    ]);
  });

  test("a row that cannot be read is counted and reported with its row number and reasons", () => {
    const t = parseAtlas(TABLE);
    assert.equal(t.unreadable.length, 2);
    assert.deepEqual(t.unreadable[0], { row: 7, reasons: ["phase is missing"] });
    assert.equal(t.unreadable[1]!.row, 8);
    assert.ok(t.unreadable[1]!.reasons.includes("link is missing"));
    assert.ok(t.unreadable[1]!.reasons.some((x) => x.startsWith("held ")));
    assert.deepEqual(t.problems, []);
  });

  test("every field is read", () => {
    const row = parseAtlas(TABLE).rows[0]!;
    for (const f of ATLAS_FIELDS) assert.ok(f in row, f);
    assert.deepEqual(
      { id: row.id, title: row.title, link: row.link, section: row.section, phase: row.phase, licence: row.licence, held: row.held, careList: row.careList },
      { id: "a1", title: "Alpha one", link: "https://example.com/a1", section: "Notes", phase: "A", licence: "open", held: false, careList: false },
    );
  });

  test("a licence word of Held keeps the row out even when the held cell says no", () => {
    const table = [HEADER, SEP, "| x1 | X | https://example.com/x | S | P | Held | no | no |", "| x2 | Y | https://example.com/y | S | P | open | no | no |"].join("\n");
    const r = atlasForPhase(table, "P");
    assert.deepEqual(r.links, ["https://example.com/y"]);
    assert.deepEqual(r.excluded, [{ row: 1, id: "x1", why: ["held"] }]);
  });

  test("a row that is both Held and on the care list is reported with both reasons", () => {
    const table = [HEADER, SEP, "| x1 | X | https://example.com/x | S | P | open | yes | yes |"].join("\n");
    const r = atlasForPhase(table, "P");
    assert.deepEqual(r.links, []);
    assert.deepEqual(r.excluded, [{ row: 1, id: "x1", why: ["held", "care list"] }]);
  });

  test("header names may vary in case, spacing and spelling, and column order does not matter", () => {
    const table = [
      "| Care-List | HELD | License | Phase | Link | Title | ID | Section |",
      "|---|---|---|---|---|---|---|---|",
      "| no | no | open | one | https://example.com/1 | First | f1 | S |",
      "| yes | no | open | one | https://example.com/2 | Second | f2 | S |",
    ].join("\n");
    const r = atlasForPhase(table, "ONE");
    assert.deepEqual(r.links, ["https://example.com/1"]);
    assert.equal(r.rows[0]!.licence, "open");
  });

  test("an escaped pipe inside a cell is kept", () => {
    const table = [HEADER, SEP, "| p1 | Pipes \\| inside | https://example.com/p | S | P | open | no | no |"].join("\n");
    assert.equal(parseAtlas(table).rows[0]!.title, "Pipes | inside");
  });

  test("rows as objects, and rows as arrays with a header, parse the same as table text", () => {
    const objects = [
      { id: "o1", title: "One", link: "https://example.com/o1", section: "S", phase: "P", "licence word": "open", held: false, "care list": false },
      { id: "o2", title: "Two", link: "https://example.com/o2", section: "S", phase: "P", "licence word": "open", held: true, "care list": false },
      { id: "o3", title: "Three", link: "", section: "S", phase: "P", "licence word": "open", held: false, "care list": false },
    ];
    const arrays = [
      ["id", "title", "link", "section", "phase", "licence word", "held", "care list"],
      ["o1", "One", "https://example.com/o1", "S", "P", "open", "no", "no"],
      ["o2", "Two", "https://example.com/o2", "S", "P", "open", "yes", "no"],
      ["o3", "Three", "", "S", "P", "open", "no", "no"],
    ];
    for (const input of [objects, arrays]) {
      const r = atlasForPhase(input, "P");
      assert.deepEqual(r.links, ["https://example.com/o1"]);
      assert.equal(r.counts.input, 3);
      assert.equal(r.counts.unreadable, 1);
      assert.deepEqual(r.unreadable, [{ row: 3, reasons: ["link is missing"] }]);
    }
  });

  test("a row with the wrong number of cells is unreadable and reported", () => {
    const table = [HEADER, SEP, "| s1 | Short | https://example.com/s | S | P |", "| s2 | Fine | https://example.com/f | S | P | open | no | no |"].join("\n");
    const r = atlasForPhase(table, "P");
    assert.deepEqual(r.links, ["https://example.com/f"]);
    assert.equal(r.unreadable.length, 1);
    assert.ok(r.unreadable[0]!.reasons[0]!.includes("cells"));
  });

  test("a table missing a required column reports every row as unreadable, never silently", () => {
    const table = ["| id | title | link | phase | held |", "|---|---|---|---|---|", "| m1 | M | https://example.com/m | P | no |", "| m2 | N | https://example.com/n | P | no |"].join("\n");
    const r = atlasForPhase(table, "P");
    assert.deepEqual(r.links, []);
    assert.equal(r.counts.input, 2);
    assert.equal(r.counts.unreadable, 2);
    assert.deepEqual(r.problems, ["missing column: careList"]);
  });

  test("an unknown phase returns nothing, and the counts still match the input", () => {
    const r = atlasForPhase(TABLE, "Z");
    assert.deepEqual(r.links, []);
    assert.equal(r.counts.otherPhases, 6);
    assert.equal(r.counts.returned + r.counts.excluded + r.counts.otherPhases + r.counts.unreadable, r.counts.input);
  });

  test("a parsed table can be passed straight in", () => {
    const parsed = parseAtlas(TABLE);
    assert.deepEqual(atlasForPhase(parsed, "B").links, ["https://example.com/b1", "https://example.com/b2"]);
  });

  test("the module is pure: it does not change its input", () => {
    const copy = TABLE.slice();
    atlasForPhase(TABLE, "A");
    assert.equal(TABLE, copy);
  });
});

describe("a Held or care-list link never slips through", () => {
  const head = "| id | title | link | section | phase | licence | held | care list |\n|--|--|--|--|--|--|--|--|\n";
  test("the section marks a row, even with blank flags", () => {
    const r = atlasForPhase(`${head}| 1 | a | https://x.test/a | Held | P1 | MIT | | |\n| 2 | b | https://x.test/b | Care list | P1 | MIT | | |`, "P1");
    assert.deepEqual(r.links, []);
    assert.deepEqual(r.excluded.map((e) => e.why), [["held"], ["care list"]]);
  });
  test("the same link Held in another row or phase stays out", () => {
    const r = atlasForPhase(`${head}| 1 | a | https://x.test/a | s | P1 | MIT | no | no |\n| 2 | a | https://www.x.test/a/ | s | P2 | MIT | yes | no |`, "P1");
    assert.deepEqual(r.links, []);
  });
  test("a row that does not say whether it is Held is reported, not returned", () => {
    const r = atlasForPhase([{ id: "1", title: "a", link: "https://x.test/a", phase: "P1" }, { id: "2", title: "b", link: "https://x.test/b", phase: "P1", held: "no", careList: "no" }], "P1");
    assert.deepEqual(r.links, ["https://x.test/b"]);
    assert.equal(r.counts.unreadable, 1);
  });
});
