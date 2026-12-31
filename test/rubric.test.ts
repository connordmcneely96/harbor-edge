// Runway 191, part 1: the scoring sheet is fixed before the work starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeRubric, seal, score, sha256, without, type Item, type Rubric, type Sealed } from "../src/rubric.ts";

const T0 = 1_000_000;
const items = (): Item[] => [
  { id: "builds", question: "Does the build pass?", weight: 40, check: { kind: "command", command: "npm test" } },
  { id: "doc", question: "Is the note written?", weight: 35, check: { kind: "file", path: "note.md" } },
  { id: "tidy", question: "Does a person find it tidy?", weight: 25, check: { kind: "person", who: "Kurt" } },
];
const make = (list: unknown = items(), builder: unknown = "Grok"): Rubric => {
  const r = makeRubric(list, builder);
  assert.ok(r.ok, JSON.stringify(r));
  return r.rubric;
};
const sealIt = (r: Rubric, at = T0): Sealed => {
  const s = seal(r, at);
  assert.ok(s.ok);
  return s.sealed;
};
const errs = (r: { ok: boolean }) => (r.ok ? [] : (r as { errors: string[] }).errors);
const all = { builds: "yes", doc: "yes", tidy: "yes" };

test("sha256 matches Node's on edge lengths and odd text", () => {
  for (const t of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(1000), "naïve 日本語 😀 \u0000 \"|\\"]) {
    assert.equal(sha256(t), createHash("sha256").update(t).digest("hex"), JSON.stringify(t.slice(0, 20)));
  }
});

test("makeRubric refuses: none, over 12, vague, no check, bad weights, repeats, no builder", () => {
  assert.ok(errs(makeRubric([], "G")).some((e) => /no items/.test(e)));
  assert.ok(errs(makeRubric(undefined, "G")).length > 0);
  assert.ok(errs(makeRubric("x", "G")).length > 0);
  const thirteen = Array.from({ length: 13 }, (_, i) => ({ id: `i${i}`, question: "Is it fine here?", weight: i === 0 ? 88 : 1, check: { kind: "file", path: "f" } }));
  assert.ok(errs(makeRubric(thirteen, "G")).some((e) => /more than 12/.test(e)));
  const twelve = thirteen.slice(0, 12).map((x, i) => ({ ...x, weight: i === 0 ? 89 : 1 }));
  assert.ok(makeRubric(twelve, "G").ok, "twelve is the edge and is allowed");
  const vague = items(); vague[0].question = "Quality is good";
  assert.ok(errs(makeRubric(vague, "G")).some((e) => /yes or no/.test(e)));
  const wh = items(); wh[0].question = "What is the quality like?";
  assert.ok(errs(makeRubric(wh, "G")).some((e) => /does not ask/.test(e)));
  const nocheck = items(); (nocheck[1] as { check: unknown }).check = { kind: "vibes" };
  assert.ok(errs(makeRubric(nocheck, "G")).some((e) => /no way to check/.test(e)));
  const blank = items(); blank[1].check = { kind: "file", path: "  " };
  assert.ok(errs(makeRubric(blank, "G")).some((e) => /no way to check/.test(e)));
  const w99 = items(); w99[0].weight = 39;
  assert.ok(errs(makeRubric(w99, "G")).some((e) => /add to 99/.test(e)));
  const w101 = items(); w101[0].weight = 41;
  assert.ok(errs(makeRubric(w101, "G")).some((e) => /add to 101/.test(e)));
  const frac = items(); frac[0].weight = 39.5; frac[1].weight = 35.5;
  assert.ok(errs(makeRubric(frac, "G")).some((e) => /whole number/.test(e)));
  const neg = items(); neg[0].weight = -10; neg[1].weight = 85;
  assert.ok(errs(makeRubric(neg, "G")).some((e) => /whole number/.test(e)));
  const nan = items(); nan[0].weight = NaN;
  assert.ok(!makeRubric(nan, "G").ok);
  const dup = items(); dup[1].id = " builds ";
  assert.ok(errs(makeRubric(dup, "G")).some((e) => /twice/.test(e)));
  assert.ok(errs(makeRubric(items(), "  ")).some((e) => /builder/.test(e)));
  assert.ok(!makeRubric([null, 4], "G").ok);
});

test("a rubric is frozen once made", () => {
  const r = make();
  assert.throws(() => { (r.items[0] as { weight: number }).weight = 1; });
  assert.throws(() => { (r.items as Item[]).push(items()[0]); });
});

test("seal: same content in any item order gives the same fingerprint; any change gives another", () => {
  const a = sealIt(make(items()));
  const b = sealIt(make(items().reverse()));
  assert.equal(a.fingerprint, b.fingerprint);
  assert.match(a.fingerprint, /^[0-9a-f]{64}$/);
  const q = items(); q[0].question = "Does the build still pass?";
  assert.notEqual(sealIt(make(q)).fingerprint, a.fingerprint);
  assert.notEqual(sealIt(make(items(), "Gemini")).fingerprint, a.fingerprint);
  const w = items(); w[0].weight = 41; w[1].weight = 34;
  assert.notEqual(sealIt(make(w)).fingerprint, a.fingerprint);
  const c = items(); c[0].check = { kind: "file", path: "npm test" };
  assert.notEqual(sealIt(make(c)).fingerprint, a.fingerprint, "same text, different kind of check");
});

test("seal: odd characters in names cannot blur two fields into one", () => {
  const mk = (id: string, q: string) => make([{ id, question: q, weight: 100, check: { kind: "file", path: "f" } }]);
  const x = sealIt(mk('a","b', "Is it ok here?")).fingerprint;
  const y = sealIt(mk("a", 'b","Is it ok here?')).fingerprint;
  assert.notEqual(x, y);
  assert.ok(mk("日本 😀 ‮\u0000", "Is 日本 fine, 😀?"));
  assert.ok(seal(make(), T0).ok);
});

test("seal refuses a time that is not on record, and a rubric that is not one", () => {
  for (const at of [undefined, null, NaN, Infinity, "5", {}]) assert.ok(errs(seal(make(), at)).some((e) => /not on record/.test(e)), String(at));
  assert.ok(!seal(null, T0).ok);
  assert.ok(!seal({ builder: "G", items: [] }, T0).ok);
  assert.ok(seal(make(), 0).ok, "time zero is a time");
});

test("PROOF one-word change after sealing is refused", () => {
  const r = make();
  const s = sealIt(r);
  assert.ok(score(s, r, all, T0 + 1000, "Kurt").ok);
  const edited = { ...r, items: r.items.map((i, n) => (n === 0 ? { ...i, question: "Does the build really pass?" } : i)) };
  assert.deepEqual(errs(score(s, edited, all, T0 + 1000, "Kurt")), ["the rubric changed after it was sealed"]);
  const reweighed = { ...r, items: r.items.map((i, n) => (n < 2 ? { ...i, weight: n === 0 ? 41 : 34 } : i)) };
  assert.ok(!score(s, reweighed, all, T0 + 1000, "Kurt").ok);
  const forged = { ...s, fingerprint: s.fingerprint.toUpperCase() };
  assert.ok(!score(forged, r, all, T0 + 1000, "Kurt").ok);
});

test("PROOF sealed one second after the start is refused; the edge is refused too; before is fine", () => {
  const r = make();
  assert.deepEqual(errs(score(sealIt(r, T0 + 1000), r, all, T0, "Kurt")), ["the rubric was sealed at or after the work started"]);
  assert.ok(!score(sealIt(r, T0), r, all, T0, "Kurt").ok, "two events at once: refused");
  assert.ok(score(sealIt(r, T0 - 1), r, all, T0, "Kurt").ok, "one millisecond before is allowed");
});

test("PROOF an unanswered item never scores, counts as no, and is listed", () => {
  const r = make();
  const s = sealIt(r);
  const got = score(s, r, { builds: "yes" }, T0 + 1, "Kurt");
  assert.ok(got.ok);
  if (!got.ok) return;
  assert.equal(got.score, 40);
  assert.deepEqual(got.notChecked, ["doc", "tidy"]);
  assert.deepEqual(got.yes, ["builds"]);
  assert.deepEqual(got.no, []);
  assert.equal(got.complete, false);
  for (const blank of [undefined, null]) {
    const g = score(s, r, { builds: "yes", doc: blank, tidy: "no" }, T0 + 1, "Kurt");
    assert.ok(g.ok && g.notChecked.join() === "doc" && g.no.join() === "tidy" && g.score === 40);
  }
  const none = score(s, r, {}, T0 + 1, "Kurt");
  assert.ok(none.ok && none.score === 0 && none.notChecked.length === 3 && !none.complete);
  const full = score(s, r, all, T0 + 1, "Kurt");
  assert.ok(full.ok && full.score === 100 && full.complete && full.notChecked.length === 0);
});

test("answers that cannot be read are refused, not turned into no", () => {
  const r = make();
  const s = sealIt(r);
  for (const bad of ["Yes", "maybe", true, 1, ""]) assert.ok(errs(score(s, r, { builds: bad }, T0 + 1, "Kurt")).some((e) => /yes" or "no/.test(e)), String(bad));
  assert.ok(errs(score(s, r, { nope: "yes" }, T0 + 1, "Kurt")).some((e) => /not an item/.test(e)));
  assert.ok(!score(s, r, JSON.parse('{"__proto__": "yes"}'), T0 + 1, "Kurt").ok);
  for (const a of [null, undefined, [], "yes"]) assert.ok(!score(s, r, a, T0 + 1, "Kurt").ok);
  assert.ok(!score(null, r, all, T0 + 1, "Kurt").ok);
  assert.ok(!score(s, null, all, T0 + 1, "Kurt").ok);
  assert.ok(errs(score(s, r, all, undefined, "Kurt")).some((e) => /not on record/.test(e)));
  assert.ok(errs(score(s, r, all, NaN, "Kurt")).some((e) => /not on record/.test(e)));
});

test("the builder may not be the scorer, however the name is written", () => {
  const r = make(items(), "Grok");
  const s = sealIt(r);
  for (const same of ["Grok", "grok", "  GROK ", "Grok"]) assert.deepEqual(errs(score(s, r, all, T0 + 1, same)), ["the builder may not be the scorer"], same);
  assert.ok(score(s, r, all, T0 + 1, "Kurt").ok);
  for (const none of ["", "  ", undefined, null]) assert.ok(errs(score(s, r, all, T0 + 1, none)).some((e) => /scorer is not on record/.test(e)));
});

test("an item id like constructor or __proto__ works", () => {
  const r = make([{ id: "__proto__", question: "Is it safe here?", weight: 60, check: { kind: "file", path: "a" } }, { id: "constructor", question: "Is it still safe?", weight: 40, check: { kind: "file", path: "b" } }]);
  const s = sealIt(r);
  const g = score(s, r, JSON.parse('{"__proto__": "yes"}'), T0 + 1, "K");
  assert.ok(g.ok && g.score === 60 && g.notChecked.join() === "constructor");
});

const runs = (n: number, withPart: boolean, s: number) => Array.from({ length: n }, () => ({ score: s, parts: withPart ? ["memory", "x"] : ["x"] }));

test("PROOF four runs of each is too few; so is five and four; five and five is enough", () => {
  assert.deepEqual(without([...runs(4, true, 90), ...runs(4, false, 10)], "memory"), { ok: true, result: { verdict: "too few", with: 4, without: 4 } });
  const r = without([...runs(5, true, 90), ...runs(4, false, 10)], "memory");
  assert.ok(r.ok && r.result.verdict === "too few" && r.result.without === 4);
  assert.deepEqual(without([], "memory"), { ok: true, result: { verdict: "too few", with: 0, without: 0 } });
  const five = without([...runs(5, true, 90), ...runs(5, false, 10)], "memory");
  assert.ok(five.ok && five.result.verdict === "helped");
});

test("without: helped, did not help, and a tie is not help", () => {
  const up = without([...runs(5, true, 80), ...runs(6, false, 70)], "memory");
  assert.ok(up.ok && up.result.verdict === "helped" && up.result.verdict === "helped" && "difference" in up.result && up.result.difference === 10);
  const down = without([...runs(5, true, 60), ...runs(5, false, 70)], "memory");
  assert.ok(down.ok && down.result.verdict === "did not help");
  const tie = without([...runs(5, true, 70), ...runs(7, false, 70)], "memory");
  assert.ok(tie.ok && tie.result.verdict === "did not help" && "difference" in tie.result && tie.result.difference === 0);
  // Means 0.4 and 0.2: close, but the cross-multiplied comparison still says helped.
  const close = without([{ score: 1, parts: ["memory"] }, { score: 1, parts: ["memory"] }, ...runs(3, true, 0), ...runs(4, false, 0), { score: 1, parts: [] }], "memory");
  assert.ok(close.ok && close.result.verdict === "helped" && "meanWith" in close.result && close.result.meanWith === 0.4 && close.result.meanWithout === 0.2);
});

test("without refuses what it cannot read instead of counting it as 0 or skipping it", () => {
  assert.ok(!without(null, "memory").ok);
  assert.ok(!without(runs(5, true, 1), "").ok);
  assert.ok(!without(runs(5, true, 1), undefined).ok);
  for (const bad of [{ score: NaN, parts: [] }, { score: -1, parts: [] }, { score: 101, parts: [] }, { score: 50.5, parts: [] }, { score: "9", parts: [] }, { parts: [] }, { score: 5 }, { score: 5, parts: [3] }, null])
    assert.ok(!without([...runs(5, true, 1), ...runs(5, false, 1), bad], "memory").ok, JSON.stringify(bad));
  const spaced = without([...runs(5, false, 1), ...Array.from({ length: 5 }, () => ({ score: 2, parts: [" memory "] }))], "memory");
  assert.ok(spaced.ok && spaced.result.verdict === "helped");
});
