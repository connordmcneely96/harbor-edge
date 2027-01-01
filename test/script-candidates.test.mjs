// #424 (runway 171, part 1): find the routines that could be a plain script.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findCandidates, formatReport } from "../scripts/script-candidates.mjs";

const makeRun = (id, routine, steps, extra = {}) => ({
  id,
  routine,
  steps,
  tools: ["fetch"],
  result: "ok",
  cost: 0.1,
  ...extra,
});

test("proof: nine alike and one different is a candidate and shows the different run", () => {
  const runs = [
    ...Array.from({ length: 9 }, (_, i) => makeRun(`r-${i + 1}`, "daily-digest", ["fetch", "parse", "post"])),
    makeRun("r-10", "daily-digest", ["fetch", "retry", "post"]),
  ];
  const report = findCandidates(runs);
  assert.equal(report.status, "ok");
  const r = report.routines[0];
  assert.equal(r.status, "candidate");
  assert.equal(r.matchingRuns, 9);
  assert.equal(r.runs, 10);
  assert.equal(r.ruleCheck, "looks rule-based");
  assert.equal(r.different.length, 1);
  assert.equal(r.different[0].id, "r-10");
  assert.match(formatReport(report), /r-10/);
});

test("proof: nine runs are too few", () => {
  const runs = Array.from({ length: 9 }, (_, i) => makeRun(`r-${i + 1}`, "short-job", ["a", "b"]));
  assert.equal(findCandidates(runs).routines[0].status, "too few");
});

test("proof: same steps in another order do not count as alike", () => {
  const runs = [
    ...Array.from({ length: 5 }, (_, i) => makeRun(`a-${i}`, "reorder", ["read", "write"])),
    ...Array.from({ length: 5 }, (_, i) => makeRun(`b-${i}`, "reorder", ["write", "read"])),
  ];
  const report = findCandidates(runs);
  assert.equal(report.routines[0].status, "not alike enough");
  assert.equal(report.routines[0].matchingRuns, 5);
});

test("proof: no cost on record is cost not known, never 0", () => {
  const runs = Array.from({ length: 10 }, (_, i) =>
    makeRun(`r-${i}`, "no-price", ["step1", "step2"], { cost: undefined }),
  );
  const report = findCandidates(runs);
  assert.equal(report.routines[0].costKnown, false);
  assert.equal(report.routines[0].costPerMonth, "cost not known");
  assert.equal(formatReport(report).includes("$0"), false);
});

test("break cases: empty input, bad input, and odd routine names", () => {
  assert.equal(findCandidates([]).status, "nothing found");
  assert.equal(findCandidates(null).status, "could not read");
  assert.equal(findCandidates([{ routine: "bad" }]).status, "not on record");
  const runs = Array.from({ length: 10 }, (_, i) => makeRun(`r-${i}`, "odd\nname‮", ["x"]));
  const report = findCandidates(runs);
  assert.doesNotMatch(report.routines[0].routine, /[\n‮]/);
});

test("review: runs nobody can read are counted, so ten good ones out of fifty are not 100% alike", () => {
  const runs = [...Array.from({ length: 10 }, () => ({ routine: "d", steps: ["a"] })), ...Array.from({ length: 40 }, () => ({ routine: "d" })), null];
  const rep = findCandidates(runs), r = rep.routines[0];
  assert.deepEqual([r.status, r.unreadableRuns, r.alikeText, rep.unreadableRuns], ["not alike enough", 40, "10/50 (20%)", 41]);
  assert.match(formatReport(rep), /40 that could not be read/);
});

// ---- runway 171, part 2 (#783) ----
import { DatabaseSync } from "node:sqlite";
import { candidatesText, scriptCandidatesIntent, findCandidates as find2 } from "../src/script-candidates.ts";
import { ensureWorkLog, readRunShapes, recordRun } from "../src/work-log.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const KEEP = 90 * 86400000;
const wrap = (d) => ({ exec(q, ...b) { const st = d.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...b) }; st.run(...b); return { toArray: () => [] }; } });
const ten = (routine, extra = {}) => Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, routine, steps: ["fetch", "post"], cost: 0.3, ...extra }));

test("proof: ten made-up runs, nine alike, is one candidate and names the odd one", () => {
  const runs = ten("digest"); runs[9] = { ...runs[9], steps: ["fetch", "retry", "post"] };
  const t = candidatesText(find2(runs));
  assert.match(t, /digest: 10 runs, alike 9\/10 \(90%\), tools not on record, \$3\.00\/month; different: r9/);
});

test("proof: nine runs say too few (9 of 10)", () => {
  assert.match(candidatesText(find2(ten("digest").slice(0, 9))), /too few runs to say: digest \(9 of 10\)/i);
});

test("proof: no steps on record is 'not on record', never 'none found'", () => {
  const t = candidatesText(find2(ten("digest").map(({ steps, ...r }) => r)));
  assert.match(t, /Not on record/); assert.doesNotMatch(t, /None found\./);
  assert.match(candidatesText(find2(ten("x").map(({ routine, ...r }) => r))), /Not on record: 10 run\(s\) have no routine name/);
});

test("three answers stay different: could not read, not on record, nothing found", () => {
  const a = candidatesText(find2("nope")), b = candidatesText(find2([])), c = candidatesText(find2([{ routine: "x" }]));
  assert.equal(new Set([a, b, c]).size, 3);
  assert.match(a, /Could not read/); assert.match(b, /Nothing found/); assert.match(c, /Not on record/);
});

test("at most seven are shown, and the rest are counted", () => {
  const runs = Array.from({ length: 9 }, (_, k) => ten("job" + k)).flat();
  const t = candidatesText(find2(runs));
  assert.equal(t.split("\n").filter((l) => l.startsWith("- ")).length, 7);
  assert.match(t, /and 2 more/);
});

test("a private Space's routine shows only to its owner and is not in the count for others", () => {
  const priv = ten("secret-job", { space: "sp1" }), pub = ten("open-job");
  const other = candidatesText(find2([...priv, ...pub], { reader: { space: "sp2" } }));
  assert.doesNotMatch(other, /secret-job/); assert.match(other, /open-job: 10 runs/);
  assert.doesNotMatch(candidatesText(find2([...priv.slice(0, 5), ...ten("mix").map((r) => ({ ...r, routine: "mix" }))], { reader: {} })), /secret/);
  assert.match(candidatesText(find2([...priv, ...pub], { reader: { space: "sp1" } })), /secret-job: 10 runs/);
  assert.match(candidatesText(find2(priv)), /Nothing found/); // no reader: nothing of it, not even a count
  const nine = find2([...ten("mix").slice(0, 5), ...ten("mix", { space: "sp1" }).slice(0, 5)], { reader: { space: "sp2" } });
  assert.equal(nine.routines[0].runs, 5);
});

test("odd names and empty steps do not break the text", () => {
  const t = candidatesText(find2(ten("a*b [x](http://e)\n@all‮")));
  assert.doesNotMatch(t, /[\[\]*@‮]/);
});

test("the intent is just the command", () => {
  for (const s of ["could be scripts", "Could be scripts.", "what could be scripts", "`could be a script`"]) assert.ok(scriptCandidatesIntent(s), s);
  for (const s of ["could be scripts for the weekend trip", "", "scripts"]) assert.ok(!scriptCandidatesIntent(s), s);
});

test("work log: runs give kinds and order only, twice read the same, private kept apart", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d);
  assert.equal(readRunShapes(sql, NOW).status, "nothing found"); // no table yet
  const run = (n, startedAt) => ({ repo: "o/r", number: n, agent: "claude", startedAt, updatedAt: startedAt + 5000, state: "done", steps: [{ done: true, text: "SECRET-WORDS one" }, { done: true, text: "two" }], note: "a note" });
  ensureWorkLog(sql);
  recordRun(sql, run(1, NOW - 90000), NOW); recordRun(sql, run(1, NOW - 90000), NOW); recordRun(sql, run(2, NOW - 50000), NOW);
  const s = readRunShapes(sql, NOW);
  assert.equal(s.status, "ok"); assert.equal(s.runs.length, 2);
  assert.deepEqual(s.runs[0].steps, ["plan", "plan", "result", "reason"]);
  assert.doesNotMatch(JSON.stringify(s), /SECRET-WORDS/);
  d.exec("UPDATE work_log SET private = 1, spaces = '[\"sp1\"]' WHERE task = 'o/r#2'");
  assert.deepEqual(readRunShapes(sql, NOW).runs.map((r) => r.space), [null, "sp1"]);
  d.exec("UPDATE work_log SET spaces = 'not json' WHERE task = 'o/r#2'");
  assert.equal(readRunShapes(sql, NOW).status, "could not read"); // unknown privacy is never shown
  assert.equal(readRunShapes({ exec() { throw new Error("x"); } }, NOW).status, "could not read");
});

test("work log runs have no routine name, so the answer is 'not on record', never a guess from titles", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d); ensureWorkLog(sql);
  for (let i = 0; i < 12; i++) recordRun(sql, { repo: "o/r", number: 100 + i, agent: "claude", startedAt: NOW - 1000 * (i + 1), updatedAt: NOW, state: "done", steps: [{ done: true, text: "a" }] }, NOW);
  const s = readRunShapes(sql, NOW);
  const t = candidatesText(find2(s.runs.map((r) => ({ id: r.id, steps: r.steps, space: r.space }))));
  assert.match(t, /Not on record: 12 run\(s\) have no routine name/);
});

// ---- runway 171, part 3: the routine behind a run ----
import { ROUTINES, recordRoutineRun } from "../src/work-log.ts";
const routineRun = (sql, routine, at, extra = {}) => recordRoutineRun(sql, { routine, startedAt: at, steps: ["command", "result"], ...extra }, NOW);
const view = (sql, reader) => { const s = readRunShapes(sql, NOW); return candidatesText(find2(s.runs.map((r) => ({ id: r.id, routine: r.routine, steps: r.steps, tools: r.tools, space: r.space })), { reader })); };

test("proof: ten daily intakes are listed with their count; a person's ask and old rows are not counted", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d); ensureWorkLog(sql);
  recordRun(sql, { repo: "o/r", number: 7, agent: "claude", startedAt: NOW - 99000, updatedAt: NOW, state: "done", steps: [{ done: true, text: "a" }] }, NOW); // an old-style row
  for (let i = 0; i < 10; i++) {
    assert.equal(routineRun(sql, "daily-intake", NOW - 100000 * (i + 1)), true);
    if (i === 4) assert.equal(routineRun(sql, null, NOW - 5), true); // a person's own ask in between
  }
  const t = view(sql);
  assert.match(t, /- daily-intake: 10 runs\. Only that it started and ended is on record/);
  assert.match(t, /Routines that could be a plain script/);
  const r = readRunShapes(sql, NOW).runs;
  assert.equal(r.filter((x) => x.routine === null).length, 2); // the old row and the ask: still no name
});

test("a name is kept only from the fixed list; odd names, a title or a model's words stay unnamed", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d);
  for (const [i, bad] of ["Daily intake", "daily-intake\n", "@everyone", "", 5, {}, undefined].entries()) routineRun(sql, bad, NOW - 1000 * (i + 1));
  assert.deepEqual(readRunShapes(sql, NOW).runs.map((r) => r.routine), Array(7).fill(null));
  assert.ok(ROUTINES.every((n) => /^[a-z-]+$/.test(n)));
});

test("tools: by fixed name only; not on record is not none", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d);
  routineRun(sql, "weekly-posts", NOW - 3000, { tools: ["github", "github", "rm -rf", "token abc"] });
  routineRun(sql, "weekly-posts", NOW - 2000, { tools: [] });
  routineRun(sql, "weekly-posts", NOW - 1000);
  assert.deepEqual(readRunShapes(sql, NOW).runs.map((r) => r.tools), [["github"], [], null]);
});

test("the same run twice counts once; a start in the future, or past the keep limit, is refused", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d);
  assert.equal(routineRun(sql, "daily-intake", NOW - 1000), true);
  assert.equal(routineRun(sql, "daily-intake", NOW - 1000), false);
  assert.equal(routineRun(sql, "daily-intake", NOW + 1), false);
  assert.equal(routineRun(sql, "daily-intake", NOW - KEEP - 1), false);
  assert.equal(routineRun(sql, "daily-intake", NOW - KEEP), true); // exactly at the limit is kept
  assert.equal(readRunShapes(sql, NOW).runs.length, 2);
  assert.equal(recordRoutineRun(sql, null, NOW), false);
  assert.equal(recordRoutineRun(sql, { routine: "daily-intake", startedAt: NOW - 1, steps: ["nope"] }, NOW), false);
  assert.equal(recordRoutineRun({ exec() { throw new Error("x"); } }, { routine: "daily-intake", startedAt: NOW - 1, steps: [] }, NOW), false);
});

test("a private Space's routine stays private; a damaged row is 'could not read', never empty", () => {
  const d = new DatabaseSync(":memory:"), sql = wrap(d);
  for (let i = 0; i < 10; i++) routineRun(sql, "daily-intake", NOW - 1000 * (i + 1), { space: "sp1" });
  assert.match(view(sql, { space: "sp1" }), /daily-intake: 10 runs/);
  assert.match(view(sql, { space: "sp2" }), /Nothing found|Not on record/);
  assert.doesNotMatch(view(sql, { space: null }), /daily-intake/);
  d.exec("UPDATE routine_runs SET steps = 'not json'");
  assert.equal(readRunShapes(sql, NOW).status, "could not read");
  assert.match(candidatesText(null), /Could not read/);
});
