import test from "node:test";
import assert from "node:assert/strict";
import { MAX_RESUMES, mustAsk, nextMove, readFirstLine, round } from "../src/verdict-line.ts";

const rv = (by: string, text: unknown, n = 1) => ({ by, text, round: n });
test("the exact word on the first line, and nothing else", () => {
  assert.deepEqual(readFirstLine("VERDICT: PASS\nrest", "review"), { status: "verdict", word: "PASS" });
  assert.deepEqual(readFirstLine("PASS\r\nrest", "review"), { status: "verdict", word: "PASS" });
  for (const t of ["PASS, but one problem", "pass", "\nPASS", "", "I say PASS", "READY", "VERDICT: PASS CHANGES"]) assert.equal(readFirstLine(t, "review").status, "not a verdict", t);
  assert.equal(readFirstLine(undefined, "review").status, "not there");
  assert.equal(readFirstLine(7, "review").status, "could not read");
});
test("waits for all; a late review from round 1 doesn't count in round 2; an empty file is not a pass", () => {
  const want = ["code", "ui"];
  assert.deepEqual(round([rv("code", "PASS")], want, 1).missing, ["ui"]);
  assert.equal(round([rv("code", "PASS"), rv("ui", "PASS")], want, 1).status, "pass");
  assert.equal(round([rv("code", "PASS", 2), rv("ui", "PASS", 1)], want, 2).status, "waiting");
  assert.equal(round([rv("code", "PASS"), rv("ui", "")], want, 1).status, "a person looks");
  assert.equal(round([], [], 1).status, "a person looks");
  assert.equal(nextMove(round([rv("code", "CHANGES")], want, 1), 0).to, "wait");
});
test("back to the same builder twice, then a person with what is open", () => {
  const r = round([rv("code", "CHANGES"), rv("ui", "PASS")], ["code", "ui"], 1);
  assert.deepEqual(nextMove(r, 0), { to: "same builder", resume: 1, from: ["code"] });
  const last = nextMove(r, MAX_RESUMES);
  assert.ok(last.to === "a person" && last.open.includes("code"));
  assert.equal(nextMove(r, NaN).to, "a person");
});
test("some files always ask, by whole words, and say which file", () => {
  const all = round([rv("a", "PASS")], ["a"], 1);
  const ask = mustAsk(["package.json"], { added: { "package.json": ['    "left-pad": "^1.3.0",'] } });
  assert.equal(nextMove(all, 0, ask).to, "a person");
  assert.equal(nextMove(all, 0, mustAsk(["src/tide.ts"])).to, "a person may merge");
  assert.equal(mustAsk(["package.json"], { added: { "package.json": ['    "look": "node scripts/look.mjs",'] } }).ask, false);
  assert.equal(mustAsk(["package.json"]).ask, true);
  for (const f of ["src/delivery-words.ts", "src/author-names.ts", "src/live.ts", "test/auth.test.ts"]) assert.equal(mustAsk([f]).ask, false, f);
  for (const f of ["src/auth/index.ts", "db/migrations/001.sql", ".github/workflows/x.yml", "wrangler.toml", "src/mail-gate.ts", "src/billing.ts"]) assert.equal(mustAsk([f]).reasons[0]?.file, f, f);
  assert.equal(mustAsk(["src/a.ts"], { added: { "src/a.ts": ["CREATE TABLE x (id TEXT)"] } }).reasons[0]?.what, "database shape");
  assert.equal(mustAsk(null).ask, true);
});
