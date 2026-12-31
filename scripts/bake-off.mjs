#!/usr/bin/env node
// Bake-off: ten old jobs, two set-ups, the tests decide (runway 43, part 1, #493).
// Pure code: no network, no model, starts nothing. Reuses scripts/own-benchmark.mjs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkTasks, validateTaskList } from "./own-benchmark.mjs";

export const MIN_JOBS = 10;

function cleanId(v, fallback = "unknown") {
  if (typeof v !== "string") return fallback;
  const s = v
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function commitOf(j) {
  if (typeof j.commit === "string" && j.commit.trim()) return j.commit.trim();
  if (typeof j.startCommit === "string" && j.startCommit.trim()) return j.startCommit.trim();
  return "";
}

/** Validate an array of bake-off jobs, reusing own-benchmark validation and enforcing >= 10 jobs. */
export function validateJobs(jobs) {
  const base = validateTaskList(jobs);
  const errors = [...base.errors];
  const safeJobs = [];
  if (Array.isArray(jobs)) {
    if (jobs.length < MIN_JOBS) {
      errors.push(`bake-off requires at least ${MIN_JOBS} jobs; found ${jobs.length}`);
    }
    for (const [i, j] of jobs.entries()) {
      if (!j || typeof j !== "object" || Array.isArray(j)) continue;
      const id = cleanId(j.id, `job-${i + 1}`);
      const commit = commitOf(j);
      if (!commit) errors.push(`job ${id}: missing starting commit`);
      // Never retain request text in bake-off summaries or reports.
      safeJobs.push({
        id,
        commit: commit || "not on record",
        checkCommand: typeof j.checkCommand === "string" ? j.checkCommand.trim() : "",
        timeLimitMs: j.timeLimitMs ?? j.timeLimit ?? null,
      });
    }
  }
  return {
    ok: errors.length === 0,
    status: !Array.isArray(jobs) ? "could not read" : jobs.length === 0 ? "nothing found" : errors.length === 0 ? "ok" : "refused",
    errors,
    jobs: safeJobs,
  };
}

/** Read and validate a folder of job JSON files using scripts/own-benchmark.mjs. */
export function readJobs(folder) {
  const checked = checkTasks(folder);
  if (checked.status === "could not read" || checked.status === "nothing found") {
    return { ok: false, status: checked.status, errors: checked.errors, jobs: [] };
  }
  const errors = [...checked.errors];
  if (checked.tasks.length < MIN_JOBS) {
    errors.push(`bake-off requires at least ${MIN_JOBS} jobs; found ${checked.tasks.length}`);
  }
  // own-benchmark does not keep the starting commit, so read it from the files by id.
  const commits = new Map();
  try {
    if (existsSync(folder)) {
      for (const f of readdirSync(folder).filter((n) => n.endsWith(".json"))) {
        try {
          const j = JSON.parse(readFileSync(join(folder, f), "utf8"));
          if (j && typeof j === "object" && typeof j.id === "string") commits.set(j.id.trim(), commitOf(j));
        } catch {
          // already reported by checkTasks
        }
      }
    }
  } catch {
    // already reported by checkTasks
  }
  const safeJobs = checked.tasks.map((t) => {
    const id = cleanId(t.id);
    const commit = commits.get(t.id) ?? "";
    if (!commit) errors.push(`job ${id}: missing starting commit`);
    return { id, commit: commit || "not on record", checkCommand: t.checkCommand, timeLimitMs: t.timeLimitMs };
  });
  return { ok: errors.length === 0, status: errors.length === 0 ? "ok" : "refused", errors, jobs: safeJobs };
}

function emptySummary(status, label) {
  return {
    status,
    label,
    model: null,
    setup: null,
    pairKnown: false,
    config: null,
    jobs: {},
    detail: {},
    passedIds: [],
    failedIds: [],
    notRunIds: [],
    noScoreIds: [],
    notCountedIds: [],
    unreadableIds: [],
    passedCount: 0,
    totalKnown: 0,
    cost: null,
    costPerPass: null,
    timeMs: null,
    tries: 0,
  };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const word = (v) => (typeof v === "string" && v.trim() ? cleanId(v, "") : "");

/** One run entry -> a state. A crash is "no score", never a fail and never 0. */
function runState(val, fileModel, fileSetup) {
  const none = { state: "not run", cost: null, timeMs: null, failure: null };
  if (Array.isArray(val)) {
    if (val.length === 0) return { ...none, tries: 0 };
    return { ...none, state: val.some((x) => x === true) ? "pass" : "fail", tries: val.length };
  }
  if (val === true) return { ...none, state: "pass", tries: 1 };
  if (val === false) return { ...none, state: "fail", tries: 1 };
  if (val === null || val === undefined) return { ...none, tries: 0 };
  if (typeof val !== "object") return { ...none, state: "unreadable", tries: 0 };
  // Object form: { result, model, setup, cost, timeMs, failure }.
  const m = word(val.model);
  const s = word(val.setup);
  if ((m && fileModel && m !== fileModel) || (s && fileSetup && s !== fileSetup)) {
    return { ...none, state: "not counted", tries: 0 };
  }
  const detail = { cost: num(val.cost), timeMs: num(val.timeMs), failure: word(val.failure) || null };
  switch (val.result) {
    case "pass": return { ...none, ...detail, state: "pass", tries: 1 };
    case "fail": return { ...none, ...detail, state: "fail", tries: 1 };
    case "crash": return { ...none, ...detail, state: "no score", tries: 1 };
    case "not run": return { ...none, tries: 0 };
    default: return { ...none, state: "unreadable", tries: 0 };
  }
}

/**
 * Summarize one setup's saved result file without ever exposing request text.
 * Each job lands in exactly one state: pass, fail, no score (crash), not run,
 * not counted (another model or set-up in the middle) or unreadable.
 * Only pass and fail are ever compared.
 */
export function summarizeSetup(raw, fallbackLabel = "setup") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return emptySummary("could not read", cleanId(fallbackLabel));
  }
  const model = word(raw.model);
  const setup = word(raw.setup);
  const label = model && setup ? `${model} + ${setup}` : cleanId(raw.name ?? raw.model ?? raw.label ?? fallbackLabel, fallbackLabel);
  const runsMap = raw.runs && typeof raw.runs === "object" && !Array.isArray(raw.runs) ? raw.runs : null;
  if (!runsMap) return { ...emptySummary("not on record", label), model: model || null, setup: setup || null };

  const jobs = {};
  const detail = {};
  const buckets = { pass: [], fail: [], "not run": [], "no score": [], "not counted": [], unreadable: [] };
  let tries = 0;
  for (const [rawId, val] of Object.entries(runsMap)) {
    const id = cleanId(rawId);
    const r = runState(val, model, setup);
    tries += r.tries;
    jobs[id] = r.state;
    detail[id] = { cost: r.cost, timeMs: r.timeMs, failure: r.failure };
    buckets[r.state].push(id);
  }
  for (const k of Object.keys(buckets)) buckets[k].sort();
  const passedIds = buckets.pass;
  const failedIds = buckets.fail;
  let cost = num(raw.cost);
  const counted = [...passedIds, ...failedIds];
  // Add up per-job bills only when every counted job has one; a missing bill is not 0.
  if (cost === null && counted.length > 0 && counted.every((id) => detail[id].cost !== null)) {
    cost = counted.reduce((t, id) => t + detail[id].cost, 0);
  }
  const costPerPass = cost !== null && passedIds.length > 0 ? cost / passedIds.length : null;
  const timeMs = num(raw.timeMs);
  const c = raw.config && typeof raw.config === "object" && !Array.isArray(raw.config) ? raw.config : null;
  return {
    status: Object.keys(jobs).length === 0 ? "nothing found" : "ok",
    label,
    model: model || null,
    setup: setup || null,
    pairKnown: Boolean(model) === Boolean(setup),
    config: c,
    jobs,
    detail,
    passedIds,
    failedIds,
    notRunIds: buckets["not run"],
    noScoreIds: buckets["no score"],
    notCountedIds: buckets["not counted"],
    unreadableIds: buckets.unreadable,
    passedCount: passedIds.length,
    totalKnown: passedIds.length + failedIds.length,
    cost,
    costPerPass,
    timeMs,
    tries,
  };
}

/** Same jobs, words, time limit, machine and test run on both sides, or nothing is compared. */
function configProblem(a, b) {
  if (!a.config && !b.config) return null;
  for (const key of CONFIG_KEYS) {
    const x = a.config?.[key];
    const y = b.config?.[key];
    if (x === undefined && y === undefined) continue;
    if (x === undefined || y === undefined) return `${key} is not on record for one side`;
    if (JSON.stringify(x) !== JSON.stringify(y)) return `${key} differs between the two sides`;
  }
  return null;
}
export const CONFIG_KEYS = Object.freeze(["jobsId", "timeLimitMs", "machine", "checkCommand", "seed"]);

/**
 * Decide between setup A and setup B:
 * - "take B" only when B passes more and breaks none, OR passes the same for strictly less known cost.
 * - "tie" when passes and cost are equal.
 * - "can't tell" when fewer than ten jobs ran on both sides, cost is unknown, or either side is missing/unreadable.
 * - "stay with A" otherwise.
 */
export function decide(aRaw, bRaw) {
  const a = aRaw && typeof aRaw.passedIds === "object" ? aRaw : summarizeSetup(aRaw, "A");
  const b = bRaw && typeof bRaw.passedIds === "object" ? bRaw : summarizeSetup(bRaw, "B");
  const none = { gained: [], broken: [], notRun: [], noScore: [], notCounted: [], decidingJobs: [] };
  if (a.status === "could not read" || b.status === "could not read") {
    return { verdict: "can't tell", reason: "could not read one or both result sets", ...none };
  }
  if (!a.pairKnown || !b.pairKnown) {
    return { verdict: "can't tell", reason: "a result must name both its model and its set-up", ...none };
  }
  const cfg = configProblem(a, b);
  if (cfg) return { verdict: "can't tell", reason: `not the same test: ${cfg}`, ...none };
  if (a.totalKnown === 0 || b.totalKnown === 0) {
    return { verdict: "can't tell", reason: "nothing found: a setup has no completed job runs", ...none };
  }

  const allIds = [...new Set([...Object.keys(a.jobs), ...Object.keys(b.jobs)])].sort();
  const gained = [];
  const broken = [];
  const notRun = [];
  const noScore = [];
  const notCounted = [];
  for (const id of allIds) {
    const sa = a.jobs[id] ?? "not run";
    const sb = b.jobs[id] ?? "not run";
    if ((sa !== "pass" && sa !== "fail") || (sb !== "pass" && sb !== "fail")) {
      notRun.push(id);
      if (sa === "no score" || sb === "no score") noScore.push(id);
      if (sa === "not counted" || sb === "not counted") notCounted.push(id);
      continue;
    }
    if (sa === "fail" && sb === "pass") gained.push(id);
    if (sa === "pass" && sb === "fail") broken.push(id);
  }
  const rest = { gained, broken, notRun, noScore, notCounted };

  // Ten old jobs decide, not the ones that happened to run on both sides. Fewer than ten: no winner.
  const compared = allIds.length - notRun.length;
  if (compared < MIN_JOBS) {
    return { verdict: "can't tell", reason: `only ${compared} job(s) ran on both sides; it takes ${MIN_JOBS}`, ...rest, decidingJobs: [] };
  }
  if (gained.length > 0 && broken.length === 0) {
    return { verdict: "take B", reason: `B passed ${gained.length} more job(s) and broke none`, ...rest, decidingJobs: [...gained] };
  }
  if (broken.length > 0) {
    return {
      verdict: "stay with A",
      reason: gained.length > 0 ? `B gained ${gained.length} but broke ${broken.length}` : `B broke ${broken.length} job(s) that A passed`,
      ...rest,
      decidingJobs: [...broken, ...gained],
    };
  }
  // Same passes on comparable jobs: compare cost. A bill for other jobs is not comparable.
  if (notRun.length > 0) {
    return { verdict: "can't tell", reason: "equal passes, but the two did not run the same jobs, so their costs can't be compared", ...rest, decidingJobs: [] };
  }
  if (a.cost === null || b.cost === null) {
    return { verdict: "can't tell", reason: "equal passes but cost is not on record", ...rest, decidingJobs: [] };
  }
  if (b.cost < a.cost) {
    return { verdict: "take B", reason: `same passes for less money ($${b.cost.toFixed(2)} vs $${a.cost.toFixed(2)})`, ...rest, decidingJobs: [] };
  }
  if (b.cost === a.cost) {
    return { verdict: "tie", reason: `same passes and the same cost ($${b.cost.toFixed(2)})`, ...rest, decidingJobs: [] };
  }
  return { verdict: "stay with A", reason: `same passes and B is not cheaper ($${b.cost.toFixed(2)} vs $${a.cost.toFixed(2)})`, ...rest, decidingJobs: [] };
}

const fmtMoney = (v) => (v === null || v === undefined ? "not on record" : `$${v.toFixed(2)}`);
const fmtTime = (v) => (v === null || v === undefined ? "not on record" : `${Math.round(v / 1000)}s`);
const list = (xs) => (xs && xs.length ? xs.join(", ") : "none");

/** Format a bake-off report naming jobs strictly by ID (never request text). */
export function formatReport(a, b, decision) {
  const row = (s) =>
    `| ${s.label} | ${s.passedCount}/${s.totalKnown} | ${fmtMoney(s.cost)} | ${fmtMoney(s.costPerPass)} | ${fmtTime(s.timeMs)} | ${s.tries} |`;
  const jobRows = (s) =>
    Object.keys(s.jobs)
      .sort()
      .map((id) => {
        const d = s.detail[id] ?? {};
        const st = s.jobs[id];
        // Cost shown only for a job that passed; a crash is "no score", not 0.
        const cost = st === "pass" ? fmtMoney(d.cost) : "-";
        const how = st === "fail" ? d.failure ?? "not on record" : st === "no score" ? "crashed: no score" : "-";
        return `| ${s.label} | ${id} | ${st} | ${cost} | ${fmtTime(d.timeMs)} | ${how} |`;
      });
  const lines = [
    `Decision: ${decision.verdict}`,
    `Reason: ${decision.reason}`,
    "",
    "| Setup | Jobs passed | Cost | Cost/pass | Time | Tries |",
    "|---|---:|---:|---:|---:|---:|",
    row(a),
    row(b),
    "",
    "| Setup | Job | Finished | Cost (passed) | Time | How it failed |",
    "|---|---|---|---:|---:|---|",
    ...jobRows(a),
    ...jobRows(b),
    "",
    `Deciding jobs: ${list(decision.decidingJobs)}`,
    `Gained by B: ${list(decision.gained)}`,
    `Broken by B: ${list(decision.broken)}`,
    `Not run (excluded): ${list(decision.notRun)}`,
    ...(a.config || b.config ? [] : ["Same limits on both sides: not on record. Neither file says its time limit, machine or test command."]),
    `No score (crashed, excluded): ${list(decision.noScore)}`,
    `Not counted (another model or set-up in the middle): ${list(decision.notCounted)}`,
  ];
  if (a.model && b.model && a.model !== b.model && a.setup !== b.setup) {
    lines.push("Note: model and set-up both changed. Change one part at a time to learn which one mattered.");
  }
  return lines.join("\n") + "\n";
}

function main() {
  const argv = process.argv.slice(2);
  let outFile = null;
  let dry = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") outFile = argv[++i] ?? null;
    else if (argv[i] === "--dry-run") dry = true;
    else positional.push(argv[i]);
  }
  const [fileA, fileB] = positional;
  if (!fileA || !fileB) {
    console.error("usage: node scripts/bake-off.mjs <results A> <results B> [--out <file>] [--dry-run]");
    process.exitCode = 1;
    return;
  }
  if (dry) {
    process.stdout.write(`dry run: would read ${fileA} and ${fileB}${outFile ? ` and write ${outFile}` : " and print the report"}. Nothing was read, run or written.\n`);
    return;
  }
  let rawA, rawB;
  try {
    rawA = JSON.parse(readFileSync(fileA, "utf8"));
    rawB = JSON.parse(readFileSync(fileB, "utf8"));
  } catch {
    console.error("could not read results file");
    process.exitCode = 1;
    return;
  }
  const a = summarizeSetup(rawA, "A");
  const b = summarizeSetup(rawB, "B");
  const text = formatReport(a, b, decide(a, b));
  if (outFile) writeFileSync(outFile, text, "utf8");
  else process.stdout.write(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
