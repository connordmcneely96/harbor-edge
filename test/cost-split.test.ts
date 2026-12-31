// #420 (runway 158, part 1): what a run cost, split into its parts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitCost, splitText, cleanName, type PriceBook } from "../src/cost-split.ts";

const PRICES: PriceBook = {
  date: "2026-12-30",
  models: {
    "model-a": { freshInputPerMillion: 3, cachedInputPerMillion: 0.3, outputPerMillion: 15 },
    "model-b": { freshInputPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 5 },
  },
};

test("proof: parts add up to the total to the cent", () => {
  const s = splitCost(
    {
      id: "run-1",
      name: "Build 420",
      model: "model-a",
      freshInputTokens: 100_000,
      cachedInputTokens: 500_000,
      outputTokens: 20_000,
      helpers: [{ id: "h-1", model: "model-b", freshInputTokens: 200_000, cachedInputTokens: 0, outputTokens: 10_000 }],
    },
    PRICES,
  );
  assert.equal(s.status, "ok");
  assert.equal(s.incomplete, false);
  const sum = s.parts.reduce((acc, p) => acc + (p.cents ?? 0), 0);
  assert.equal(sum, s.totalCents);
  // fresh: $0.30, cached: $0.15, output: $0.30, helper: $0.20 + $0.05 = $0.25 => $1.00
  assert.equal(s.totalCents, 100);
  assert.equal(s.totalText, "$1.00");
  assert.equal(s.priceDate, "2026-12-30");
});

test("proof: a helper is counted once, never twice in its parent", () => {
  const helper = { id: "h-dup", model: "model-b", freshInputTokens: 100_000, outputTokens: 0 };
  const s = splitCost(
    {
      id: "parent-1",
      model: "model-a",
      freshInputTokens: 100_000,
      outputTokens: 0,
      helpers: [helper, helper, { id: "parent-1", model: "model-a", freshInputTokens: 100_000 }],
    },
    PRICES,
  );
  assert.equal(s.helpersCounted, 1);
  const hPart = s.parts.find((p) => p.part === "helpers")!;
  assert.equal(hPart.cents, 10);
  assert.equal(s.totalCents, 40);
});

test("proof: an unknown model marks the part price not known and total at least", () => {
  const s = splitCost(
    {
      model: "model-a",
      freshInputTokens: 100_000,
      helpers: [{ id: "h-unknown", model: "mystery-model", freshInputTokens: 50_000 }],
    },
    PRICES,
  );
  assert.equal(s.status, "ok");
  assert.equal(s.incomplete, true);
  assert.equal(s.totalText, "at least $0.30");
  assert.deepEqual(s.unknownModels, ["mystery-model"]);
  const hPart = s.parts.find((p) => p.part === "helpers")!;
  assert.equal(hPart.status, "price not known");
  assert.equal(hPart.cents, null);
});

test("proof: a run with no numbers is not on record, distinct from could not read", () => {
  const noNums = splitCost({ name: "Empty run", model: "model-a" }, PRICES);
  assert.equal(noNums.status, "not on record");
  assert.equal(noNums.totalCents, null);
  assert.equal(noNums.totalText, "not on record");
  assert.match(splitText(noNums), /not on record/);
  const bad = splitCost(null, PRICES);
  assert.equal(bad.status, "could not read");
  assert.equal(splitText(bad), "could not read");
});

test("message text fields are dropped and never appear in result or text", () => {
  const secret = "private message text do not keep";
  const s = splitCost(
    { name: "Clean run", model: "model-a", freshInputTokens: 10_000, message: secret, prompt: secret, body: secret },
    PRICES,
  );
  assert.equal(JSON.stringify(s).includes(secret), false);
  assert.equal(splitText(s).includes(secret), false);
});

test("splitText returns at most 5 lines with the biggest part first", () => {
  const s = splitCost(
    {
      name: "Phone view",
      model: "model-a",
      freshInputTokens: 100_000,
      cachedInputTokens: 100_000,
      outputTokens: 100_000,
      helpers: [{ id: "h-1", model: "model-b", freshInputTokens: 50_000 }],
    },
    PRICES,
  );
  const lines = splitText(s).split("\n");
  assert.ok(lines.length <= 5);
  assert.match(lines[1]!, /^Output: \$1\.50/);
  assert.match(lines[2]!, /^Fresh input: \$0\.30/);
});

test("break cases: empty input, two calls at once, restart round-trip, edge limits, odd names", async () => {
  assert.equal(splitCost(undefined, PRICES).status, "could not read");
  assert.equal(splitCost({}, PRICES).status, "not on record");
  assert.equal(splitCost({ model: "model-a", freshInputTokens: -5 }, PRICES).status, "could not read"); // a count that is there but unreadable

  const r1 = { id: "a", model: "model-a", freshInputTokens: 100_000 };
  const r2 = { id: "b", model: "model-b", outputTokens: 200_000 };
  const [s1, s2] = await Promise.all([
    Promise.resolve().then(() => splitCost(r1, PRICES)),
    Promise.resolve().then(() => splitCost(r2, PRICES)),
  ]);
  assert.equal(s1.totalCents, 30);
  assert.equal(s2.totalCents, 100);

  const saved = JSON.parse(JSON.stringify(s1));
  assert.equal(splitText(saved), splitText(s1));

  const edge = splitCost({ model: "model-a", freshInputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, PRICES);
  assert.equal(edge.status, "ok");
  assert.equal(edge.totalCents, 0);

  const odd = cleanName("run\n@everyone‮**bad**");
  assert.doesNotMatch(odd, /[\n@‮*]/);
});

test("review: small helpers add up, a bad count is not left out in silence, and the phone text keeps its dollar sign", () => {
  const P: PriceBook = { date: "2026-12-30", models: { m: { freshInputPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 5 } } };
  const many = splitCost({ model: "m", helpers: Array.from({ length: 100 }, (_, i) => ({ id: "h" + i, model: "m", freshInputTokens: 4000 })) }, P);
  assert.equal(many.totalText, "$0.40"); // each is 0.4 cents: rounded one by one they were $0.00
  const bad = splitCost({ model: "m", freshInputTokens: 1_000_000, outputTokens: "lots" }, P);
  assert.deepEqual([bad.incomplete, bad.totalText], [true, "at least $1.00"]);
  assert.match(splitText(splitCost({ name: "r", model: "m", freshInputTokens: 1_000_000 }, P)), /^r: \$1\.00 /);
  assert.match(splitText(splitCost({ name: "r", model: "m", freshInputTokens: 100 }, P)), /Fresh input: under \$0\.01/);
});
