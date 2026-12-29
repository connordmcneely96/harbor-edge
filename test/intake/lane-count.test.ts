// 638K: the lane limit counts issues Harbor just filed, even before GitHub's issue list shows them.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { IntakeBrain } from "../../src/intake.ts";

function brain() {
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: () => ({ toArray: () => [] }) }, list: async () => new Map(), get: async () => undefined, put: async () => {}, delete: async () => {}, setAlarm: async () => {} } };
  return new IntakeBrain(ctx as never, { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge" } as never) as unknown as {
    openInLane(l: string): Promise<number>; justFiled: Map<string, { lane: string; at: number }>;
  };
}

describe("lane count (638K)", () => {
  test("issues filed a moment ago count while GitHub's list lags", async () => {
    const b = brain();
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;
    b.justFiled.set("o/harbor-edge#80", { lane: "engine", at: Date.now() });
    b.justFiled.set("o/harbor-edge#81", { lane: "engine", at: Date.now() });
    b.justFiled.set("o/harbor-edge#82", { lane: "ui", at: Date.now() });
    assert.equal(await b.openInLane("engine"), 2);
    assert.equal(await b.openInLane("ui"), 1);
  });
  test("an issue in both GitHub's list and the recent list counts once; old entries expire", async () => {
    const b = brain();
    globalThis.fetch = (async () => Response.json([{ number: 80 }, { number: 70, pull_request: {} }])) as typeof fetch;
    b.justFiled.set("o/harbor-edge#80", { lane: "engine", at: Date.now() });
    b.justFiled.set("o/harbor-edge#60", { lane: "engine", at: Date.now() - 11 * 60_000 });
    assert.equal(await b.openInLane("engine"), 1);
    assert.equal(b.justFiled.has("o/harbor-edge#60"), false);
  });
});
