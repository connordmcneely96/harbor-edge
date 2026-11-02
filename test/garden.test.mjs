import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { noteSlug, renderSourceNote, setProps, renderSpecNote, classify, HARBOR_BASE } from "../src/garden.ts";

const n = { harborId: "url:https://youtu.be/x", title: 'Durable agents: "runs" & leases', url: "https://youtu.be/x", source: "youtube", author: "A", captured: "2026-11-01", status: "carded", priority: "P1", wsjf: 9.5, session: "S6", nodes: ["NP-CORE-ORCH", "NP-FABRIC-MCP-OUT"], lane: "engine", effort: "S", proposal: "**Runs** — p", summary: "Sum", insights: ["one", "two"], relevance: "R" };

describe("research garden notes", () => {
  test("slug is safe for files and wikilinks", () => {
    assert.equal(noteSlug("2026-11-01", "url:x", 'Durable agents: "runs" & leases!'), "2026-11-01-durable-agents-runs-leases");
    assert.match(noteSlug("2026-11-01", "url:https://a.b/c", ""), /^2026-11-01-url-a-b-c$/);
  });
  test("frontmatter carries the memory state and links into the graph", () => {
    const md = renderSourceNote(n);
    assert.match(md, /^---\ntype: source\n/);
    assert.ok(md.includes('title: "Durable agents: \\"runs\\" & leases"'));
    assert.ok(md.includes('session: "[[S6]]"') && md.includes('nodes: ["[[NP-CORE-ORCH]]", "[[NP-FABRIC-MCP-OUT]]"]'));
    assert.ok(md.includes("status: carded") && md.includes("data_class: public-source") && md.includes("access: team"));
    assert.ok(md.includes("- Nodes: [[NP-CORE-ORCH]] · [[NP-FABRIC-MCP-OUT]]"));
  });
  test("a person's note marks the data class team-note and is kept as a quote", () => {
    const md = renderSourceNote({ ...n, note: "build this for S6\nsoon" });
    assert.ok(md.includes("data_class: team-note") && md.includes("> build this for S6\n> soon"));
    assert.equal(classify({ source: "web", note: " " }).data_class, "public-source");
  });
  test("status moves without touching the body (or a person's edits)", () => {
    const md = renderSourceNote(n) + "\nMy own thoughts.\n";
    const next = setProps(md, { status: "built", pr: '"https://gh/p/1"', newprop: "x" });
    assert.ok(next.includes("status: built") && next.includes('pr: "https://gh/p/1"') && next.includes("newprop: x"));
    assert.ok(next.endsWith("My own thoughts.\n") && !next.includes("status: carded"));
  });
  test("spec notes link back to their source", () => {
    const md = renderSpecNote({ title: "T", slug: "spec-a", sourceSlug: "a", repo: "me/harbor-edge", gate: "spec-gate-v1: pass", body: "B", day: "2026-11-01", session: "S6", nodes: ["NP-X"] });
    assert.ok(md.includes('source: "[[sources/a]]"') && md.includes("type: spec") && md.includes('session: "[[S6]]"'));
  });
  test("the Bases file has the triage views", () => {
    for (const v of ["Inbox (waiting for a decision)", "In flight", "Built", "All sources"]) assert.ok(HARBOR_BASE.includes(v));
    assert.ok(HARBOR_BASE.includes('file.inFolder("sources")'));
  });
});
