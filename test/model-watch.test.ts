// Runway 196 (part 1): tests for model-watch using made-up prices only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DAY_MS,
  backupChain,
  costOf,
  isFreeNow,
  stale,
  worthATest,
  type ModelWatchRecord,
} from "../src/model-watch.ts";

const NOW = 1_700_000_000_000;

function mk(overrides: Partial<ModelWatchRecord>): ModelWatchRecord {
  return {
    model: "test-free",
    maker: "TestMaker",
    whatFor: "intake",
    priceInPerMillion: 0,
    priceOutPerMillion: 0,
    trainsOnPrompts: false,
    readAt: NOW - DAY_MS,
    source: "https://example.com/pricing",
    whoSaysSo: "our own test",
    ...overrides,
  };
}

test("a 31-day-old price gives 'check again' and no cost", () => {
  const old = mk({ model: "old-model", readAt: NOW - 31 * DAY_MS, priceInPerMillion: 1, priceOutPerMillion: 2 });
  const staleList = stale([old], NOW);
  assert.equal(staleList.length, 1);
  assert.equal(staleList[0].status, "check again");
  assert.equal(staleList[0].model, "old-model");

  const cost = costOf({ inputTokens: 1000, outputTokens: 500 }, old, NOW);
  assert.equal(cost.status, "check again");
  assert.equal("totalCost" in cost, false);
});

test("a chain with a paid model names it and changes nothing", () => {
  const models = [
    mk({ model: "free-ok" }),
    mk({ model: "paid-one", priceInPerMillion: 5, priceOutPerMillion: 10 }),
    mk({ model: "trains-one", trainsOnPrompts: true }),
  ];
  const chain = ["paid-one", "free-ok", "trains-one", "missing-one"];
  const report = backupChain(chain, models);
  assert.equal(report.status, "issues");
  assert.deepEqual(report.chain, chain); // never added, swapped, or reordered
  assert.ok(report.issues.some((i) => i.model === "paid-one" && /paid/i.test(i.reason)));
  assert.ok(report.issues.some((i) => i.model === "trains-one" && /train/i.test(i.reason)));
  assert.ok(report.issues.some((i) => i.model === "missing-one" && /missing/i.test(i.reason)));
});

test("free with a limit reached is not free", () => {
  const capped = mk({
    model: "capped-free",
    freeLimits: { requestsPerDay: 10, requestsUsedToday: 10 },
  });
  assert.equal(isFreeNow(capped), false);
});

test("no models gives 'none on record', missing token counts give 'not logged'", () => {
  assert.deepEqual(worthATest([], [], NOW), { status: "none on record", picks: [] });
  assert.equal(costOf({}, mk({}), NOW).status, "not logged");

  const picks = worthATest([mk({ model: "m1", whoSaysSo: "maker" })], [], NOW);
  assert.equal(picks.status, "ok");
  assert.equal(picks.picks[0].switchAllowed, false);
  assert.match(picks.picks[0].reason, /never to switch/i);
});

test("review: old prices, nothing new and could not read are three answers, and training is named", () => {
  const now = Date.UTC(2026, 11, 31), m = (over: Record<string, unknown> = {}) => ({ model: "m1", maker: "x", whatFor: "y", priceInPerMillion: 0, priceOutPerMillion: 0, trainsOnPrompts: false as const, readAt: now, source: "https://e.test", whoSaysSo: "maker" as const, ...over }) as never;
  assert.equal(worthATest([m({ readAt: now - 31 * 86_400_000 })], [], now).status, "all need checking again"); assert.equal(worthATest([m()], ["M1"], now).status, "nothing new"); assert.equal(worthATest([null as never], [], now).status, "could not read");
  const r = worthATest([m({ trainsOnPrompts: true })], [], now); assert.match(r.picks[0]!.reason, /may train on our text/);
  assert.equal(stale(null, now), null); assert.equal(stale([m({ readAt: now + 9 * 86_400_000 })], now)![0]!.status, "check again");
});
