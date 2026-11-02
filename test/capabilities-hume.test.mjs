import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { humeDecisionModel, humeHealthCheck } from "../src/capabilities/hume.ts";

const fakeFetch = (status) => async () => new Response(null, { status });

describe("Hume Decision Model registry entry", () => {
  test("has the contract fields", () => {
    for (const k of ["name", "description", "provider", "type", "cost", "risk", "healthCheck"]) {
      assert.ok(k in humeDecisionModel, k);
    }
    assert.equal(humeDecisionModel.type, "api");
    assert.equal(typeof humeDecisionModel.cost, "number");
    assert.ok(["low", "medium", "high"].includes(humeDecisionModel.risk));
    assert.equal(typeof humeDecisionModel.healthCheck, "function");
    assert.deepEqual(humeDecisionModel.perms.secrets, ["HUME_API_KEY"]);
  });

  test("healthCheck returns a boolean: up below 500, down on 5xx or network error", async () => {
    assert.equal(await humeHealthCheck({ fetch: fakeFetch(200) }), true);
    assert.equal(await humeHealthCheck({ fetch: fakeFetch(401) }), true);
    assert.equal(await humeHealthCheck({ fetch: fakeFetch(503) }), false);
    assert.equal(await humeHealthCheck({ fetch: async () => { throw new Error("offline"); } }), false);
  });

  test("healthCheck sends the key header only when given", async () => {
    let seen;
    const spy = async (_url, init) => { seen = init.headers; return new Response(null, { status: 200 }); };
    await humeHealthCheck({ fetch: spy });
    assert.equal(seen["X-Hume-Api-Key"], undefined);
    await humeHealthCheck({ fetch: spy, apiKey: "k" });
    assert.equal(seen["X-Hume-Api-Key"], "k");
  });
});
