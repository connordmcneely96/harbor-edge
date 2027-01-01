import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { findAi, openWords, priceWords, readAi } from "../harbor-app/catalog.js";

const raw = JSON.parse(readFileSync(new URL("../harbor-app/ai-models.json", import.meta.url), "utf8"));
const hand = JSON.parse(readFileSync(new URL("../scripts/ai-picks.json", import.meta.url), "utf8"));

describe("the AI list that ships with the app (runway 315)", () => {
  test("it is the whole database, with its source, licence, commit and day", () => {
    assert.ok(readAi(raw));
    assert.ok(raw.models.length > 1000);
    assert.equal(raw.source.license, "MIT");
    assert.match(raw.source.commit, /^[0-9a-f]{40}$/);
    assert.match(raw.source.asOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(new Set(raw.models.map((m: { id: string }) => m.id)).size, raw.models.length);
  });

  test("a price is above 0 or null: a missing price never looks free", () => {
    for (const m of raw.models) if (m.price !== null) assert.ok(m.price.in > 0 && m.price.out > 0 && m.price.at, m.id);
    assert.equal(priceWords(null), "No price on record");
    assert.equal(priceWords({ at: "X", in: 0.15, out: 0.6 }), "From $0.15 in and $0.60 out for 1M tokens, at X");
    assert.equal(priceWords({ at: "X", in: 0.037, out: 20, varies: true }), "From $0.037 in and $20.00 out for 1M tokens, at X. More at busy hours or for long text");
  });

  test("every pick is in the database, and the shipped picks are the hand-kept ones", () => {
    const ids = new Set(raw.models.map((m: { id: string }) => m.id));
    for (const p of raw.picks) { assert.ok(ids.has(p.id), p.id); assert.ok(p.job && p.level && p.why, p.id); }
    assert.deepEqual(raw.picks, hand.picks);
    assert.deepEqual(raw.places, hand.places);
  });

  test("every place says its cost, limit, privacy, catch and an https source", () => {
    for (const p of raw.places) { for (const k of ["name", "cost", "limit", "private", "good", "catch"]) assert.ok(p[k], `${p.name}: ${k}`); assert.match(p.source, /^https:\/\//); }
  });

  test("with no search: picks and places only. With one: every model that matches, newest first, none twice", () => {
    const none = findAi(raw, "");
    assert.equal(none.picks.length, raw.picks.length); assert.equal(none.models.length, 0);
    const q = findAi(raw, "qwen open");
    assert.ok(q.models.length > 20);
    assert.ok(q.models.every((m: { open: boolean }) => m.open));
    for (let i = 1; i < q.models.length; i++) assert.ok(q.models[i - 1].released >= q.models[i].released);
    const picked = new Set(raw.picks.map((p: { id: string }) => p.id));
    assert.ok(q.models.every((m: { id: string }) => !picked.has(m.id)));
    assert.deepEqual(findAi(raw, "zzzz-nothing"), { picks: [], places: [], models: [] });
  });

  test("a file that isn't the list is refused, not half shown", () => {
    for (const bad of [null, {}, [], { ...raw, v: 2 }, { ...raw, models: [] }, { ...raw, picks: undefined }, { ...raw, source: {} }]) assert.equal(readAi(bad), null);
  });

  test("closed and unlicensed are said in words", () => {
    assert.equal(openWords({ open: true, license: null }), "Open. Licence not recorded");
    assert.match(openWords({ open: false }), /^Closed/);
  });
});
