// Runway 282 (part 1): tests for scripts/risk-label.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCard, classifyChanges } from "../scripts/risk-label.mjs";

test("a one-line change to risk-label.mjs itself is high", () => {
  const res = classifyChanges([{ path: "scripts/risk-label.mjs", added: 1, removed: 0 }]);
  assert.equal(res.status, "ok");
  assert.equal(res.label, "high");
  assert.ok(res.reasons.some((r) => r.file === "scripts/risk-label.mjs"));
});

test("a change to words only is low", () => {
  const res = classifyChanges([{ path: "docs/notes.md", added: 10, removed: 2 }]);
  assert.equal(res.status, "ok");
  assert.equal(res.label, "low");
});

test("plain code with no trigger is medium", () => {
  const res = classifyChanges([{ path: "src/foo.ts", added: 5, removed: 1 }]);
  assert.equal(res.label, "medium");
});

test("a renamed gate file is high under both names", () => {
  const res = classifyChanges([
    { oldPath: "scripts/check-embeds.mjs", path: "scripts/moved-thing.mjs", added: 0, removed: 0 },
  ]);
  assert.equal(res.label, "high");
  assert.ok(res.reasons.some((r) => r.file === "scripts/check-embeds.mjs"));
});

test("401 lines of plain text is high and says why; setup.sh lines are left out", () => {
  const res = classifyChanges([
    { path: "docs/big.md", added: 401, removed: 0 },
    { path: "setup.sh", added: 500, removed: 0 },
  ]);
  assert.equal(res.label, "high");
  assert.equal(res.countedLines, 401);
  assert.equal(res.setupShLinesLeftOut, 500);
  assert.ok(res.reasons.some((r) => /401 lines/.test(r.reason)));
});

test("removed test lines are high and missing undo marks card 'not ready'", () => {
  const res = classifyChanges([{ path: "test/foo.test.ts", added: 0, removed: 3 }]);
  assert.equal(res.label, "high");
  assert.ok(res.reasons.some((r) => /Lost 3 test line/.test(r.reason)));
  const card = buildCard({ why: "cleanup" }, res);
  assert.match(card, /Status: not ready/);
  assert.match(buildCard({ undo: "revert the PR" }, res), /Status: ready to sort/);
});

test("could not compare is never 'low'", () => {
  const res = classifyChanges(null);
  assert.equal(res.status, "could not compare");
  assert.equal(res.label, null);
  assert.notEqual(res.label, "low");
});

test("review: a copied setup.sh, an edited test line and a page about sign-in are not high", () => {
  const label = (...f) => classifyChanges(f.map(([path, added, removed]) => ({ path, added, removed }))).label;
  assert.equal(label(["src/map.ts", 9, 2], ["setup.sh", 9, 2], ["test/map.test.ts", 4, 1]), "medium");
  assert.equal(label(["setup.sh", 9, 2]), "high"); assert.equal(label(["docs/sign-in.md", 9, 2]), "low");
  assert.equal(label(["src/x-signin.ts", 9, 2]), "high"); assert.equal(label(["src/map.ts", 1, 1], ["test/map.test.ts", 1, 4]), "high");
});

test("a change to the risk rules in src/risk.ts is high (runway 282, part 2)", () => {
  const res = classifyChanges([{ path: "src/risk.ts", added: 1, removed: 0 }]);
  assert.equal(res.label, "high");
});
