import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { nemotronCandidate, nemotronRoutingRoute } from "../src/nemo-nemotron-routing.ts";
import { routingNote } from "../src/routing-notes.ts";
import { ROUTER_VERSION } from "../src/models.ts";

describe("Nemotron 3.5 Lightning routing candidate (H-68NQ2B)", () => {
  test("candidate is public-only and not routed", () => {
    const c = nemotronCandidate();
    assert.equal(c.id, "nemotron-3.5-lightning");
    assert.equal(c.allowedData, "public");
    assert.equal(c.routed, false);
    assert.equal(c.keyConfigured, false);
    assert.equal(nemotronCandidate({ NEMOTRON_API_KEY: "x" }).keyConfigured, true);
  });

  test("note compares it with router-v3", () => {
    const n = routingNote("nemotron-3.5-lightning");
    assert.ok(n);
    assert.equal(n.comparedTo, "router-v3");
    assert.equal(n.comparedTo, ROUTER_VERSION);
    assert.ok(n.differences.length >= 1);
  });

  test("route answers 200 to GET and HEAD, 405 otherwise", async () => {
    const url = "https://x/_intake/model-routing/nemotron";
    const get = nemotronRoutingRoute(new Request(url));
    assert.equal(get.status, 200);
    const body = await get.json();
    assert.equal(body.ok, true);
    assert.equal(body.router, ROUTER_VERSION);
    assert.equal(body.note.candidate, "nemotron-3.5-lightning");
    const head = nemotronRoutingRoute(new Request(url, { method: "HEAD" }));
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal(nemotronRoutingRoute(new Request(url, { method: "POST" })).status, 405);
  });
});
