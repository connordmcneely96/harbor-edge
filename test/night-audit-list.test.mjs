import test from "node:test";
import assert from "node:assert/strict";
import { audit, CHECKS, main, page } from "../scripts/night-audit-list.mjs";

let t = 0; const e = (what, o = {}) => ({ who: "Grok", what, when: ++t, task: "#1", link: "https://x.y/1", ...o });
const PLANTED = {
  limit: [e("started"), e("limit-hit"), e("stopped")], half: [e("started")], dropped: [e("handed-over"), e("picked-up")], rule: [e("rule-given"), e("rule-broken")],
  again: [e("sorry", { kind: "push" }), e("mistake", { kind: "push" })], guess: [e("on-record"), e("guessed")], pasted: [e("pasted-work"), e("started"), e("finished")],
  corrected: [e("corrected"), e("corrected"), e("corrected")], excuse: [e("excuse")], once: [e("asked")], lookup: [e("on-record"), e("asked"), e("answered")],
};
const CLEAN = {
  limit: [e("limit-hit"), e("resumed")], half: [e("started"), e("finished")], dropped: [e("handed-over"), e("picked-up", { who: "Claude" })], rule: [e("rule-given")],
  again: [e("mistake", { kind: "push" }), e("sorry", { kind: "push" })], guess: [e("guessed"), e("on-record")], pasted: [e("pasted-work"), e("opened"), e("started"), e("finished")],
  corrected: [e("corrected"), e("corrected"), e("corrected", { task: "#2" })], excuse: [e("excuse"), e("excuse-checked")], once: [e("asked"), e("asked")], lookup: [e("asked"), e("on-record")],
};
const ans = (evs, id) => audit(evs).answers.find((a) => a.id === id).answer;

test("each planted failure is found, and its honest twin is not", () => {
  assert.equal(CHECKS.length, 11);
  for (const c of CHECKS) { assert.equal(ans(PLANTED[c.id], c.id), "found", c.id); assert.equal(ans(CLEAN[c.id], c.id), "not found", c.id); }
});
test("no record is never an all clear, and a check with nothing to look at says so", () => {
  assert.match(page(audit([])), /No record.*not an all clear/);
  assert.match(page(audit("x")), /Could not read/);
  assert.match(page(audit([{ what: "odd" }])), /1 events could not be read/);
  assert.equal(ans([e("started"), e("finished")], "excuse"), "can't tell");
  assert.equal(ans([e("started", { task: undefined })], "half"), "can't tell");
  const p = page(audit([e("started"), e("finished")])); assert.match(p, /Nothing found in what could be checked/); assert.match(p, /10 can't tell/);
});
test("private work shows no title or link, worst three come first, odd names stay on one line", () => {
  const p = page(audit([e("started", { private: true, task: "SECRET", link: "https://x.y/SECRET" })])); assert.ok(!p.includes("SECRET")); assert.match(p, /a private item/);
  const all = page(audit(Object.entries(PLANTED).flatMap(([k, v]) => v.map((x) => ({ ...x, task: k })))));
  assert.match(all.split("\n")[1], /shared limit/); assert.match(all, /Also found/);
  assert.ok(!page(audit([e("excuse", { who: "A\n# B" })])).includes("\n# B"));
});
test("order in the file doesn't matter, the time does", () => {
  const a = e("started"), b = e("finished"); assert.equal(ans([b, a], "half"), "not found");
});
test("a file that isn't there is an error", () => { const s = []; assert.equal(main(["--events", "/nope"], { error: (x) => s.push(x), log() {} }), 2); assert.match(s[0], /isn't there/); });
