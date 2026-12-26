import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { toolErrorWords } from "../src/mcp.ts";
import { ownAppNotSetUp } from "../src/agent.ts";
import { buildCatalog } from "../src/catalog.ts";

describe("tool server errors in plain words", () => {
  test("530 says nothing answers there; other codes say what they mean", () => {
    assert.match(toolErrorWords(new Error("everyapp initialize 530")), /Nothing answers at \*\*everyapp\*\*'s address.*stays off/);
    assert.match(toolErrorWords(new Error("everyapp tools/list 503")), /isn't working right now/);
    assert.match(toolErrorWords(new Error("everyapp initialize 404")), /no tool server/);
  });
  test("a message that is already words is left alone", () => {
    const m = "everyapp needs sign-in (401): set the Worker secret MCP_TOKEN_EVERYAPP";
    assert.equal(toolErrorWords(new Error(m)), m);
  });
  test("Orbit without its secrets is not set up; with them it is; another server never is", async () => {
    const env = { APEX_DOMAIN: "spaces.example.com", ORBIT_HOST: "orbit" } as never;
    const orbit = { name: "orbit", url: "https://orbit.spaces.example.com/mcp" };
    assert.equal(ownAppNotSetUp(orbit, env), true);
    assert.equal(ownAppNotSetUp(orbit, { ...(env as object), ORBIT_APP_KEY: "k", ORBIT_DATABASE_URL: "d", ORBIT: {} } as never), false);
    assert.equal(ownAppNotSetUp({ name: "grokbot", url: "https://mcp.example.com/mcp" }, env), false);
    const c = await buildCatalog({ own: [orbit], notSetUp: ["orbit"], skills: [], agents: [] });
    assert.equal(c.entries[0]!.state.label, "Not set up yet");
  });
});
