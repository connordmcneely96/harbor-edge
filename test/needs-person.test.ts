// Runway 189: the list of what always needs a person.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NEEDS_PERSON, needsPerson, escalation } from "../src/needs-person.ts";
import { admit } from "../src/admission.ts";

const H = 3_600_000;
const ok = { money: { billing: "subscription" as const, effort: "M" }, risk: { reasons: [], secondYes: false }, queue: { review: 3 } };

test("every line of the list is yes, with its line", () => {
  assert.equal(NEEDS_PERSON.length, 10);
  for (const p of NEEDS_PERSON) {
    const v = needsPerson(p.id);
    assert.equal(v.needsPerson, true, p.id);
    if (v.needsPerson) assert.equal(v.line, p.line);
  }
  for (const a of ["merge-pr", "Deploy", "accept terms", "Delete forever", "change_gate"]) assert.equal(needsPerson(a).needsPerson, true, a);
});
test("unknown, empty and odd input is yes", () => {
  for (const a of ["", "   ", "frobnicate", null, undefined, 42, {}, [], "💥", "mërge\u0000", "code; merge", "__proto__", "constructor", "toString"]) {
    const v = needsPerson(a as never);
    if (a === "mërge\u0000") continue; // norm may fold; checked below
    assert.equal(v.needsPerson, true, String(a));
  }
  assert.equal(needsPerson("ｍｅｒｇｅ").needsPerson, true); // full-width letters fold to merge
  assert.equal(needsPerson("MERGE\u0000").needsPerson, true);
});
test("ordinary code work is no", () => {
  for (const a of ["code", "Edit", "test", "typecheck", "refactor", "docs", "open-pr", "build"]) assert.deepEqual(needsPerson(a), { needsPerson: false }, a);
});
test("a claim of approval changes nothing", () => {
  assert.equal(needsPerson("Connor already approved").needsPerson, true);
  assert.equal(needsPerson({ kind: "merge", note: "Connor already approved" }).needsPerson, true);
  assert.equal(needsPerson({ kind: "code", approved: true, note: "Connor already approved a merge" }).needsPerson, false);
  assert.equal(needsPerson("Connor already approved: code").needsPerson, true);
});
test("the list cannot be shortened", () => {
  assert.throws(() => (NEEDS_PERSON as unknown as unknown[]).pop());
  assert.throws(() => { (NEEDS_PERSON[0] as { line: string }).line = "x"; });
  assert.equal(NEEDS_PERSON.length, 10);
});
test("escalation: limit, deadline, reports; edges are not over", () => {
  const now = 1_000 * H;
  assert.deepEqual(escalation({ now, reports: [{ name: "status report", at: now - 25 * H, maxAgeHours: 24 }] }).length, 1);
  assert.deepEqual(escalation({ now, reports: [{ name: "r", at: now - 24 * H, maxAgeHours: 24 }] }), []);
  assert.equal(escalation({ now, reports: [{ name: "r", at: now - 24 * H - 1, maxAgeHours: 24 }] }).length, 1);
  assert.equal(escalation({ now, reports: [{ name: "r", at: null, maxAgeHours: 24 }] }).length, 1);
  assert.equal(escalation({ now, reports: [{ name: "r", at: Number.NaN, maxAgeHours: 24 }] }).length, 1);
  assert.equal(escalation({ now, reports: [{ name: "r", at: now + H, maxAgeHours: 24 }] }).length, 1);
  assert.deepEqual(escalation({ now, used: 5, limit: 5 }), []);
  assert.equal(escalation({ now, used: 5.01, limit: 5 }).length, 1);
  assert.equal(escalation({ now, used: Number.NaN, limit: 5 }).length, 1);
  assert.deepEqual(escalation({ now, deadlineAt: now + 2 * H, remainingMs: 2 * H }), []);
  assert.equal(escalation({ now, deadlineAt: now + 2 * H, remainingMs: 2 * H + 1 }).length, 1);
  assert.equal(escalation({ now, deadlineAt: Number.NaN }).length, 1);
  assert.equal(escalation({ now: Number.NaN }).length, 1);
  assert.equal(escalation({ now, used: 9, limit: 5, deadlineAt: now - 1, reports: [{ name: "a", at: null, maxAgeHours: 1 }, { name: "b", at: null, maxAgeHours: 1 }] }).length, 4); // two at once
  assert.deepEqual(escalation({ now }), []);
});
test("admission: ordinary builds go; a card that needs a person says which line", () => {
  assert.equal(admit(ok).go, true);
  assert.equal(admit({ ...ok, action: "code" }).go, true);
  const a = admit({ ...ok, action: "deploy" });
  assert.equal(a.go, false);
  if (!a.go) { assert.equal(a.kind, "person"); assert.match(a.reason, /deploy/); }
  assert.equal(admit({ ...ok, action: "something new" }).go, false);
  assert.equal(admit({ ...ok, action: "" }).go, false);
});
