import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judge, main, page, proofOk, readControls } from "../scripts/agent-baseline.mjs";

const raw = JSON.parse(readFileSync(new URL("../docs/agent-baseline.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-31T12:00:00Z"), two = [{ id: "A-1", outcome: "X", name: "one" }, { id: "A-2", outcome: "X", name: "two" }], q = [{ ask: "?", outcomes: ["X"] }];
const one = (a, root = ".") => judge([two[0]], { "A-1": a }, root, NOW).rows[0];
const met = (o = {}) => ({ state: "met", proof: "package.json", checkedAt: "2026-12-30", ...o });

test("the real list has 35 controls in six outcomes, each under one of the three questions", () => {
  const c = readControls(raw); assert.ok(!c.error, c.error);
  assert.equal(c.controls.length, 35); assert.equal(new Set(c.controls.map((x) => x.outcome)).size, 6); assert.equal(c.questions.length, 3);
  assert.match(raw.licence, /Apache-2\.0/);
});
test("an empty or doubled list is an error, not a clean page", () => {
  assert.match(readControls({ controls: [] }).error, /empty/);
  assert.match(readControls(null).error, /no list/);
  assert.match(readControls({ controls: [two[0], two[0]], questions: q }).error, /twice: A-1/);
  assert.match(readControls({ controls: two, questions: [] }).error, /no question/);
});
test("met needs a real file and line, or an https link, and is not older than 90 days", () => {
  assert.equal(one(met()).state, "met");
  assert.equal(one(met({ proof: "package.json:1" })).state, "met");
  for (const [o, why] of [[{ proof: "nope.ts" }, /isn't there/], [{ proof: "package.json:99999" }, /no line/], [{ proof: "../../etc/passwd" }, /outside|isn't there/], [{ proof: "src" }, /not a file/], [{ proof: "" }, /no proof/], [{ proof: "http://x.y" }, /https/], [{ checkedAt: "2026-10-01" }, /days ago/], [{ checkedAt: undefined }, /when/], [{ checkedAt: "2027-02-01" }, /later than today/], [{ state: "yes" }, /four/]]) {
    const r = one(met(o)); assert.equal(r.state, "not checked", JSON.stringify(o)); assert.match(r.why, why);
  }
  assert.equal(one({ state: "doesn't apply", checkedAt: "2026-12-30" }).state, "not checked");
});
test("a link out of the repo through a symlink is not proof", () => {
  const d = mkdtempSync(join(tmpdir(), "ab-")); mkdirSync(join(d, "r")); writeFileSync(join(d, "out.txt"), "x\n"); symlinkSync(join(d, "out.txt"), join(d, "r", "in.txt"));
  try { assert.match(proofOk("in.txt", join(d, "r")).why, /outside/); } finally { rmSync(d, { recursive: true, force: true }); }
});
test("not met comes first, then not checked; strays and unopened links are said", () => {
  const r = judge(two, { "A-2": { state: "not met", note: "no\n## fake" }, "Z-9": {} }, ".", NOW), t = page(r, q);
  assert.deepEqual(r.rows.map((x) => x.state), ["not met", "not checked"]);
  assert.match(t, /Z-9/); assert.ok(!/^## fake/m.test(t));
  assert.match(page(judge([two[0]], { "A-1": met({ proof: "https://x.y/z" }) }, ".", NOW), q), /not opened/);
  assert.match(judge(two, [], ".", NOW).error, /can't be read/);
});
test("the command: a missing answers file is not a page", () => {
  const said = [], log = { log: (x) => said.push(x), error: (x) => said.push(x) };
  assert.equal(main(["--answers", "/nope.json"], NOW, log), 2); assert.match(said.join(), /isn't there/);
  assert.equal(main([], NOW, log), 2);
});
