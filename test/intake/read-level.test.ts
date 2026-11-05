// 631A: the read level on every card and in knowledge/ — set in code from what intake could read.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readLevel, READ_LABEL } from "../../src/intake.ts";
import { renderSourceNote } from "../../src/garden.ts";

const long = "Agents hand work to each other through typed tasks with evidence and budgets. ".repeat(4);

describe("read level (631A)", () => {
  test("YouTube is watched", () => assert.equal(readLevel({ source: "youtube", text: "" }), "video"));
  test("a web page with text is page", () => assert.equal(readLevel({ source: "web", text: long }), "page"));
  test("an X post's own text is post; with its linked page read, page", () => {
    assert.equal(readLevel({ source: "x", text: long }), "post");
    assert.equal(readLevel({ source: "x", text: `short post\n\nLinked page (https://e.com): Title\n${long}` }), "page");
  });
  test("an unreadable source with the saver's note is note-only", () => {
    assert.equal(readLevel({ source: "web", text: "https://bot-mail-hub.example", note: "A design for agents handing work to each other by email" }), "note-only");
  });
  test("nothing readable and no note is blocked", () => {
    assert.equal(readLevel({ source: "web", text: "https://postman.com/x" }), "blocked");
    assert.equal(readLevel({ source: "web", text: "", note: "hm" }), "blocked");
  });
  test("every level has a label", () => {
    for (const l of ["video", "page", "post", "note-only", "blocked"] as const) assert.ok(READ_LABEL[l].length > 3);
    assert.match(READ_LABEL["note-only"], /couldn't be read/);
  });
  test("the knowledge/ note carries it in its properties", () => {
    const md = renderSourceNote({ harborId: "url:https://e.com|harbor-edge", title: "T", url: "https://e.com", source: "web", author: "", captured: "2026-11-05", status: "carded", priority: "P1", wsjf: 2, session: "", nodes: [], lane: "engine", effort: "S", proposal: "", summary: "s", insights: [], relevance: "", read: "note-only" });
    assert.match(md, /^read: note-only$/m);
    const without = renderSourceNote({ harborId: "x", title: "T", url: "https://e.com", source: "web", author: "", captured: "2026-11-05", status: "carded", priority: "P1", wsjf: 2, session: "", nodes: [], lane: "engine", effort: "S", proposal: "", summary: "s", insights: [], relevance: "" });
    assert.doesNotMatch(without, /^read:/m);
  });
});
