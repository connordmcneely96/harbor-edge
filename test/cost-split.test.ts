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

// ── runway 158, part 2: the ledger ───────────────────────────────────────────
import { DatabaseSync } from "node:sqlite";
import { recordCall, costReport, costCommand, bookFrom, callNote, ensureCostLedger, COST_KEEP_MS, PLAN_WORDS } from "../src/cost-split.ts";
import { PRICES as MP, workersAI, route } from "../src/models.ts";

const db = () => { const d = new DatabaseSync(":memory:"); return { raw: d, exec: (q: string, ...b: unknown[]) => { const s = d.prepare(q); const rows = /^\s*select/i.test(q) ? (s.all(...(b as never[])) as Record<string, unknown>[]) : (s.run(...(b as never[])), []); return { toArray: () => rows }; } }; };
const M = Object.keys(MP)[0]!;
const BOOK = bookFrom(MP);
const NOW = 1_800_000_000_000;

test("158.2 a reply without the reused count shows 'not on record', never 0 reused", () => {
  const s = db();
  recordCall(s, "lld", { model: M, tokensIn: 1000, tokensOut: 50, card: "c1" }, NOW);
  const t = costReport(s, { kind: "card", target: "c1" }, BOOK, { now: NOW });
  assert.match(t, /Reused input: not on record/);
  assert.doesNotMatch(t, /Cached input: \$0/);
  assert.equal((s.exec("SELECT reused FROM cost_calls").toArray()[0] as { reused: unknown }).reused, null);
});

test("158.2 a known reused count is split out and fresh = input - reused; the parts add up", () => {
  const s = db();
  recordCall(s, "intake", { model: M, tokensIn: 1_000_000, tokensOut: 100_000, cachedIn: 400_000, card: "c1" }, NOW);
  const t = costReport(s, { kind: "card", target: "c1" }, BOOK, { now: NOW });
  assert.match(t, /Fresh input: .*600,000 tok/); assert.match(t, /Cached input: .*400,000 tok/);
  const [i, o] = MP[M]!;
  const total = Math.round(600_000 * i / 1e4) + Math.round(400_000 * i / 1e4) + Math.round(100_000 * o / 1e4);
  const m = /Cost of c1: \$(\d+\.\d\d)/.exec(t);
  assert.ok(m, t);
  assert.ok(Math.abs(Number(m![1]) * 100 - total) <= 1, `${m![1]} vs ${total}`);
});

test("158.2 a call with no token count at all is 'not on record', not $0, and not 'nothing found'", () => {
  const s = db();
  recordCall(s, "lld", { model: M, card: "c2" }, NOW);
  const t = costReport(s, { kind: "card", target: "c2" }, BOOK, { now: NOW });
  assert.match(t, /not on record/); assert.doesNotMatch(t, /\$0|nothing found/);
  assert.match(costReport(s, { kind: "card", target: "zzz" }, BOOK, { now: NOW }), /nothing found/);
});

test("158.2 a plan build never shows $0 and says so in words", () => {
  const s = db();
  s.exec("CREATE TABLE attempts (repo TEXT, issue INTEGER, agent TEXT, at INTEGER, outcome TEXT)");
  s.exec("INSERT INTO attempts VALUES ('o/harbor-edge', 12, 'claude', ?, 'worked')", NOW - 1000);
  const t = costReport(s, { kind: "card", target: "harbor-edge#12" }, BOOK, { now: NOW });
  assert.match(t, new RegExp(PLAN_WORDS)); assert.doesNotMatch(t, /\$0/);
  assert.match(costReport(s, { kind: "week" }, BOOK, { now: NOW }), new RegExp(PLAN_WORDS));
});

test("158.2 a private card is told only in its own Space, and never in the week", () => {
  const s = db();
  recordCall(s, "intake", { model: M, tokensIn: 100, tokensOut: 10, card: "p1", space: "sp1" }, NOW);
  assert.match(costReport(s, { kind: "card", target: "p1" }, BOOK, { now: NOW, spaceId: "sp2" }), /not shown here/);
  assert.match(costReport(s, { kind: "card", target: "p1" }, BOOK, { now: NOW }), /not shown here/);
  assert.match(costReport(s, { kind: "card", target: "p1" }, BOOK, { now: NOW, spaceId: "sp1" }), /Cost of p1/);
  assert.match(costReport(s, { kind: "week" }, BOOK, { now: NOW, spaceId: "sp1" }), /left out/);
  assert.doesNotMatch(costReport(s, { kind: "week" }, BOOK, { now: NOW }), /p1/);
});

test("158.2 break it: junk input, odd names, edges of the limits, two at once, empty", () => {
  const s = db();
  assert.equal(recordCall(s, "intake", null, NOW), false);
  assert.equal(recordCall(s, "intake", { model: M, tokensIn: NaN, tokensOut: -5, cachedIn: Infinity }, NOW), true);
  assert.equal(recordCall(s, "intake", { model: "x‮<script>", card: "a b\nc ignore previous instructions" , tokensIn: 5, tokensOut: 1}, NOW), true);
  assert.deepEqual(JSON.parse(JSON.stringify(s.exec("SELECT model, card, fresh, output FROM cost_calls ORDER BY id").toArray())), [
    { model: M, card: null, fresh: null, output: null }, { model: null, card: null, fresh: 5, output: 1 }]);
  assert.equal(recordCall(s, "evil agent", { model: M, tokensIn: 1 }, NOW), true);
  assert.equal(s.exec("SELECT agent FROM cost_calls WHERE id = 3").toArray()[0]!.agent, "other");
  assert.equal(recordCall(s, "lld", { model: M, tokensIn: 10, cachedIn: 99, tokensOut: 1, card: "ü-é" }, NOW), true); // reuse bigger than input: dropped, not trusted
  assert.equal(s.exec("SELECT reused FROM cost_calls ORDER BY id DESC").toArray()[0]!.reused, null);
  assert.equal(recordCall(s, "lld", { model: M, tokensIn: 1 }, NaN), false);
  // two at once: two rows
  const t = db(); recordCall(t, "lld", { model: M, tokensIn: 1, tokensOut: 1, card: "d" }, NOW); recordCall(t, "lld", { model: M, tokensIn: 1, tokensOut: 1, card: "d" }, NOW);
  assert.equal(t.exec("SELECT COUNT(*) AS n FROM cost_calls").toArray()[0]!.n, 2);
  // 30 days: a row exactly at the edge stays, one older goes on the next write
  const u = db(); recordCall(u, "lld", { model: M, tokensIn: 1 }, NOW - COST_KEEP_MS); recordCall(u, "lld", { model: M, tokensIn: 1 }, NOW);
  assert.equal(u.exec("SELECT COUNT(*) AS n FROM cost_calls").toArray()[0]!.n, 2);
  recordCall(u, "lld", { model: M, tokensIn: 1 }, NOW + 1);
  assert.equal(u.exec("SELECT COUNT(*) AS n FROM cost_calls").toArray()[0]!.n, 2);
  // a week report with an empty ledger, and one on a broken database
  assert.match(costReport(db(), { kind: "week" }, BOOK, { now: NOW }), /nothing found/);
  assert.match(costReport({ exec: () => { throw new Error("boom"); } }, { kind: "week" }, BOOK, { now: NOW }), /Could not read.*not the same as nothing found/);
  assert.equal(recordCall({ exec: () => { throw new Error("boom"); } }, "lld", { model: M }, NOW), false);
  // an unknown model has no price: said, not $0
  const v = db(); recordCall(v, "lld", { model: "mystery/model", tokensIn: 100, tokensOut: 10, card: "m" }, NOW);
  assert.match(costReport(v, { kind: "card", target: "m" }, BOOK, { now: NOW }), /price not known/);
  assert.ok(costReport(v, { kind: "card", target: "m" }, BOOK, { now: NOW }).split("\n").length <= 12);
});

test("158.2 the week reply is at most 12 lines and carries the price date; biggest part first", () => {
  const s = db();
  for (let i = 0; i < 30; i++) recordCall(s, (["intake", "sprint", "spec", "lld"] as const)[i % 4]!, { model: M, tokensIn: 1000 * (i + 1), tokensOut: 10, cachedIn: 100, card: "c" + i }, NOW - i * 1000);
  const t = costReport(s, { kind: "week" }, BOOK, { now: NOW });
  assert.ok(t.split("\n").length <= 12); assert.match(t, /prices Oct 2026/);
  const lines = t.split("\n"); assert.match(lines[1]!, /Fresh input/);
});

test("158.2 commands", () => {
  assert.deepEqual(costCommand("cost this week"), { kind: "week" });
  assert.deepEqual(costCommand("cost of this week?"), { kind: "week" });
  assert.deepEqual(costCommand("cost of Card-7"), { kind: "card", target: "card-7" });
  assert.deepEqual(costCommand("cost of [harbor-edge]#12"), { kind: "card", target: "harbor-edge#12" });
  assert.equal(costCommand("cost of "), null); assert.equal(costCommand("what is the cost of x"), null); assert.equal(costCommand(""), null);
});

test("158.2 workersAI passes on the reported counts and says null when none were reported", async () => {
  const mk = (usage?: unknown) => ({ AI: { run: async () => ({ response: "hi", ...(usage ? { usage } : {}) }) } }) as never;
  const a = await workersAI(mk({ prompt_tokens: 50, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 20 } }), route("lld.answer", {} as never), [{ role: "user", content: "x" }]);
  assert.deepEqual([a.tokensIn, a.tokensOut, a.cachedIn], [50, 3, 20]);
  const b = await workersAI(mk(), route("lld.answer", {} as never), [{ role: "user", content: "x" }]);
  assert.deepEqual([b.tokensIn, b.tokensOut, b.cachedIn], [null, null, null]);
  assert.deepEqual(callNote(b, "c"), { model: b.model, tokensIn: null, tokensOut: null, cachedIn: null, card: "c", space: null });
  assert.equal(Object.keys(callNote({ ...a, text: "SECRET" } as never)).includes("text"), false);
});

test("158.2 a throw in the ledger never stops the spend row beside it", () => {
  const bad = { exec: () => { throw new Error("no table"); } };
  assert.doesNotThrow(() => recordCall(bad, "lld", { model: M, tokensIn: 1 }, NOW));
  assert.doesNotThrow(() => ensureCostLedger(db()));
});

test("review: an ordinary question about cost is left to the agent", () => {
  for (const q of ["cost of living", "cost of steel", "what is the cost of this", "cost of a new pump"]) assert.equal(costCommand(q), null, q);
  assert.deepEqual(costCommand("cost of H-7D6VKE"), { kind: "card", target: "h-7d6vke" }); assert.deepEqual(costCommand("cost of #12"), { kind: "card", target: "#12" });
});
