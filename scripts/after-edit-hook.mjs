#!/usr/bin/env node
// Runs the quick checks of scripts/after-edit.mjs for Claude Code (runway 128, part 2; .claude/settings.json).
//   node scripts/after-edit-hook.mjs edit   after one file was edited: can this file be read at all? (JSON, script syntax)
//   node scripts/after-edit-hook.mjs stop   before it says it is done: typecheck, and the tests that belong to the changed files
// While a change is half written the types are red, so those wait for "stop". One look per stop: it never keeps anyone in a loop.
// It reads and runs what is in this repo. It writes nothing, and uses no network and no model.
// Exit: 0 fine or nothing to check · 2 fix this now (the agent reads why) · 1 a check could not run (said, never "fine").
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXIT_COULD_NOT_RUN, EXIT_FIX_NOW, EXIT_OK, planChecks, run } from "./after-edit.mjs";
import { runOne } from "./broken-first.mjs";

/** Most test files run at one stop; more is the full suite's work. */
export const MAX_TESTS = 6;
const AT_EDIT = new Set(["json-parse", "syntax-js", "syntax-sh"]);
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

/** What isn't committed yet. Committed work is checked by the pull request. */
export function changedFiles(root) {
  const p = git(root, "status", "--porcelain=v1", "-z", "-uall", "--no-renames").split("\0").filter(Boolean);
  return p.map((l) => ({ path: l.slice(3), status: /D/.test(l.slice(0, 2)) ? "deleted" : "modified" }));
}

/** The checks for one moment, and what was left out. */
export function forMoment(plan, mode) {
  if (mode === "edit") return { ...plan, checks: plan.checks.filter((c) => AT_EDIT.has(c.kind)), left: 0 };
  const tests = plan.checks.filter((c) => c.kind === "test-file"), seen = new Set();
  const some = tests.filter((c) => !seen.has(c.file) && seen.add(c.file));
  return { ...plan, checks: [...plan.checks.filter((c) => c.kind !== "test-file"), ...some.slice(0, MAX_TESTS)], left: Math.max(0, some.length - MAX_TESTS) };
}

export async function main(mode, input, log = console, exec) {
  if (mode !== "edit" && mode !== "stop") { log.error('Say "edit" or "stop".'); return EXIT_COULD_NOT_RUN; }
  let e; try { e = JSON.parse(input); } catch { log.error("Quick check: could not read what was edited."); return EXIT_COULD_NOT_RUN; }
  if (mode === "stop" && e?.stop_hook_active) return EXIT_OK; // it was told once; it may stop
  let root, files, list;
  try {
    root = git(resolve(e?.cwd ?? "."), "rev-parse", "--show-toplevel").trim();
    if (mode === "edit") { const f = e?.tool_input?.file_path; if (typeof f !== "string" || !f) return EXIT_OK; files = [resolve(e?.cwd ?? root, f)]; } else files = changedFiles(root);
    list = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  } catch (x) { log.error(`Quick check: could not list the changed files (${String(x?.stderr || x?.message).split("\n")[0].slice(0, 160)}).`); return EXIT_COULD_NOT_RUN; }
  const plan = forMoment(planChecks(files, { root, files: list }), mode);
  if (!plan.checks.length) return EXIT_OK;
  if (mode === "stop" && plan.checks.some((c) => c.kind === "typecheck" || c.kind === "test-file") && !existsSync(join(root, "node_modules"))) { log.error("Quick check: not run, the packages aren't installed (npm ci)."); return EXIT_COULD_NOT_RUN; }
  const r = await run(plan, exec ?? (async (c) => {
    if (c.kind === "json-parse") { try { return { exitCode: 0, content: readFileSync(join(root, c.file), "utf8") }; } catch (x) { return { readError: x.message }; } }
    const o = await runOne([c.cmd, ...c.args], root, mode === "edit" ? 15_000 : 120_000);
    if (o.state === "timed out") return { error: new Error("it was stopped at its time limit") };
    if (o.state === "could not run") return { error: new Error(o.why) };
    return { exitCode: o.code, stdout: o.out.split("\n").slice(-20).join("\n") };
  }));
  if (r.exitCode === EXIT_OK) return EXIT_OK;
  const what = r.failedCheck ? `${r.failedCheck.kind} on ${r.file}` : "the check";
  log.error([r.exitCode === EXIT_FIX_NOW ? `Quick check failed: ${what}${r.line ? `, line ${r.line}` : ""}. Fix it before you go on.` : `Quick check could not run: ${what}.`, ...(r.output ?? [])].join("\n"));
  return r.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let s = ""; process.stdin.setEncoding("utf8"); for await (const c of process.stdin) { s += c; if (s.length > 5_000_000) break; }
  process.exitCode = await main(process.argv[2], s);
}
