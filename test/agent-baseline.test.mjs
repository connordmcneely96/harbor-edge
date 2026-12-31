import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judge, main, page, proofOk, readControls } from "../scripts/agent-baseline.mjs";

const raw = JSON.parse(readFileSync(new URL("../docs/agent-baseline.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-31T12:00:00Z"), two = [{ id: "A-1", outcome: "X", name: "one" }, { id: "A-2", outcome: "X", name: "two" }], q = [{ ask: "?", outcomes: ["X"] }];
const one = (a, root = ".") => judge([two[0]], { "A-1": a }, root, NOW).rows[0];
const met = (o = {}) => ({ state: "met", proof: "package.json", calledBy: ["package.json:1"], checkedAt: "2026-12-30", ...o });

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

// ── runway 149, part 2: our own answers to the 35 controls ──
const ROOT = new URL("..", import.meta.url).pathname;
const answers = JSON.parse(readFileSync(new URL("../docs/agent-baseline-answers.json", import.meta.url), "utf8"));
// The date in the answers file, never today's: today's would turn the test red by itself when the answers age past 90 days.
const FILE_DAY = Object.values(answers).map((a) => String(a.checkedAt)).sort().at(-1);
const FILE_NOW = Date.parse(`${FILE_DAY}T12:00:00Z`);
/** Every proof and caller that is gone, each naming its control. */
const gone = (all, root = ROOT) => Object.entries(all).flatMap(([id, a]) => [["proof", a?.proof], ...(a?.calledBy ?? []).map((c) => ["caller", c])].filter(([, p]) => p !== undefined).flatMap(([k, p]) => { const r = proofOk(p, root); return r.ok ? [] : [`${id}: ${k} ${p}: ${r.why}`]; }));

test("all 35 controls have an answer, and no answer is for an unknown control", () => {
  const ids = raw.controls.map((c) => c.id);
  assert.deepEqual(ids.filter((i) => !Object.hasOwn(answers, i)), []);
  assert.deepEqual(Object.keys(answers).filter((k) => !ids.includes(k)), []);
});
test("every proof and caller still points at a real file and line, and a failure names the control", () => {
  assert.deepEqual(gone(answers), []);
  // The check can fail: a line that moved, a file that is gone, and a caller that is gone are each named.
  const bad = gone({ "AUT-05": { ...answers["AUT-05"], proof: "src/merge.ts:99999" }, "DIS-01": { ...answers["DIS-01"], proof: "src/nope.ts:1" }, "RES-04": { ...answers["RES-04"], calledBy: ["src/intake.ts:99999999"] } });
  assert.equal(bad.length, 3); assert.match(bad[0], /^AUT-05: proof src\/merge\.ts:99999: the file has no line/); assert.match(bad[1], /^DIS-01: .*isn't there/); assert.match(bad[2], /^RES-04: caller/);
});
test("each answer is checked on the file's own date and none of them turns into not checked", () => {
  const c = readControls(raw), r = judge(c.controls, answers, ROOT, FILE_NOW);
  assert.deepEqual(r.rows.filter((x) => x.state === "not checked").map((x) => `${x.id}: ${x.why}`), []);
  assert.deepEqual(r.strays, []);
  for (const [id, a] of Object.entries(answers)) { assert.equal(a.checkedAt, FILE_DAY, id); if (a.state === "met") assert.ok(a.calledBy?.length, `${id} is met but names nothing that calls it`); assert.ok(String(a.note).length > 20 && String(a.note).length <= 200, `${id} note length`); }
  // Strict answers must hold: "watching only" and built-but-unused are not met.
  for (const id of ["DIS-06", "AUT-02", "CON-03"]) assert.equal(answers[id].state, "not met", id);
});
test("a met answer with no caller, or a caller that is gone, is not met", () => {
  assert.equal(one(met({ calledBy: [] })).state, "not checked");
  assert.match(one(met({ calledBy: undefined })).why, /what calls it/);
  assert.match(one(met({ calledBy: ["package.json"] })).why, /not a file and line/);
  assert.match(one(met({ calledBy: ["nope.ts:1"] })).why, /not a file and line/);
});
test("the page is made again from the answers and matches docs/agent-baseline.md", () => {
  const d = mkdtempSync(join(tmpdir(), "ab-page-")), out = join(d, "page.md"), said = [];
  try {
    assert.equal(main(["--answers", join(ROOT, "docs/agent-baseline-answers.json"), "--root", ROOT, "--now", FILE_DAY, "--out", out], Date.now(), { log: (x) => said.push(x), error: (x) => said.push(x) }), 0, said.join());
    assert.equal(readFileSync(out, "utf8"), readFileSync(join(ROOT, "docs/agent-baseline.md"), "utf8"), "docs/agent-baseline.md is out of date: make it again with --now " + FILE_DAY);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
test("--now must be a real date", () => {
  const said = [], log = { log: (x) => said.push(x), error: (x) => said.push(x) };
  for (const bad of ["tomorrow", "2026-13-45x", "2026-02-30 ", ""]) { assert.equal(main(["--answers", join(ROOT, "docs/agent-baseline-answers.json"), "--now", bad], NOW, log), 2, bad); }
});
test("the three questions head the page with their counts, before any list", () => {
  const t = readFileSync(join(ROOT, "docs/agent-baseline.md"), "utf8"), top = t.slice(0, t.indexOf("\n## "));
  assert.match(top, /^# Agent safety controls\n\n35 controls: /);
  for (const ask of raw.questions.map((x) => x.ask)) assert.match(top, new RegExp(`- \\*\\*${ask.replace(/[?,]/g, "\\$&")}\\*\\* \\d+ not met, \\d+ not checked, \\d+ met, \\d+ doesn't apply`));
  const m = /(\d+) not met, (\d+) not checked, (\d+) met, (\d+) doesn't apply\./.exec(top); assert.equal(Number(m[1]) + Number(m[2]) + Number(m[3]) + Number(m[4]), 35);
});
test("the public files hold no secret, address, private repo name or way in", () => {
  const files = ["docs/agent-baseline.md", "docs/agent-baseline-answers.json"].map((f) => readFileSync(join(ROOT, f), "utf8"));
  const apex = (readFileSync(join(ROOT, "harbor.config.env"), "utf8").match(/^APEX_DOMAIN=\"?([^"\n]+)/m) ?? [])[1];
  for (const t of files) {
    assert.doesNotMatch(t, /\b(sk-|ghp_|github_pat_|xox[bp]-|AKIA)[A-Za-z0-9_-]{8,}/);
    assert.doesNotMatch(t, /[\w.+-]+@[\w-]+\.[\w.-]+/);
    assert.doesNotMatch(t, /\?key=|Bearer |password|token=/i);
    assert.doesNotMatch(t, /https?:\/\/(?!github\.com\/agentbaseline\/)/);
    if (apex) assert.ok(!t.includes(apex), "the page names Harbor's own domain");
  }
});

// A line that moved but is still some other code would pass "the line exists". So each place also names what must be on that line.
const ANCHORS = {
  ".github/workflows/ci.yml:29": "npm run typecheck", ".github/workflows/ci.yml:31": "npm test", ".github/workflows/ci.yml:33": "check-embeds", ".github/workflows/main-guard.yml:12": "Main guard",
  "scripts/planted-faults.mjs:1": "Planted-fault", "scripts/skills-gate.mjs:1": "node", "skills/registry.json:1": "{",
  "src/agent-records.ts:16": "interface AgentRecord", "src/agent-records.ts:40": "AGENT_RECORDS",
  "src/agent.ts:475": "mcpServers(", "src/agent.ts:479": "renderSkills", "src/agent.ts:732": "turnOff(", "src/agent.ts:788": "gateFor(", "src/agent.ts:818": "callTool(",
  "src/attempts.ts:15": "KEEP_MS", "src/breaker-use.ts:254": "function guarded", "src/budget-watch.ts:86": "function noteWatch", "src/cross-check.ts:339": "function onGreen", "src/guard.ts:29": "function findings",
  "src/intake.ts:777": "HARBOR_INTERNAL_KEY", "src/intake.ts:1462": "spendCheck(", "src/intake.ts:1487": "guarded(", "src/intake.ts:2651": "paused()", "src/intake.ts:2973": "AGENT_RECORDS", "src/intake.ts:3813": "crewOf(",
  "src/intake.ts:3881": "mayMerge(", "src/intake.ts:3956": "mayMerge(", "src/intake.ts:4286": "this.crossCheck(", "src/intake.ts:4370": "crossCheckSweep(", "src/intake.ts:6446": "AGENT_RECORDS", "src/intake.ts:6477": "crossCheckGreen(",
  "src/mcp.ts:160": "is off:", "src/merge.ts:11": "function mayMerge", "src/models.ts:16": "ROUTER_VERSION", "src/outbox.ts:73": "function logWrite", "src/receipt.ts:439": "function pullReceiptText",
  "src/roster-guard.ts:217": "function dailyUnplanned", "src/sandbox-policy.ts:97": "function checkBox", "src/seat-rights.ts:120": "function check", "src/seat-rights.ts:133": "SEAT_GATE",
  "src/tool-gate.ts:170": "function fingerprint", "src/tool-gate.ts:255": "function permissions", "src/tool-gate.ts:299": "function revoke", "src/tool-gate.ts:479": "gateFor",
  "src/tool-hook.ts:446": "function addRecord", "src/trace.ts:30": "function recordTrace", "src/trust.ts:496": "function failedCheck",
};
/** Places whose line no longer holds what it is meant to, each naming its control. A place with no anchor is a miss too. */
const drifted = (all, root = ROOT) => Object.entries(all).flatMap(([id, a]) => [a?.proof, ...(a?.calledBy ?? [])].filter((p) => typeof p === "string" && /:\d+$/.test(p)).flatMap((p) => {
  const [f, n] = [p.replace(/:\d+$/, ""), Number(p.replace(/^.*:/, ""))], want = ANCHORS[p];
  if (!want) return [`${id}: ${p} has no anchor in the test`];
  try { const row = readFileSync(join(root, f), "utf8").split("\n")[n - 1] ?? ""; return row.includes(want) ? [] : [`${id}: ${p} no longer holds "${want}"`]; } catch { return [`${id}: ${p} could not be read`]; }
}));
test("each proof line still holds the code it was chosen for, and a moved line names its control", () => {
  assert.deepEqual(drifted(answers), []);
  const bad = drifted({ "AUT-05": { proof: "src/merge.ts:12" }, "RES-02": { proof: "src/tool-gate.ts:299", calledBy: ["src/mcp.ts:161"] }, "DIS-01": { proof: "src/agent-records.ts:41" }, "X-1": { proof: "package.json:1" } });
  assert.equal(bad.length, 4); assert.match(bad[0], /^AUT-05: src\/merge\.ts:12 has no anchor/);
  assert.deepEqual(drifted({ "AUT-05": { proof: "src/merge.ts:11", calledBy: ["src/intake.ts:3956"] } }, ROOT), []);
  // the same anchor on the wrong line is what a real move looks like
  const moved = { ...ANCHORS }; ANCHORS["src/merge.ts:11"] = "something that moved away";
  try { assert.match(drifted({ "AUT-05": { proof: "src/merge.ts:11" } })[0], /^AUT-05: src\/merge\.ts:11 no longer holds/); } finally { ANCHORS["src/merge.ts:11"] = moved["src/merge.ts:11"]; }
});
