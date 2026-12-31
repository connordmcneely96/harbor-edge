// Runway 182, part 1: sort the request, pick the cheapest allowed model, keep each agent in its budget.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntakeBrain } from "../src/intake.ts";
import { MIN_JOBS, cheaperWatchLine, judge, noteWatch, type WatchInput } from "../src/budget-watch.ts";
import { applyDecision, classify, explain, refuse, route, type Budget, type ClassifyRules, type ModelEntry, type RouteOptions } from "../src/budget-route.ts";

const WEEK = Date.parse("2026-12-28T00:00:00Z");
const NOW = WEEK + 3600_000;
const rules: ClassifyRules = { easyMaxChars: 100, easyMaxSteps: 1, hardMinChars: 2000, hardMinSteps: 5 };
const P = (perMillion: number, date = "2026-12-27") => ({ perMillion, date });
const models: ModelEntry[] = [
  { id: "small", kinds: ["easy", "normal"], mayTrain: false, price: P(1) },
  { id: "mid", kinds: ["normal", "hard"], mayTrain: false, price: P(5) },
  { id: "big", kinds: ["hard"], mayTrain: false, price: P(20) },
  { id: "free-train", kinds: ["easy", "normal", "hard"], mayTrain: true, price: P(0) },
];
const budget = (spent: number | undefined, over: Partial<Budget> = {}): Budget =>
  ({ agent: "a1", weekStart: WEEK, limitCents: 1000, spentCents: spent, version: 0, granted: [], raisers: ["Connor"], ...over });
const opts = (o: Partial<RouteOptions> = {}): RouteOptions => ({ data: "private", estimateCents: 10, requestId: "r1", now: NOW, ...o });

describe("classify", () => {
  test("easy, normal, hard with the rule that decided", () => {
    assert.deepEqual([classify({ text: "hi", steps: 1 }, rules).kind, classify({ text: "hi", steps: 3 }, rules).kind, classify({ text: "hi", steps: 5 }, rules).kind], ["easy", "normal", "hard"]);
    assert.match(classify({ text: "x".repeat(2000), steps: 1 }, rules).rule, /length 2000/);
  });
  test("high risk is hard whatever the size; code is not easy", () => {
    assert.equal(classify({ text: "hi", steps: 1, risk: "high" }, rules).kind, "hard");
    assert.equal(classify({ text: "hi", steps: 1, code: true }, rules).kind, "normal");
  });
  test("empty, unreadable and unknown are three different answers", () => {
    assert.equal(classify({ text: "  \n" }, rules).status, "nothing found");
    assert.equal(classify({ text: 42 }, rules).status, "could not read");
    assert.equal(classify({ text: "hi", steps: 1, risk: "weird" as never }, rules).status, "could not read");
    assert.equal(classify({ text: "hi" }, rules).kind, "normal"); // steps not on record: not easy
    assert.equal(classify({ text: "hi", steps: 1 }, { ...rules, easyMaxChars: NaN }).status, "could not read");
  });
  test("edges of a rule: exactly the limit is easy, one more is not; emoji count once", () => {
    assert.equal(classify({ text: "x".repeat(100), steps: 1 }, rules).kind, "easy");
    assert.equal(classify({ text: "x".repeat(101), steps: 1 }, rules).kind, "normal");
    assert.equal(classify({ text: "😀".repeat(100), steps: 1 }, rules).kind, "easy");
  });
});

describe("route: cheapest allowed", () => {
  test("picks the cheapest model allowed for the kind", () => {
    assert.equal(route("hard", "a1", budget(0), models, opts()).model, "mid");
    assert.equal(route("easy", "a1", budget(0), models, opts()).model, "small");
  });
  test("an unknown price is never cheapest, even if it would win", () => {
    const m: ModelEntry[] = [{ id: "nop", kinds: ["easy"], mayTrain: false }, { id: "bad", kinds: ["easy"], mayTrain: false, price: P(NaN) }, { id: "neg", kinds: ["easy"], mayTrain: false, price: P(-1) }, { id: "nodate", kinds: ["easy"], mayTrain: false, price: { perMillion: 0, date: "soon" } }, { id: "real", kinds: ["easy"], mayTrain: false, price: P(9) }];
    assert.equal(route("easy", "a1", budget(0), m, opts()).model, "real");
    const none = route("easy", "a1", budget(0), m.slice(0, 4), opts());
    assert.equal(none.model, null);
    assert.equal(none.status, "stop");
    assert.equal(none.answer, "not on record");
  });
  test("a price of 0 is a price; a stale price is not, but exactly at the age limit is", () => {
    const free: ModelEntry[] = [{ id: "z", kinds: ["easy"], price: P(0) }];
    assert.equal(route("easy", "a1", budget(0), free, opts({ data: "public" })).model, "z");
    const at = Date.parse("2026-12-27T01:00:00Z");
    const aged: ModelEntry[] = [{ id: "z", kinds: ["easy"], price: { perMillion: 1, date: new Date(at).toISOString() } }];
    const edge = (days: number) => route("easy", "a1", budget(0), aged, opts({ data: "public", maxPriceAgeDays: days }));
    assert.equal(edge(1).model, "z"); // exactly 1 day old
    assert.equal(edge(0.99).model, null);
    assert.equal(route("easy", "a1", budget(0), [{ id: "f", kinds: ["easy"], price: P(1, "2027-01-05") }], opts({ data: "public" })).model, null); // dated in the future
  });
  test("only models allowed for that agent", () => {
    const m: ModelEntry[] = [{ id: "only-b", kinds: ["easy"], agents: ["b"], price: P(1) }, { id: "none", kinds: ["easy"], agents: [], price: P(1) }, { id: "any", kinds: ["easy"], price: P(7) }];
    assert.equal(route("easy", "a1", budget(0), m, opts({ data: "public" })).model, "any");
    assert.equal(route("easy", "b", budget(0, { agent: "b" }), m, opts({ data: "public" })).model, "only-b");
  });
  test("ties break by id; odd names stay on one line", () => {
    const m: ModelEntry[] = [{ id: "b", kinds: ["easy"], price: P(1) }, { id: "a", kinds: ["easy"], price: P(1) }];
    assert.equal(route("easy", "a1", budget(0), m, opts({ data: "public" })).model, "a");
    const odd: ModelEntry[] = [{ id: "evil\nmodel\u2028__proto__\u001b[31m", kinds: ["easy"], price: P(1) }];
    const line = explain(route("easy", "a1", budget(0), odd, opts({ data: "public" })));
    assert.doesNotMatch(line, /[\n\r\u2028\u001b]/);
    const weird = "__proto__ \u0000 ñ";
    assert.equal(route("easy", weird, budget(0, { agent: weird }), models, opts()).model, "small");
  });
});

describe("route: private data", () => {
  test("never goes to a model that may train or whose training is not known, whatever the price", () => {
    const m: ModelEntry[] = [{ id: "cheap-train", kinds: ["easy"], mayTrain: true, price: P(0) }, { id: "cheap-unknown", kinds: ["easy"], price: P(0) }, { id: "safe", kinds: ["easy"], mayTrain: false, price: P(50) }];
    assert.equal(route("easy", "a1", budget(0), m, opts({ data: "private" })).model, "safe");
    assert.equal(route("easy", "a1", budget(0), m, opts({ data: "public" })).model, "cheap-train");
    const only = route("easy", "a1", budget(0), m.slice(0, 2), opts({ data: "private" }));
    assert.equal(only.model, null);
    assert.match(only.why, /private data/);
  });
  test("a step down never lands on a training model for private data", () => {
    const m: ModelEntry[] = [{ id: "big", kinds: ["hard"], mayTrain: false, price: P(9) }, { id: "tiny-train", kinds: ["normal"], mayTrain: true, price: P(0) }];
    const d = route("hard", "a1", budget(800), m, opts({ data: "private" }));
    assert.equal(d.model, "big");
    assert.equal(d.steppedDown, false);
  });
});

describe("route: budget", () => {
  test("under 80% as usual; from 80% one step down; exactly 80% counts", () => {
    assert.equal(route("hard", "a1", budget(799), models, opts()).model, "mid");
    const at = route("hard", "a1", budget(800), models, opts());
    assert.equal(at.steppedDown, true);
    assert.equal(at.model, "small");
    assert.match(explain(at), /one step down to normal/);
  });
  test("easy has no step down and says so", () => {
    const d = route("easy", "a1", budget(900), models, opts());
    assert.equal(d.model, "small");
    assert.equal(d.steppedDown, false);
    assert.match(d.why, /no allowed step down/);
  });
  test("high risk is never moved down", () => {
    const d = route("hard", "a1", budget(900), models, opts({ risk: "high" }));
    assert.equal(d.model, "mid");
    assert.equal(d.steppedDown, false);
    assert.match(d.why, /never moved down/);
  });
  test("a step down needs an allowed model; otherwise it stays", () => {
    const m: ModelEntry[] = [{ id: "big", kinds: ["hard"], price: P(9) }];
    assert.equal(route("hard", "a1", budget(900), m, opts({ data: "public" })).model, "big");
  });
  test("exactly 100% stops and says who can raise it; 99.9% does not", () => {
    const d = route("easy", "a1", budget(1000), models, opts({ estimateCents: 0 }));
    assert.equal(d.status, "stop");
    assert.equal(d.model, null);
    assert.match(explain(d), /Connor/);
    assert.equal(route("easy", "a1", budget(990), models, opts()).status, "ok"); // 990 + 10 = exactly the limit
    assert.equal(route("easy", "a1", budget(991), models, opts()).status, "stop"); // would pass it
  });
  test("a limit of 0 stops, it does not divide by zero or mean unlimited", () => {
    const d = route("easy", "a1", budget(0, { limitCents: 0 }), models, opts({ estimateCents: 0 }));
    assert.equal(d.status, "stop");
    assert.equal(d.percentUsed, null);
  });
  test("nobody named to raise it is said, not hidden", () => {
    assert.match(route("easy", "a1", budget(1000, { raisers: [] }), models, opts()).why, /nobody is named/);
  });
  test("not on record, could not read and used up are different answers, never 0", () => {
    assert.equal(route("easy", "a1", budget(undefined), models, opts()).answer, "not on record");
    assert.equal(route("easy", "a1", budget(NaN), models, opts()).answer, "could not read");
    assert.equal(route("easy", "a1", budget(0, { limitCents: NaN }), models, opts()).answer, "could not read");
    assert.equal(route("easy", "a1", budget(0), models, opts({ estimateCents: undefined })).answer, "not on record");
    assert.equal(route("easy", "other", budget(0), models, opts()).answer, "not on record"); // another agent's budget
    assert.equal(route("big" as never, "a1", budget(0), models, opts()).answer, "could not read");
    assert.equal(route("easy", "a1", budget(0), models, opts({ requestId: "" })).answer, "could not read");
  });
  test("the clock at the edge of the week: first ms is in, the next week's first ms is not", () => {
    assert.equal(route("easy", "a1", budget(0), models, opts({ now: WEEK })).status, "ok");
    assert.equal(route("easy", "a1", budget(0), models, opts({ now: WEEK + 7 * 86_400_000 - 1 })).status, "ok");
    const next = route("easy", "a1", budget(0), models, opts({ now: WEEK + 7 * 86_400_000 }));
    assert.equal(next.status, "stop");
    assert.equal(next.answer, "not on record");
    assert.equal(route("easy", "a1", budget(0), models, opts({ now: WEEK - 1 })).answer, "not on record");
  });
  test("empty model list is a stop, not a crash", () => {
    assert.equal(route("easy", "a1", budget(0), [], opts()).status, "stop");
    assert.equal(route("easy", "a1", budget(0), null as never, opts()).answer, "could not read");
  });
});

describe("the last of the budget is given once", () => {
  test("two ask together on the same snapshot: one is charged, the other is told to ask again and then stops", () => {
    const b = budget(990);
    const first = route("easy", "a1", b, models, opts({ requestId: "r1" }));
    const second = route("easy", "a1", b, models, opts({ requestId: "r2" }));
    assert.equal(first.status, "ok");
    assert.equal(second.status, "ok"); // both saw the same snapshot
    const a = applyDecision(b, first);
    assert.equal(a.ok, true);
    const c = applyDecision(a.budget, second);
    assert.equal(c.ok, false); // stale: the last of the budget went once
    assert.equal(c.budget.spentCents, 1000);
    assert.equal(route("easy", "a1", a.budget, models, opts({ requestId: "r2" })).status, "stop");
  });
  test("a restart that repeats a request does not charge it twice or lose its model", () => {
    const b = budget(500);
    const d = route("easy", "a1", b, models, opts());
    const once = applyDecision(b, d);
    const twice = applyDecision(once.budget, d);
    assert.equal(twice.ok, true);
    assert.equal(twice.budget.spentCents, 510);
    const replay = route("easy", "a1", once.budget, models, opts());
    assert.equal(replay.model, d.model);
    assert.match(replay.why, /already granted/);
    assert.equal(b.spentCents, 500); // the caller's budget is not changed in place
  });
  test("a stop is never charged", () => {
    const stopped = route("easy", "a1", budget(1000), models, opts());
    assert.equal(applyDecision(budget(1000), stopped).ok, false);
  });
});

describe("a refusal is not a silent move", () => {
  test("refuse keeps the same model, says so, and leaves the decision to a person", () => {
    const d = refuse(route("hard", "a1", budget(0), models, opts()), "policy");
    assert.equal(d.status, "refused");
    assert.equal(d.model, "mid");
    assert.match(explain(d), /REFUSED .*not moved to another model/);
    assert.equal(applyDecision(budget(0), d).ok, false);
  });
});

describe("explain", () => {
  test("one line: kind, model, why, what is left", () => {
    const line = explain(route("hard", "a1", budget(250), models, opts()));
    assert.equal(line, "hard → mid: cheapest allowed for hard; left: 750c (25% used)");
  });
});

test("review: past 80 percent a step down that costs more is not taken", () => {
  const dear: ModelEntry[] = [{ id: "easy-dear", kinds: ["easy"], mayTrain: false, price: P(9) }, { id: "normal-cheap", kinds: ["normal"], mayTrain: false, price: P(2) }];
  const d = route("normal", "a1", budget(900), dear, opts());
  assert.deepEqual([d.model, d.steppedDown], ["normal-cheap", false]); assert.match(d.why, /would not be cheaper/);
  const only = route("normal", "a1", budget(900), [dear[0]!], opts());
  assert.deepEqual([only.model, only.steppedDown], ["easy-dear", true]); // nothing for normal: down is the only way
});

// ---------- runway 182, part 2: watching only ----------
const QWEN = "@cf/qwen/qwen3-30b-a3b-fp8";
const sqlOf = (db: DatabaseSync) => ({ exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*(SELECT|PRAGMA)/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } });
const wnow = Date.parse("2026-12-30T12:00:00Z");
const job = (o: Partial<WatchInput> = {}): WatchInput => ({ now: wnow, week: "2026-W53", task: "intake.read", agent: "intake", text: "a short public request", used: QWEN, data: "public", priv: false, usd: 0.01, spentUsd: 0.1, capUsd: 3, ...o });
const dump = (db: DatabaseSync) => JSON.stringify(db.prepare("SELECT * FROM model_watch").all());

describe("watch: what a cheaper model would have cost (runway 182, part 2)", () => {
  test("the request text is in no saved row", () => {
    const db = new DatabaseSync(":memory:");
    assert.equal(noteWatch(sqlOf(db), job({ text: "SECRET-PLAN-TEXT launch codes" })), true);
    assert.doesNotMatch(dump(db), /SECRET|launch/);
    assert.match(dump(db), /intake\.read/);
  });
  test("an unknown price is not 0 and not free", () => {
    const r = judge(job({ used: "custom/model-x", text: "x".repeat(30_000) }));
    assert.equal(r.savedUsd, null); assert.equal(r.priceKnown, false);
    const db = new DatabaseSync(":memory:");
    for (let i = 0; i < MIN_JOBS; i++) noteWatch(sqlOf(db), job({ used: "custom/model-x", now: wnow + i }));
    const line = cheaperWatchLine(sqlOf(db), wnow + 100);
    assert.match(line, /difference not on record|no price on record/); assert.doesNotMatch(line, /\$0\b|\$0\.0000/);
  });
  test("a stop (budget used up, spend or cap not on record) is not 'too expensive' and not a move", () => {
    for (const o of [{ spentUsd: 3 }, { spentUsd: undefined }, { capUsd: undefined }, { spentUsd: NaN }]) {
      const r = judge(job(o));
      assert.equal(r.would, null); assert.equal(r.moved, false); assert.equal(r.savedUsd, null); assert.match(r.why, /^no pick/);
    }
    assert.equal(judge(job({ spentUsd: undefined })).answer, "not on record");
  });
  test("high risk and checks keep the model they have, even on paper", () => {
    const dear = "@cf/openai/gpt-oss-120b";
    for (const o of [{ highRisk: true, task: "spec.write" }, { task: "spec.review" }, { task: "intake.gate" }, { task: "build.check" }]) {
      const r = judge(job({ used: dear, ...o }));
      assert.equal(r.would, dear); assert.equal(r.moved, false); assert.equal(r.savedUsd, null);
    }
    assert.equal(judge(job({ used: dear, text: "tiny" })).moved, true); // an ordinary small job on the dear model would move
  });
  test("a known move has a known difference; same model is not a move", () => {
    const r = judge(job({ used: "@cf/openai/gpt-oss-120b", usd: 0.1 }));
    assert.equal(r.moved, true); assert.ok(r.savedUsd !== null && r.savedUsd > 0);
    assert.equal(judge(job({ used: QWEN })).moved, false);
  });
  test("empty, odd and two-at-once input", () => {
    const db = new DatabaseSync(":memory:"), s = sqlOf(db);
    assert.equal(judge(job({ text: "   " })).answer, "nothing found");
    assert.equal(judge(job({ text: undefined as never })).answer, "could not read");
    assert.equal(noteWatch(s, job({ used: "na\u0000me\n\u2028😀".repeat(40) })), true);
    assert.equal(noteWatch(s, job({ task: "x'; DROP TABLE model_watch;--" })), true);
    assert.equal(noteWatch(s, job()) && noteWatch(s, job()), true); // same instant, same job: two rows, no clash
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM model_watch").get()!.n, 4);
    assert.doesNotMatch(dump(db), /[\u0000\u2028]/);
  });
  test("19 jobs say too early; 20 give the numbers; the edges of the window; private jobs are left out", () => {
    const db = new DatabaseSync(":memory:"), s = sqlOf(db);
    for (let i = 0; i < 19; i++) noteWatch(s, job({ used: "@cf/openai/gpt-oss-120b", now: wnow - i }));
    noteWatch(s, job({ priv: true }));
    assert.equal(cheaperWatchLine(s, wnow), "Cheaper-model watch (watching only, nothing changed): 19 jobs so far, too early to say.");
    noteWatch(s, job({ used: "@cf/openai/gpt-oss-120b", now: wnow - 14 * 86_400_000 })); // exactly 14 days: in
    assert.match(cheaperWatchLine(s, wnow), /: 20 jobs, 20 would have moved, known difference \$/);
    assert.match(cheaperWatchLine(s, wnow + 1), /: 19 jobs so far, too early/); // a millisecond later the oldest has left
  });
  test("a restart keeps the counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "watch-")), f = join(dir, "d.sqlite");
    try {
      let db = new DatabaseSync(f);
      for (let i = 0; i < MIN_JOBS; i++) noteWatch(sqlOf(db), job({ now: wnow - i }));
      db.close(); db = new DatabaseSync(f);
      assert.match(cheaperWatchLine(sqlOf(db), wnow), /: 20 jobs,/);
      db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("a dead or refusing database is an answer, not a throw", () => {
    const dead = { exec() { throw new Error("no sql"); } };
    assert.equal(noteWatch(dead, job()), false);
    assert.equal(cheaperWatchLine(dead, wnow), ""); // could not read: said as nothing, never as 0 jobs
    assert.equal(noteWatch(null as never, job()), false);
  });
  test("the real call is the same with and without the watch, and a broken watch stops nothing", async () => {
    const run = async (breakWatch: boolean) => {
      const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>();
      if (breakWatch) db.exec("CREATE VIEW model_watch AS SELECT 1 AS x"); // the new table cannot be made or written
      const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: sqlOf(db), list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, setAlarm: async () => {} } };
      const seen: unknown[] = [];
      const AI = { run: async (m: string, body: unknown, o: unknown) => { seen.push([m, body, o]); return { response: '{"summary": "A summary.", "insights": ["one"]}', usage: { prompt_tokens: 100, completion_tokens: 50 } }; } };
      const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", AI } as never) as unknown as { readPublic(c: Record<string, unknown>): Promise<unknown> };
      const out = await brain.readPublic({ id: "url:https://example.com/p", source: "web", url: "https://example.com/p", title: "A public post", author: "W", text: "Public page text. ".repeat(20) });
      let watched = 0; try { watched = Number(db.prepare("SELECT COUNT(*) AS n FROM model_watch").get()!.n); } catch { /* view */ }
      return { out, seen, spend: db.prepare("SELECT usd, calls FROM spend").all(), watched };
    };
    const a = await run(false), b = await run(true);
    assert.deepEqual([a.out, a.seen, a.spend], [b.out, b.seen, b.spend]);
    assert.equal(a.watched, 1);
  });
});

test("review: rows older than sixty days leave the watch log; newer ones stay", () => {
  const db = new DatabaseSync(":memory:"), sql = { exec: (q: string, ...b: unknown[]) => { const st = db.prepare(q); const rows = /^\s*select/i.test(q) ? (st.all(...(b as never[])) as Record<string, unknown>[]) : (st.run(...(b as never[])), []); return { toArray: () => rows }; } };
  const day = 86_400_000, t0 = 100 * day, row = (now: number): WatchInput => ({ now, week: "w", task: "card", agent: "a", text: "hi", used: "@cf/openai/gpt-oss-20b", data: "private", priv: false, usd: 0.001, spentUsd: 0, capUsd: 5 });
  for (const t of [t0, t0 + 30 * day, t0 + 61 * day]) assert.equal(noteWatch(sql, row(t)), true);
  assert.deepEqual(sql.exec("SELECT at FROM model_watch ORDER BY at").toArray().map((r) => r.at), [t0 + 30 * day, t0 + 61 * day]);
});
