import test from "node:test";
import assert from "node:assert/strict";
import { checkWords, MAX_LINES, proven, readout } from "../src/delivery-words.ts";

const A = "a".repeat(40), B = "b".repeat(40), r = (kind: string, commit = A, at = 1) => ({ kind, commit, at });

test("the highest proven state, and an older commit proves nothing about the new one", () => {
  assert.equal(proven([r("tested here"), r("checks green")], A).state, "checks green");
  const p = proven([r("tested here", B), r("checks green", B)], A);
  assert.equal(p.state, "tested here");
  assert.match(p.ignored.join(), /another commit/);
  assert.equal(proven([r("checks green", A.slice(0, 7))], A).state, "checks green");
});
test("never above a gap, and the gap is named", () => {
  const p = proven([r("checks green"), r("deployed")], A);
  assert.deepEqual([p.state, p.gap], ["checks green", "merged"]);
  assert.equal(proven([r("checks green"), r("merged")], A).gap, null);
});
test("no receipt, no list and a receipt with no proof are different answers", () => {
  assert.equal(proven([]).status, "not on record");
  assert.equal(proven(null).status, "could not read");
  assert.equal(proven([{ kind: "merged", at: 1 }]).status, "not on record");
  assert.equal(proven([{ kind: "merged", commit: A, at: NaN }]).status, "not on record");
});
test("claims past the proof are found; plans, denials, quotes and code are not claims", () => {
  assert.deepEqual(checkWords("Shipped and it works.", "merged").claims.map((c) => c.word), ["shipped", "works"]);
  assert.equal(checkWords("Shipped.", "merged").honest, "merged, not deployed yet");
  for (const t of ["It is not merged yet.", "It will be live tonight.", "Once it's deployed, look.", "It isn't done.", "He said \"it's done\".", "> done", "`done` is a word", "```\nmerged\n```", "abandoned", "Ready to be merged."]) assert.equal(checkWords(t, "checks green").claims.length, 0, t);
  assert.equal(checkWords("Not deployed. It works now.", "merged").claims.length, 1);
  assert.equal(checkWords("Merged.", "merged").claims.length, 0);
  assert.equal(checkWords("Merged.", null).honest, "nothing is on record yet");
  assert.equal(checkWords(5, "merged").status, "could not read");
});
test("the read-out fits a phone, hides private titles and never calls an open pull request merged", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ title: `Thing ${i}`, receipts: [r("checks green")], next: "look" }));
  assert.ok(readout(many).split("\n").length <= MAX_LINES);
  assert.match(readout(many), /Made today \(30\)/);
  const p = readout([{ title: "SECRET", private: true, receipts: [r("merged")], side: "blocked", why: "SECRET", next: "SECRET" }]);
  assert.ok(!p.includes("SECRET"));
  assert.match(readout([{ title: "PR", receipts: [r("checks green")] }]), /not merged yet/);
  assert.equal(readout("x"), "Could not read the list.");
});
