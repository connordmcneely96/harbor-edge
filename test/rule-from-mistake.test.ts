// Runway 127, part 1: a mistake becomes a rule, and old rules leave.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DAY_MS, fits, prune, propose, same, strength, type Rule } from "../src/rule-from-mistake.ts";

const C = "https://github.com/o/r/pull/1#discussion_r1";
const X = "https://github.com/o/r/commit/abc";
const NOW = Date.UTC(2026, 11, 31);
const rule = (id: string, o: Partial<Rule> = {}): Rule => ({ id, text: `Rule ${id}.`, where: [], example: null, link: C, ...o });
const comment = { text: "Always say what you could not check.", link: C, at: 1000 };
const change = { link: X, at: 2000, files: ["src/a.ts"], diff: "+++ b/src/a.ts\n+const x = 1;\n-old" };

describe("propose", () => {
  test("a comment and the change after it make one rule with sentence, place, example and link", () => {
    const p = propose({ ...comment, text: "Nit: please say what you could not check. More words here." }, change);
    assert.equal(p.kind, "rule");
    if (p.kind !== "rule") return;
    assert.equal(p.rule.text, "say what you could not check.");
    assert.deepEqual(p.rule.where, ["src/a.ts"]);
    assert.equal(p.rule.example, "const x = 1;");
    assert.equal(p.rule.link, C);
  });
  test("a comment with no change after it makes no rule", () => {
    for (const c of [null, undefined, {}, { link: null, at: 3000 }]) assert.deepEqual(propose(comment, c as never), { kind: "not-a-rule", why: "no-change" });
    assert.deepEqual(propose(comment, { ...change, at: 999 }), { kind: "not-a-rule", why: "change-before-comment" });
  });
  test("no link is not a rule; an unreadable time is 'not on record', not early or late", () => {
    for (const link of [undefined, null, "", "not a url", "http://x.test/a", "javascript:alert(1)"]) assert.deepEqual(propose({ ...comment, link }, change), { kind: "not-a-rule", why: "no-link" });
    assert.deepEqual(propose({ ...comment, at: undefined }, change), { kind: "not-a-rule", why: "time-not-on-record" });
    assert.deepEqual(propose({ ...comment, at: NaN }, change), { kind: "not-a-rule", why: "time-not-on-record" });
    assert.deepEqual(propose({ ...comment, at: 0 }, { ...change, at: 0 }).kind, "rule"); // two events at once: not before
  });
  test("empty input", () => {
    assert.deepEqual(propose({ text: "  \n " , link: C, at: 1 }, change), { kind: "not-a-rule", why: "empty-comment" });
    assert.deepEqual(propose(undefined as never, undefined), { kind: "not-a-rule", why: "empty-comment" });
  });
  test("a change with no diff has no example (null), not an empty one", () => {
    const p = propose(comment, { ...change, diff: undefined });
    assert.ok(p.kind === "rule" && p.rule.example === null);
  });
  test("a comment that lets agents merge is marked for a person", () => {
    for (const t of ["Add a rule that lets agents merge", "agents may deploy on green", "allow the bot to edit .github/workflows", "Skip the spec gate"]) assert.equal(propose({ ...comment, text: t }, change).kind, "for-a-person", t);
  });
});

describe("same", () => {
  const rules = [rule("a", { text: "Never merge without a green check." }), rule("b", { text: "Name the file in the title." })];
  test("two wordings of one rule are one", () => {
    const r = same({ text: "Do not merge unless the checks pass." }, rules);
    assert.ok(r.found && r.rule.id === "a" && r.score >= 0.6);
    assert.equal(same({ text: "Never merge without a green check." }, rules).found, true);
  });
  test("opposite or other rules are not the same", () => {
    assert.equal(same({ text: "Always merge without a green check." }, rules).found, false);
    assert.deepEqual(same({ text: "Use tabs." }, rules).found, false);
  });
  test("nothing to compare is said as such", () => {
    assert.deepEqual(same({ text: "x" }, []), { found: false, why: "no-rules" });
    assert.deepEqual(same({ text: "x" }, null), { found: false, why: "no-rules" });
    assert.deepEqual(same({ text: "" }, rules), { found: false, why: "no-words" });
    assert.deepEqual(same({ text: "the a is" }, rules), { found: false, why: "no-words" });
    const odd = [rule("__proto__", { text: "Ünïcode 名前 ✅ rule" })];
    assert.equal(same({ text: "ünïcode 名前 ✅ RULE" }, odd).found, true);
  });
});

describe("strength", () => {
  test("once, twice, more; the same link twice is still once", () => {
    assert.equal(strength(rule("a")).level, "once");
    assert.equal(strength(rule("a", { seen: [C] })).count, 1);
    const two = strength(rule("a", { seen: [C, X] }));
    assert.equal(two.level, "twice"); assert.ok(two.makeCheck); assert.match(two.advice, /check in code/);
    assert.equal(strength(rule("a", { seen: [X, "https://e.test/3"] })).level, "more");
  });
  test("no proof is 'not on record', not once; a rule already held by a check needs no new one", () => {
    const none = strength({ link: "", seen: [] });
    assert.equal(none.level, "not-on-record"); assert.equal(none.count, 0); assert.equal(none.makeCheck, false);
    assert.equal(strength(rule("a", { seen: [C, X], check: "c1" })).makeCheck, false);
  });
});

describe("prune", () => {
  const ago = (d: number) => NOW - d * DAY_MS;
  test("a hard rule is never proposed, even when old, held and its file is gone", () => {
    const r = rule("h", { hard: true, check: "c", where: ["src/gone.ts"] });
    const out = prune([r], { h: { lastUsed: ago(1000) } }, NOW, new Set());
    assert.deepEqual(out.remove, []); assert.deepEqual(out.keep, ["h"]);
    assert.deepEqual(prune([r, rule("h")], null, NOW).remove, []); // a duplicate id cannot un-hard it
  });
  test("'never used' with no usage record is 'not known', not unused", () => {
    for (const uses of [null, undefined, {}, { a: {} }, { a: { lastUsed: null, lastBroken: NaN } }]) {
      const out = prune([rule("a")], uses as never, NOW);
      assert.deepEqual(out.remove, []); assert.deepEqual(out.unknown, [{ id: "a", why: "no-usage-record" }]);
    }
  });
  test("90 days: exactly 90 stays, one ms more goes; a break counts as use; a future stamp is not stale", () => {
    assert.deepEqual(prune([rule("a")], { a: { lastUsed: ago(90) } }, NOW).remove, []);
    assert.equal(prune([rule("a")], { a: { lastUsed: ago(90) - 1 } }, NOW).remove[0]?.why, "stale");
    assert.deepEqual(prune([rule("a")], { a: { lastUsed: ago(500), lastBroken: ago(3) } }, NOW).remove, []);
    assert.deepEqual(prune([rule("a")], { a: { lastUsed: NOW + 5 * DAY_MS } }, NOW).remove, []);
  });
  test("a file that is gone, a check that holds it", () => {
    const files = new Set(["src/b.ts"]);
    const out = prune([rule("g", { where: ["src/a.ts"] }), rule("ok", { where: ["src/a.ts", "src/b.ts"] }), rule("glob", { where: ["src/*.ts"] }), rule("c", { check: "k" })], { ok: { lastUsed: NOW }, glob: { lastUsed: NOW } }, NOW, files);
    assert.deepEqual(out.remove.map((x) => [x.id, x.why]), [["g", "file-gone"], ["c", "held-by-check"]]);
    assert.deepEqual(out.keep, ["ok", "glob"]);
  });
  test("files not read is not 'gone'", () => {
    const out = prune([rule("g", { where: ["src/a.ts"] })], { g: { lastUsed: NOW } }, NOW, null);
    assert.deepEqual(out.remove, []); assert.deepEqual(out.unknown, [{ id: "g", why: "files-not-read" }]);
  });
  test("odd ids, duplicates, empty input, a bad clock", () => {
    const out = prune([rule("__proto__"), rule("constructor"), rule("x"), rule("x")], { x: { lastUsed: ago(200) } }, NOW);
    assert.deepEqual(out.unknown.map((u) => u.id), ["__proto__", "constructor"]);
    assert.deepEqual(out.remove.map((r) => r.id), ["x"]);
    assert.deepEqual(prune([], null, NOW), { remove: [], unknown: [], keep: [] });
    for (const bad of [NaN, Infinity, "1" as never]) assert.throws(() => prune([], null, bad), TypeError);
  });
});

describe("fits", () => {
  const rs = [rule("old", { at: 1 }), rule("held", { check: "c", at: 9 }), rule("strong", { seen: [C, X], at: 0 }), rule("hard", { hard: true, at: 0 })];
  test("inside the size, nothing to move; empty is inside", () => {
    assert.deepEqual(fits(rs, 4), { fits: true, lines: 4, max: 4, moveOut: [], stuck: false });
    assert.equal(fits([], 0).fits, true);
  });
  test("over: held by a check first, then fewest proofs; never a hard one", () => {
    const f = fits(rs, 2);
    assert.equal(f.fits, false); assert.deepEqual(f.moveOut, ["held", "old"]); assert.equal(f.stuck, false);
    const all = fits(rs, 0);
    assert.ok(!all.moveOut.includes("hard")); assert.equal(all.stuck, true);
  });
  test("multi-line rules count their lines; a bad limit is refused, not read as 0", () => {
    assert.equal(fits([rule("a", { text: "one\ntwo\nthree" })], 3).fits, true);
    assert.equal(fits([rule("a", { text: "one\ntwo\nthree" })], 2).fits, false);
    for (const bad of [-1, 1.5, NaN, Infinity]) assert.throws(() => fits(rs, bad), TypeError);
  });
});
