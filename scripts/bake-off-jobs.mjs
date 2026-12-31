#!/usr/bin/env node
// Bake-off jobs (runway 43, part 2, #618): ten jobs made from our own merged pull requests.
// Starts no agent and spends nothing. A person runs the agents (see docs/bake-off/README.md).
// The test run on old code happens only when asked for, never with --dry-run.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MIN_JOBS } from "./bake-off.mjs";

export const FIXED = Object.freeze({ timeLimitMs: 900000, machine: "standard-2", seed: 1 });
const SHA = /^[0-9a-f]{7,40}$/i;

function cleanId(v) {
  return typeof v === "string" ? v.replace(/[^\w.-]/g, "-").slice(0, 60) : "";
}

/**
 * Turn merged-PR records into jobs. A candidate is
 * `{ number, request, baseCommit, mergeCommit, testFiles, checkCommand, private? }`.
 * `check(candidate)` returns true (tests pass on old code), false (fail) or null (could not run).
 * Returns the first ten that fail on old code, in PR-number order, and why each other was left out.
 */
export function makeJobs(candidates, check, opts = {}) {
  const want = opts.count ?? MIN_JOBS;
  const leftOut = [];
  const jobs = [];
  if (!Array.isArray(candidates)) {
    return { status: "could not read", jobs, leftOut: [{ id: "all", reason: "candidates must be a list" }] };
  }
  if (candidates.length === 0) return { status: "nothing found", jobs, leftOut };
  const seen = new Set();
  const sorted = candidates
    .map((c, i) => ({ c, i }))
    .sort((x, y) => (Number(x.c?.number) || 0) - (Number(y.c?.number) || 0) || x.i - y.i);
  for (const { c, i } of sorted) {
    const id = c && typeof c === "object" ? `pr-${cleanId(String(c.number ?? ""))}` : `item-${i + 1}`;
    const out = (reason) => leftOut.push({ id, reason });
    if (!c || typeof c !== "object" || Array.isArray(c)) { out("could not read"); continue; }
    if (!/^\d+$/.test(String(c.number ?? ""))) { out("no pull request number"); continue; }
    if (c.private === true || c.visibility === "private") { out("private space or direct message"); continue; }
    if (typeof c.request !== "string" || !c.request.trim()) { out("order as written not on record"); continue; }
    if (typeof c.baseCommit !== "string" || !SHA.test(c.baseCommit.trim())) { out("commit before not on record"); continue; }
    if (!Array.isArray(c.testFiles) || c.testFiles.filter((f) => typeof f === "string" && f.trim()).length === 0) {
      out("no tests came with the fix");
      continue;
    }
    if (typeof c.checkCommand !== "string" || !c.checkCommand.trim()) { out("no test command"); continue; }
    if (seen.has(id)) { out("duplicate"); continue; }
    if (jobs.length >= want) { out(`not needed: ${want} jobs already chosen`); continue; }
    let r;
    try { r = check(c); } catch { r = null; }
    if (r === true) { out("tests already pass on the old code"); continue; }
    if (r !== false) { out("could not run the tests on the old code"); continue; }
    seen.add(id);
    jobs.push({
      id,
      request: c.request.trim(),
      commit: c.baseCommit.trim(),
      fixCommit: typeof c.mergeCommit === "string" ? c.mergeCommit.trim() : "",
      testFiles: c.testFiles.filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()).sort(),
      checkCommand: c.checkCommand.trim(),
      timeLimitMs: FIXED.timeLimitMs,
      machine: FIXED.machine,
      seed: FIXED.seed,
    });
  }
  return { status: jobs.length >= want ? "ok" : "short", jobs, leftOut };
}

/** What the agent may see: the order, the commit and the limits. Never tests, never the fix. */
export function agentView(job) {
  return { id: job.id, request: job.request, commit: job.commit, timeLimitMs: job.timeLimitMs, machine: job.machine, seed: job.seed };
}

/** What only the judge may see. Kept out of the agent's reach. */
export function judgeView(job) {
  return { id: job.id, commit: job.commit, fixCommit: job.fixCommit, testFiles: job.testFiles, checkCommand: job.checkCommand };
}

/** The config both result files must carry, so both sides are shown to be the same test. */
export function configFor(jobs) {
  const ids = jobs.map((j) => j.id).sort().join(",");
  let h = 5381;
  for (const ch of ids + jobs.map((j) => j.commit).sort().join(",")) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
  return { jobsId: h.toString(16), ...FIXED, checkCommand: jobs[0]?.checkCommand ?? null };
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

/** Run the new tests on the old code in a throwaway worktree. Runs only a command from our own job file. */
export function checkOnOldCode(repo) {
  return (c) => {
    const dir = join(repo, ".bake-off-tmp", `chk-${cleanId(String(c.number))}`);
    try {
      git(["worktree", "add", "--detach", dir, c.baseCommit], repo);
      if (c.mergeCommit) git(["checkout", c.mergeCommit, "--", ...c.testFiles], dir);
      try {
        execFileSync("sh", ["-c", c.checkCommand], { cwd: dir, stdio: "ignore", timeout: FIXED.timeLimitMs });
        return true;
      } catch (e) {
        return e && e.killed ? null : e && typeof e.status === "number" ? false : null;
      }
    } catch {
      return null;
    } finally {
      try { git(["worktree", "remove", "--force", dir], repo); } catch { /* already gone */ }
    }
  };
}

function main() {
  const argv = process.argv.slice(2);
  const dry = argv.includes("--dry-run");
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const input = val("--from");
  const outDir = val("--out");
  if (!input) {
    console.error("usage: node scripts/bake-off-jobs.mjs --from <merged-prs.json> [--out <folder>] [--dry-run]");
    process.exitCode = 1;
    return;
  }
  let cands;
  try { cands = JSON.parse(readFileSync(input, "utf8")); } catch { console.error("could not read candidates file"); process.exitCode = 1; return; }
  // Dry run: nothing is executed, so the old-code test result is "not run" and every job is listed as would-check.
  const r = dry ? makeJobs(cands, () => false) : makeJobs(cands, checkOnOldCode(resolve(".")));
  const log = (s) => process.stdout.write(s + "\n");
  log(`${dry ? "dry run (no tests run, nothing written): " : ""}${r.jobs.length} job(s) ${dry ? "would be checked" : "chosen"}; status ${r.status}`);
  for (const j of r.jobs) log(`  ${j.id} at ${j.commit.slice(0, 10)} limit ${j.timeLimitMs}ms machine ${j.machine}`);
  for (const l of r.leftOut) log(`  left out ${l.id}: ${l.reason}`);
  if (r.jobs.length < MIN_JOBS) log(`short: ${MIN_JOBS} jobs are needed; a bake-off with fewer gives no winner`);
  if (!dry && outDir) {
    mkdirSync(join(outDir, "agent"), { recursive: true });
    mkdirSync(join(outDir, "judge"), { recursive: true });
    for (const j of r.jobs) {
      writeFileSync(join(outDir, "agent", `${j.id}.json`), JSON.stringify(agentView(j), null, 2));
      writeFileSync(join(outDir, "judge", `${j.id}.json`), JSON.stringify(judgeView(j), null, 2));
    }
    writeFileSync(join(outDir, "config.json"), JSON.stringify(configFor(r.jobs), null, 2));
  }
  if (r.jobs.length < MIN_JOBS) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
