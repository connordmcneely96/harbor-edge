// Free models (runway 71, part 1): public text only, rests per provider, the day rolls in the provider's zone.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FREE_MODELS, callsSince, countCall, freeModelsText, freePool, freeWeekLine, emptyUsed, limitReached, makePool, nextDayStart, pick, poolText, record, type PoolEntryInput, type Used } from "../src/free-pool.ts";

const NOW = Date.parse("2026-12-31T12:00:00Z");
const DAY = 86_400_000;
const entry = (o: Partial<PoolEntryInput> = {}): PoolEntryInput => ({
  model: "m-a", provider: "prov-a", requestsPerDay: 3, tokensPerDay: 1000, trainsOnPrompts: true,
  source: "https://example.com/limits", readAt: NOW - DAY, timeZone: "UTC", ...o,
});
const PUBLIC = { text: "public" as const };
const must = (r: { ok: boolean; used?: Used; why?: string }): Used => { assert.ok(r.ok, r.why); return r.used!; };

describe("public text only", () => {
  const pool = makePool([entry()]);
  test("private, unknown, missing and misspelt text is refused, never sent", () => {
    for (const text of ["private", "Public", "public ", "", undefined, null, 5 as never]) {
      const p = pick(pool, { text }, emptyUsed(), NOW);
      assert.equal(p.kind, "refused", String(text));
    }
    assert.equal(pick(pool, undefined as never, emptyUsed(), NOW).kind, "refused");
  });
  test("public text gets the model and a reason", () => {
    const p = pick(pool, PUBLIC, emptyUsed(), NOW);
    assert.equal(p.kind, "use");
    if (p.kind === "use") { assert.equal(p.model, "m-a"); assert.match(p.why, /public/); assert.deepEqual(p.left, { requests: 3, tokens: 1000 }); }
  });
});

describe("rules known or not", () => {
  test("no source, non-https source, no date, bad zone, missing allowance: never picked, shown as not on record", () => {
    const bad = [
      entry({ source: "" }), entry({ source: undefined as never }), entry({ source: "http://example.com" }), entry({ source: "not a url" }),
      entry({ readAt: undefined as never }), entry({ readAt: "garbage" }), entry({ timeZone: "Mars/Base" }),
      entry({ requestsPerDay: undefined as never }), entry({ tokensPerDay: -1 }), entry({ requestsPerDay: 1.5 }), entry({ trainsOnPrompts: undefined as never }),
    ].map((e, i) => ({ ...e, model: "bad" + i }));
    const pool = makePool(bad);
    const p = pick(pool, PUBLIC, emptyUsed(), NOW);
    assert.equal(p.kind, "none");
    if (p.kind === "none") assert.equal(p.opensAt, null, "rules not known never 'open'");
    const lines = poolText(pool, emptyUsed(), NOW).split("\n");
    assert.equal(lines.length, 8);
    assert.ok(lines.slice(0, 7).every((l) => /not on record/.test(l)), lines.join("|"));
    assert.match(lines[7]!, /\+4 more/);
  });
  test("30 days old is still known, 30 days and 1 ms is not, and a future date is not", () => {
    const at = (age: number) => pick(makePool([entry({ readAt: NOW - age })]), PUBLIC, emptyUsed(), NOW).kind;
    assert.equal(at(30 * DAY), "use");
    assert.equal(at(30 * DAY + 1), "none");
    assert.equal(at(-1), "none");
  });
  test("an unknown entry is skipped, a known one after it is used", () => {
    const pool = makePool([entry({ model: "old", readAt: NOW - 40 * DAY }), entry({ model: "fresh", provider: "p2" })]);
    const p = pick(pool, PUBLIC, emptyUsed(), NOW);
    assert.equal(p.kind === "use" && p.model, "fresh");
  });
  test("empty pool: none free, nothing opens, text says so", () => {
    const pool = makePool([]);
    assert.deepEqual(pick(pool, PUBLIC, emptyUsed(), NOW), { kind: "none", why: "none free now: no free model has rules on record", opensAt: null });
    assert.match(poolText(pool, emptyUsed(), NOW), /none on record/);
  });
  test("junk entries do not crash", () => {
    const pool = makePool([null, 7, "x", [], {}]);
    assert.equal(pick(pool, PUBLIC, emptyUsed(), NOW).kind, "none");
    assert.equal(poolText(pool, emptyUsed(), NOW).split("\n").length, 5);
    assert.throws(() => makePool("nope" as never), TypeError);
  });
  test("a model listed twice, or a provider with two zones, keeps only the first", () => {
    const pool = makePool([entry(), entry({ provider: "other" }), entry({ model: "m-b", timeZone: "Asia/Tokyo" })]);
    assert.deepEqual(pool.entries.map((e) => e.problem), [null, "model listed twice", "provider's time zone disagrees"]);
  });
});

describe("record and the daily limit", () => {
  const pool = makePool([entry()]);
  test("requests run out at the limit, exactly at the edge", () => {
    let u = emptyUsed();
    for (let i = 0; i < 2; i++) u = must(record(u, "m-a", 10, NOW, pool));
    const two = pick(pool, PUBLIC, u, NOW);
    assert.equal(two.kind === "use" && two.left.requests, 1);
    u = must(record(u, "m-a", 10, NOW, pool));
    const none = pick(pool, PUBLIC, u, NOW);
    assert.equal(none.kind, "none");
    if (none.kind === "none") assert.equal(none.opensAt, Date.parse("2027-01-01T00:00:00Z"));
  });
  test("tokens run out at the edge; a job that needs more than is left waits", () => {
    const u = must(record(emptyUsed(), "m-a", 900, NOW, pool));
    assert.equal(pick(pool, { text: "public", tokens: 100 }, u, NOW).kind, "use");
    assert.equal(pick(pool, { text: "public", tokens: 101 }, u, NOW).kind, "none");
    const full = must(record(u, "m-a", 100, NOW, pool));
    assert.equal(pick(pool, PUBLIC, full, NOW).kind, "none");
  });
  test("going over is counted and never picks anything else: no paid fallback exists", () => {
    let u = emptyUsed();
    for (let i = 0; i < 10; i++) u = must(record(u, "m-a", 500, NOW, pool));
    const p = pick(pool, PUBLIC, u, NOW);
    assert.equal(p.kind, "none");
    assert.match(poolText(pool, u, NOW), /0 requests, 0 tokens left/);
  });
  test("two events at the same instant both count; the input is not changed", () => {
    const u0 = emptyUsed();
    const frozen = JSON.stringify(u0);
    const u2 = must(record(must(record(u0, "m-a", 5, NOW, pool)), "m-a", 7, NOW, pool));
    assert.equal(JSON.stringify(u0), frozen);
    assert.deepEqual(u2.rows.map((r) => [r.requests, r.tokens]), [[1 + 1, 12]]);
  });
  test("a restart in the middle: the record survives JSON and carries on", () => {
    let u = must(record(emptyUsed(), "m-a", 10, NOW, pool));
    u = JSON.parse(JSON.stringify(u));
    u = must(record(u, "m-a", 10, NOW, pool));
    assert.equal(u.rows[0]!.requests, 2);
  });
  test("bad tokens, unknown model, bad clock are refused, never counted as 0", () => {
    for (const t of [NaN, -1, 1.5, Infinity, "3" as never, undefined as never]) assert.equal(record(emptyUsed(), "m-a", t, NOW, pool).ok, false, String(t));
    assert.equal(record(emptyUsed(), "nope", 1, NOW, pool).ok, false);
    assert.equal(record(emptyUsed(), "m-a", 1, NaN, pool).ok, false);
    assert.equal(record(emptyUsed(), "m-a", 1, 8.64e15 + 1, pool).ok, false);
  });
  test("an unreadable usage record is refused, not read as empty", () => {
    for (const bad of [undefined, null, {}, { v: 1 }, { v: 1, rows: [{}], rests: [] }, { v: 1, rows: [], rests: [{ provider: "p", until: "x" }] }, "[]"]) {
      assert.equal(pick(pool, PUBLIC, bad, NOW).kind, "refused");
      assert.equal(record(bad, "m-a", 1, NOW, pool).ok, false);
      assert.match(poolText(pool, bad, NOW), /could not be read/);
    }
  });
  test("odd model names: quotes, newlines, __proto__, emoji", () => {
    const names = ['a"b', "x\ny\u2028z", "__proto__", "constructor", "🚀", "toString"];
    const p2 = makePool(names.map((model, i) => entry({ model, provider: "p" + i })));
    let u = emptyUsed();
    for (const m of names) u = must(record(u, m, 1, NOW, p2));
    u = JSON.parse(JSON.stringify(u));
    assert.equal(u.rows.length, names.length);
    const t = poolText(p2, u, NOW);
    assert.equal(t.split("\n").length, names.length, "a newline in a name never adds a line");
    const pk = pick(p2, PUBLIC, u, NOW);
    assert.equal(pk.kind === "use" && pk.model, "a\"b", "the real name comes back untouched");
  });
});

describe("the day rolls over in the provider's zone", () => {
  const la = makePool([entry({ timeZone: "America/Los_Angeles", requestsPerDay: 1 })]);
  const tokyo = makePool([entry({ timeZone: "Asia/Tokyo", requestsPerDay: 1 })]);
  test("23:59:59.999 and 00:00:00.000 local are different days", () => {
    // LA is UTC-8 in December: midnight local = 08:00Z.
    const lastMs = Date.parse("2027-01-01T07:59:59.999Z");
    const first = Date.parse("2027-01-01T08:00:00.000Z");
    const u = must(record(emptyUsed(), "m-a", 1, lastMs, la));
    assert.equal(pick(la, PUBLIC, u, lastMs).kind, "none");
    assert.equal(pick(la, PUBLIC, u, first).kind, "use");
    assert.equal(nextDayStart(lastMs, "America/Los_Angeles"), first);
  });
  test("the same instant is a new day in Tokyo and the same day in LA", () => {
    const t = Date.parse("2026-12-31T16:00:00Z"); // 01:00 on 1 Jan in Tokyo, 08:00 on 31 Dec in LA
    const before = Date.parse("2026-12-31T14:00:00Z");
    const uT = must(record(emptyUsed(), "m-a", 1, before, tokyo));
    const uL = must(record(emptyUsed(), "m-a", 1, before, la));
    assert.equal(pick(tokyo, PUBLIC, uT, t).kind, "use");
    assert.equal(pick(la, PUBLIC, uL, t).kind, "none");
  });
  test("a 23 hour and a 25 hour day (US daylight saving) still end at local midnight", () => {
    assert.equal(nextDayStart(Date.parse("2027-03-14T12:00:00Z"), "America/Los_Angeles"), Date.parse("2027-03-15T07:00:00Z"));
    assert.equal(nextDayStart(Date.parse("2027-11-07T12:00:00Z"), "America/Los_Angeles"), Date.parse("2027-11-08T08:00:00Z"));
  });
  test("old days are dropped when a new day is recorded", () => {
    let u = must(record(emptyUsed(), "m-a", 1, NOW, tokyo));
    u = must(record(u, "m-a", 1, NOW + 2 * DAY, tokyo));
    assert.equal(u.rows.length, 1);
  });
  test("a clock that steps back does not forget today's later day", () => {
    const u = must(record(emptyUsed(), "m-a", 1, NOW + DAY, tokyo));
    const back = must(record(u, "m-a", 1, NOW, tokyo));
    assert.equal(back.rows.length, 2);
  });
});

describe("a limit answer rests that provider only", () => {
  const pool = makePool([entry({ model: "a", provider: "pa" }), entry({ model: "b", provider: "pb", timeZone: "Asia/Tokyo" })]);
  test("provider a rests until its next day; b is still picked", () => {
    const u = must(limitReached(emptyUsed(), "pa", NOW, pool));
    const p = pick(pool, PUBLIC, u, NOW);
    assert.equal(p.kind === "use" && p.model, "b");
    assert.match(poolText(pool, u, NOW), /a \(pa\): resting until 2027-01-01T00:00:00.000Z/);
  });
  test("with both resting the answer says when the first opens; a clock at the edge opens it", () => {
    let u = must(limitReached(emptyUsed(), "pa", NOW, pool));
    u = must(limitReached(u, "pb", NOW, pool));
    const p = pick(pool, PUBLIC, u, NOW);
    // Tokyo is UTC+9: its next midnight is 15:00Z today, earlier than UTC midnight.
    assert.deepEqual(p, { kind: "none", why: "none free now", opensAt: Date.parse("2026-12-31T15:00:00Z") });
    assert.equal(pick(pool, PUBLIC, u, Date.parse("2026-12-31T14:59:59.999Z")).kind, "none");
    assert.equal(pick(pool, PUBLIC, u, Date.parse("2026-12-31T15:00:00Z")).kind, "use");
  });
  test("unknown provider is refused; resting twice keeps the later end", () => {
    assert.equal(limitReached(emptyUsed(), "nobody", NOW, pool).ok, false);
    const a = must(limitReached(emptyUsed(), "pa", NOW, pool));
    const b = must(limitReached(a, "pa", NOW + 1000, pool));
    assert.equal(b.rests.length, 1);
  });
});

describe("poolText", () => {
  test("at most eight lines, and says how many are left out", () => {
    const pool = makePool(Array.from({ length: 12 }, (_, i) => entry({ model: "m" + i, provider: "p" + i })));
    const lines = poolText(pool, emptyUsed(), NOW).split("\n");
    assert.equal(lines.length, 8);
    assert.match(lines[7]!, /\+5 more/);
  });
  test("how much is left, and not on record is not 0", () => {
    const pool = makePool([entry(), entry({ model: "m-b", provider: "pb", source: "" })]);
    const u = must(record(emptyUsed(), "m-a", 250, NOW, pool));
    const t = poolText(pool, u, NOW);
    assert.match(t, /m-a \(prov-a\): 2 requests, 750 tokens left/);
    assert.match(t, /m-b \(pb\): not on record/);
    assert.doesNotMatch(t.split("\n")[1]!, /0 requests|0 tokens/);
  });
});

describe("nothing here can choose a paid model", () => {
  test("the module imports nothing and names no paid route", () => {
    const src = readFileSync(new URL("../src/free-pool.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /^\s*import\s/m, "no imports: no models.ts, no network");
    assert.doesNotMatch(src, /\bfetch\(|\bgemini\b|\bopenai\b|\banthropic\b/i);
  });
  test("every answer is a model that was put in the pool", () => {
    const names = ["a", "b", "c"];
    const pool = makePool(names.map((m, i) => entry({ model: m, provider: "p" + i })));
    let u = emptyUsed();
    for (let i = 0; i < 40; i++) {
      const p = pick(pool, PUBLIC, u, NOW);
      if (p.kind !== "use") break;
      assert.ok(names.includes(p.model));
      u = must(record(u, p.model, 1, NOW, pool));
    }
    assert.equal(pick(pool, PUBLIC, u, NOW).kind, "none");
    assert.equal(u.rows.reduce((s, r) => s + r.requests, 0), 9, "3 models x 3 requests, then stops");
  });
});

// ---- part 2: the list, Harbor's own calls ------------------------------------

type Rows = Map<string, number>;
const fakeSql = (rows: Rows = new Map(), boom = false) => ({
  rows,
  exec(q: string, ...b: unknown[]) {
    if (boom) throw new Error("sql down");
    if (/^INSERT/.test(q)) rows.set(String(b[0]), (rows.get(String(b[0])) ?? 0) + 1);
    if (/^SELECT/.test(q)) { let t = 0; for (const [d, c] of rows) if (d >= String(b[0]) && d <= String(b[1])) t += c; return { toArray: () => [{ n: t }] }; }
    return { toArray: () => [] };
  },
});
const T0 = Date.parse("2026-12-31T23:59:59.999Z");

describe("the free list (runway 71, part 2)", () => {
  test("every entry has an https page and a date; no price, no paid model", () => {
    for (const e of FREE_MODELS) { assert.match(e.source, /^https:\/\//); assert.ok(!Number.isNaN(Date.parse(String(e.readAt)))); }
    const src = JSON.stringify(FREE_MODELS);
    assert.doesNotMatch(src, /\$|price|usd|paid|gpt|claude|opus/i);
  });
  test("Workers AI text: allowance, its own page date, opens at 00:00 UTC, our calls only, elsewhere unknown", () => {
    const t = freeModelsText(freePool(), null, NOW, 7);
    assert.match(t, /10,000 neurons a day \(page read 2026-12-31\)/);
    assert.match(t, /left today: not readable/);
    assert.match(t, /7 of its own calls/);
    assert.match(t, /elsewhere on this account are not known/);
    assert.match(t, /opens again: 2027-01-01T00:00:00.000Z/);
    assert.doesNotMatch(t, /all free|unlimited/i);
  });
  test("a neuron-metered entry is never picked: neurons used can't be read", () => {
    assert.equal(pick(freePool(), PUBLIC, emptyUsed(), NOW).kind, "none");
  });
  test("could not read calls is said, and is not 0", () => {
    const t = freeModelsText(freePool(), null, NOW, null);
    assert.match(t, /could not be read/); assert.doesNotMatch(t, /\b0 of its own/);
  });
  test("a rule older than 30 days says check again with its date; training flag shows public text only", () => {
    const old = makePool([{ ...FREE_MODELS[0]!, readAt: "2026-10-01" }]);
    assert.match(freeModelsText(old, null, NOW, 0), /check again \(read 2026-10-01\)/);
    assert.match(freeModelsText(makePool([{ ...FREE_MODELS[0]!, trainsOnPrompts: true }]), null, NOW, 0), /public text only/);
  });
  test("empty pool, odd names and a bad clock never throw", () => {
    assert.match(freeModelsText(makePool([]), null, NOW, 0), /none on record/);
    assert.match(freeModelsText(freePool(), null, NaN, 0), /clock could not be read/);
    const odd = makePool([{ ...FREE_MODELS[0]!, model: "x\n\u0000<b>\u202e" + "y".repeat(200), provider: "p\r\nq" }]);
    assert.equal(freeModelsText(odd, null, NOW, 1).split("\n").length, 3);
  });
});

describe("Harbor's own calls are counted", () => {
  test("two at once count twice; the day turns over at UTC midnight (edge)", () => {
    const s = fakeSql();
    countCall(s, T0); countCall(s, T0);
    countCall(s, T0 + 1);
    assert.equal(callsSince(s, T0, 1), 2);
    assert.equal(callsSince(s, T0 + 1, 1), 1);
    assert.equal(callsSince(s, T0 + 1, 7), 3);
  });
  test("a restart in the middle keeps the count (it is in storage, not memory)", () => {
    const rows: Rows = new Map();
    countCall(fakeSql(rows), NOW);
    assert.equal(callsSince(fakeSql(rows), NOW, 1), 1);
  });
  test("a storage fault never throws out of counting, and reading it says null, not 0", () => {
    const bad = fakeSql(new Map(), true);
    assert.doesNotThrow(() => countCall(bad, NOW));
    assert.equal(callsSince(bad, NOW, 1), null);
    assert.equal(callsSince(fakeSql(), NaN, 1), null);
    assert.equal(callsSince(fakeSql(), NOW, 0), null);
    assert.equal(callsSince(fakeSql(), NOW, 1), 0, "nothing counted is 0 only when storage read fine");
  });
  test("the Sunday line: unreadable is not 0, and 'could have taken' is said to be not on record", () => {
    assert.match(freeWeekLine(null), /could not be read/);
    assert.match(freeWeekLine(12), /12 model calls/);
    assert.match(freeWeekLine(12), /not on record/);
    assert.doesNotMatch(freeWeekLine(null), /\b0\b/);
  });
});
