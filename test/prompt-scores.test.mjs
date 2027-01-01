// Runway 269, part 3: each prompt Harbor sends to a model is listed with its score; a worse prompt turns the check red.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../src/rubric.ts";
import { SHEET } from "../src/prompt-score.ts";
import { assess, main, promptText, PROMPTS } from "../scripts/prompt-scores.mjs";

const P = [{ name: "demo", file: "p.txt", start: "START", end: "END" }];
const dir = mkdtempSync(join(tmpdir(), "pscores-"));
const put = (text) => writeFileSync(join(dir, "p.txt"), text);
const TEXT = "xx START say the outcome, name the limits END yy";
const fp = (t) => sha256(t.slice(t.indexOf("START"), t.indexOf("END")));
/** Answers worth `total` points: 2s first, then 1s with a reason, then 0s with a reason. */
function answers(total) {
  const out = {};
  let left = total;
  for (const q of SHEET) {
    const pts = Math.min(2, left);
    left -= pts;
    out[q.id] = pts === 2 ? { points: 2 } : { points: pts, reason: "a reason" };
  }
  return out;
}
const scored = (total, extra = {}) => ({ prompts: [{ name: "demo", fingerprint: fp(TEXT), score: total, grader: "Claude", writer: "Gemini", date: 1, answers: answers(total), ...extra }] });
const run = (saved) => assess(saved, P, dir);

test("one changed word: changed since scored; put back: scored", () => {
  put(TEXT);
  assert.equal(run(scored(18)).rows[0].state, "scored");
  put(TEXT.replace("outcome", "result"));
  const r = run(scored(18));
  assert.equal(r.rows[0].state, "changed since scored");
  assert.equal(r.rows[0].score, null);
  assert.deepEqual(r.errors, []);
  put(TEXT);
  assert.equal(run(scored(18)).rows[0].state, "scored");
  assert.deepEqual(run(scored(18)).errors, []);
});

test("text around the prompt does not change its fingerprint", () => {
  put("other " + TEXT + " more");
  assert.equal(run(scored(18)).rows[0].state, "scored");
});

test("a score of 13 fails; 14 passes", () => {
  put(TEXT);
  assert.match(run(scored(13)).errors.join(), /13 is below 14/);
  assert.deepEqual(run(scored(14)).errors, []);
});

test("a score under the last saved score fails; equal passes", () => {
  put(TEXT);
  assert.match(run(scored(15, { lastScore: 17 })).errors.join(), /lower than the saved score of 17/);
  assert.deepEqual(run(scored(17, { lastScore: 17 })).errors, []);
});

test("not scored is a line, not a failure, and is never 0", () => {
  put(TEXT);
  const r = run({ prompts: [] });
  assert.equal(r.rows[0].state, "not scored");
  assert.equal(r.rows[0].score, null);
  assert.deepEqual(r.errors, []);
});

test("a score that its answers do not add up to, or with an invented or same grader, fails", () => {
  put(TEXT);
  assert.match(run(scored(18, { answers: answers(16) })).errors.join(), /answers add up to 16/);
  assert.match(run(scored(18, { grader: "Gemini" })).errors.join(), /grader may not be the writer/);
  assert.match(run(scored(18, { grader: undefined })).errors.join(), /grader is not on record/);
  assert.match(run(scored(18, { fingerprint: undefined })).errors.join(), /without the fingerprint/);
});

test("could not read is not not-scored: missing file, missing anchor, odd save file", () => {
  put("nothing here");
  const r = run({ prompts: [] });
  assert.equal(r.rows[0].state, "could not read");
  assert.match(r.errors.join(), /could not be found/);
  assert.match(assess(null, P, dir).errors.join(), /could not be read/);
  assert.match(assess({ prompts: "x" }, P, dir).errors.join(), /could not be read/);
  assert.equal(promptText({ file: "missing.txt", start: "a", end: "b" }, dir), null);
});

test("names: unknown, twice, empty and odd characters", () => {
  put(TEXT);
  assert.match(run({ prompts: [{ name: "ghost" }] }).errors.join(), /not a prompt in the list/);
  assert.match(run({ prompts: [{ name: "demo" }, { name: " DEMO " }] }).errors.join(), /twice/);
  assert.match(run({ prompts: [{ name: "" }, null, 5] }).errors.join(), /has no name/);
  assert.equal(assess({ prompts: [] }, [{ ...P[0], name: "odd ñame 🚀" }], dir).rows[0].state, "not scored");
});

test("empty prompt text is a prompt, never a missing one", () => {
  put("START" + "END");
  assert.equal(run({ prompts: [] }).rows[0].state, "not scored");
});

test("the real list: every prompt is found in src/, and docs/prompt-scores.json passes", () => {
  for (const p of PROMPTS) assert.ok((promptText(p) ?? "").length > 50, `${p.name} found`);
  assert.equal(new Set(PROMPTS.map((p) => p.name)).size, PROMPTS.length);
  const out = [], err = [];
  const code = main(["--check"], { log: { log: (l) => out.push(l), error: (l) => err.push(l) } });
  assert.equal(code, 0, err.join("\n"));
  assert.equal(out.length, PROMPTS.length + 1);
  assert.ok(out.some((l) => l.startsWith("spec-writer: not scored")));
});

test("main: a bad file exits 2, a failing score exits 1", () => {
  put(TEXT);
  const f = join(dir, "s.json");
  const log = { log() {}, error() {} };
  assert.equal(main(["--check"], { root: dir, file: join(dir, "none.json"), log }), 2);
  writeFileSync(f, "{not json");
  assert.equal(main(["--check"], { root: dir, file: f, log }), 2);
  writeFileSync(f, JSON.stringify(scored(13)));
  // main reads the real PROMPTS, so here the names are unknown and the run fails too
  assert.equal(main(["--check"], { root: dir, file: f, log }), 1);
  assert.ok(readFileSync(f, "utf8").includes("13"));
});
