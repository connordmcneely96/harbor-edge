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
    jobs: {},
    passedIds: [],
    failedIds: [],
    notRunIds: [],
    passedCount: 0,
    totalKnown: 0,
    cost: null,
    costPerPass: null,
    timeMs: null,
    tries: 0,
  };
}

/**
 * Summarize one setup's saved result file without ever exposing request text.
 * A missing or empty job run is marked "not run": neither a pass nor a fail.
 */
export function summarizeSetup(raw, fallbackLabel = "setup") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return emptySummary("could not read", cleanId(fallbackLabel));
  }
  const label = cleanId(raw.name ?? raw.model ?? raw.label ?? fallbackLabel, fallbackLabel);
  const runsMap = raw.runs && typeof raw.runs === "object" && !Array.isArray(raw.runs) ? raw.runs : null;
  if (!runsMap) return emptySummary("not on record", label);

  const jobs = {};
  const passedIds = [];
  const failedIds = [];
  const notRunIds = [];
  let tries = 0;
  for (const [rawId, val] of Object.entries(runsMap)) {
    const id = cleanId(rawId);
    if (Array.isArray(val)) {
      if (val.length === 0) {
        jobs[id] = "not run";
        notRunIds.push(id);
      } else {
        tries += val.length;
        if (val.some((x) => x === true)) {
          jobs[id] = "pass";
          passedIds.push(id);
        } else {
          jobs[id] = "fail";
          failedIds.push(id);
        }
      }
    } else if (val === true) {
      tries += 1;
      jobs[id] = "pass";
      passedIds.push(id);
    } else if (val === false) {
      tries += 1;
      jobs[id] = "fail";
      failedIds.push(id);
    } else {
      jobs[id] = "not run";
      notRunIds.push(id);
    }
  }
  passedIds.sort();
  failedIds.sort();
  notRunIds.sort();
  const cost = typeof raw.cost === "number" && Number.isFinite(raw.cost) && raw.cost >= 0 ? raw.cost : null;
  const costPerPass = cost !== null && passedIds.length > 0 ? cost / passedIds.length : null;
  const timeMs = typeof raw.timeMs === "number" && Number.isFinite(raw.timeMs) && raw.timeMs >= 0 ? raw.timeMs : null;
  return {
    status: Object.keys(jobs).length === 0 ? "nothing found" : "ok",
    label,
    jobs,
    passedIds,
    failedIds,
    notRunIds,
    passedCount: passedIds.length,
    totalKnown: passedIds.length + failedIds.length,
    cost,
    costPerPass,
    timeMs,
    tries,
  };
}

/**
 * Decide between setup A and setup B:
 * - "take B" only when B passes more and breaks none, OR passes the same for strictly less known cost.
 * - "can't tell" when equal passes have unknown cost, or either side is missing/unreadable.
 * - "stay with A" otherwise.
 */
export function decide(aRaw, bRaw) {
  const a = aRaw && typeof aRaw.passedIds === "object" ? aRaw : summarizeSetup(aRaw, "A");
  const b = bRaw && typeof bRaw.passedIds === "object" ? bRaw : summarizeSetup(bRaw, "B");
  const none = { gained: [], broken: [], notRun: [], decidingJobs: [] };
  if (a.status === "could not read" || b.status === "could not read") {
    return { verdict: "can't tell", reason: "could not read one or both result sets", ...none };
  }
  if (a.totalKnown === 0 || b.totalKnown === 0) {
    return { verdict: "can't tell", reason: "nothing found: a setup has no completed job runs", ...none };
  }

  const allIds = [...new Set([...Object.keys(a.jobs), ...Object.keys(b.jobs)])].sort();
  const gained = [];
  const broken = [];
  const notRun = [];
  for (const id of allIds) {
    const sa = a.jobs[id] ?? "not run";
    const sb = b.jobs[id] ?? "not run";
    if (sa === "not run" || sb === "not run") {
      notRun.push(id);
      continue;
    }
    if (sa === "fail" && sb === "pass") gained.push(id);
    if (sa === "pass" && sb === "fail") broken.push(id);
  }

  // Ten old jobs decide, not the two that happened to run on both sides.
  const compared = allIds.length - notRun.length;
  if (compared < MIN_JOBS && broken.length === 0) {
    return { verdict: "can't tell", reason: `only ${compared} job(s) ran on both sides; it takes ${MIN_JOBS}`, gained, broken, notRun, decidingJobs: [] };
  }
  if (gained.length > 0 && broken.length === 0) {
    return {
      verdict: "take B",
      reason: `B passed ${gained.length} more job(s) and broke none`,
      gained,
      broken,
      notRun,
      decidingJobs: [...gained],
    };
  }
  if (broken.length > 0) {
    return {
      verdict: "stay with A",
      reason: gained.length > 0 ? `B gained ${gained.length} but broke ${broken.length}` : `B broke ${broken.length} job(s) that A passed`,
      gained,
      broken,
      notRun,
      decidingJobs: [...broken, ...gained],
    };
  }
  // Same passes on comparable jobs: compare cost. A bill for other jobs is not comparable.
  if (notRun.length > 0) {
    return { verdict: "can't tell", reason: "equal passes, but the two did not run the same jobs, so their costs can't be compared", gained, broken, notRun, decidingJobs: [] };
  }
  if (a.cost === null || b.cost === null) {
    return { verdict: "can't tell", reason: "equal passes but cost is not on record", gained, broken, notRun, decidingJobs: [] };
  }
  if (b.cost < a.cost) {
    return {
      verdict: "take B",
      reason: `same passes for less money ($${b.cost.toFixed(2)} vs $${a.cost.toFixed(2)})`,
      gained,
      broken,
      notRun,
      decidingJobs: [],
    };
  }
  return {
    verdict: "stay with A",
    reason: `same passes and B is not cheaper ($${b.cost.toFixed(2)} vs $${a.cost.toFixed(2)})`,
    gained,
    broken,
    notRun,
    decidingJobs: [],
  };
}

const fmtMoney = (v) => (v === null ? "not on record" : `$${v.toFixed(2)}`);
const fmtTime = (v) => (v === null ? "not on record" : `${Math.round(v / 1000)}s`);
const list = (xs) => (xs.length ? xs.join(", ") : "none");

/** Format a bake-off report naming jobs strictly by ID (never request text). */
export function formatReport(a, b, decision) {
  const row = (s) =>
    `| ${s.label} | ${s.passedCount}/${s.totalKnown} | ${fmtMoney(s.cost)} | ${fmtMoney(s.costPerPass)} | ${fmtTime(s.timeMs)} | ${s.tries} |`;
  const lines = [
    `Decision: ${decision.verdict}`,
    `Reason: ${decision.reason}`,
    "",
    "| Setup | Jobs passed | Cost | Cost/pass | Time | Tries |",
    "|---|---:|---:|---:|---:|---:|",
    row(a),
    row(b),
    "",
    `Deciding jobs: ${list(decision.decidingJobs)}`,
    `Gained by B: ${list(decision.gained)}`,
    `Broken by B: ${list(decision.broken)}`,
    `Not run (excluded): ${list(decision.notRun)}`,
  ];
  return lines.join("\n") + "\n";
}

function main() {
  const argv = process.argv.slice(2);
  let outFile = null;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") outFile = argv[++i] ?? null;
    else positional.push(argv[i]);
  }
  const [fileA, fileB] = positional;
  if (!fileA || !fileB) {
    console.error("usage: node scripts/bake-off.mjs <results A> <results B> [--out <file>]");
    process.exitCode = 1;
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
