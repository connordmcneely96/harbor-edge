#!/usr/bin/env node
// A fix counts only when its new test fails on the old code and passes on the new (runway 281, part 1)
//   node scripts/broken-first.mjs --base <commit> [--head HEAD] --test "node --test {files}" [--all "npm test"] [--timeout 120] [--deps node_modules] [--tests a.test.ts,b.test.ts]
// {files} becomes the new or changed test files, passed as separate arguments. No shell is used.
// It works in its own folder outside the repo and removes it afterwards, also when it fails. No network of its own, no model.
// It runs the tests of both commits, so use it only on code you would run anyway.
// Exit: 0 real fix · 1 refused · 3 a person looks once · 2 it could not be run.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const EXIT = { fix: 0, refused: 1, cant: 2, look: 3 };
export const LAST_LINES = 20;
const isTest = (p) => /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(p);

/** What counts as proof, by kind of change. */
export function proofFor(kind) {
  const P = { bug: "a test that fails on the old code and passes on the new", screen: "a picture before and one after, same screen and size", speed: "the same timing ten times before and ten times after", "tidy-up": "the old tests, unchanged, still passing" };
  return Object.hasOwn(P, kind) ? P[kind] : null;
}

/** "node --test {files}" to a list. Quotes keep spaces together. Nothing is expanded, so a file name can't become a command. */
export function words(cmd, files = []) {
  const out = []; for (const m of String(cmd ?? "").matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) { const w = m[1] ?? m[2] ?? m[3]; if (w === "{files}") out.push(...files.map((f) => (f.startsWith("-") ? `./${f}` : f))); else out.push(w); }
  return out;
}

const RED_FOR_ANOTHER = /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:module|package)|ENOENT|SyntaxError|does not provide an export named|ERR_UNKNOWN_FILE_EXTENSION|is not a function|is not defined|command not found/;
const REAL_FAIL = /AssertionError|ERR_ASSERTION|\bexpected\b[\s\S]{0,200}\b(?:actual|received|got)\b/i;
const lastLines = (s) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/\s+$/, "").split("\n").slice(-LAST_LINES);
const theLine = (s) => { const l = s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").split("\n").map((x) => x.trim()); return (l.find((x) => /AssertionError|\bError\b.*:|^not ok\b|^✖/.test(x)) ?? l.filter(Boolean).pop() ?? "it said nothing").slice(0, 300); };
/** How many tests really ran, by node's own summary. null when the output doesn't say. */
const ranCount = (s) => { const m = [...s.matchAll(/^(?:#|ℹ)\s+(pass|fail)\s+(\d+)\s*$/gm)]; return m.length ? m.reduce((n, x) => n + Number(x[2]), 0) : null; };

/** Runs one command with a time limit. The whole group is stopped, so nothing is left running. */
export function runOne(argv, cwd, timeoutMs) {
  return new Promise((done) => {
    let out = "", over = false, ended = false;
    const env = { ...process.env, CI: "1" }; delete env.NODE_TEST_CONTEXT; delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE;
    const p = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const kill = () => { try { process.kill(-p.pid, "SIGKILL"); } catch { /* it already ended */ } };
    const end = (r) => { if (!ended) { ended = true; clearTimeout(t); kill(); done({ ...r, out }); } };
    const t = setTimeout(() => { over = true; end({ state: "timed out" }); }, timeoutMs);
    const add = (b) => { out += b; if (out.length > 4_000_000) out = out.slice(-2_000_000); };
    p.stdout.on("data", add); p.stderr.on("data", add);
    p.on("error", (e) => end({ state: "could not run", why: e.code === "ENOENT" ? `there is no command "${argv[0]}"` : e.message }));
    p.on("exit", (code, sig) => setTimeout(() => { if (!over) end(code === null ? { state: "could not run", why: `it was stopped by ${sig}` } : { state: code === 0 ? "passed" : "failed", code }); }, 50));
  });
}

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0" } });
const ans = (exit, name, why, r) => ({ exit, name, why, line: r ? theLine(r.out) : "", last: r ? lastLines(r.out) : [] });

/** opts: { cwd, base, head, test, all, timeoutMs, deps, tests } */
export async function check(opts) {
  const { cwd = ".", base, head = "HEAD", test, all, timeoutMs = 120_000, deps, tests } = opts, cant = (why, r) => ans(EXIT.cant, "could not run", why, r);
  if (!words(test).length || !String(test).includes("{files}")) return cant("the test command is missing, or has no {files} in it");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return cant("the time limit isn't a number above zero");
  let root, b, h;
  try { root = git(cwd, "rev-parse", "--show-toplevel").trim(); } catch { return cant("this isn't a git repo"); }
  const id = (r) => { if (typeof r !== "string" || !r || r.startsWith("-")) throw new Error(); return git(root, "rev-parse", "--verify", "--quiet", `${r}^{commit}`).trim(); };
  try { b = id(base); } catch { return cant(`the old commit isn't there: ${base}`); } try { h = id(head); } catch { return cant(`the new commit isn't there: ${head}`); }
  const changed = git(root, "diff", "--no-ext-diff", "-z", "--name-only", "--no-renames", "--diff-filter=AM", b, h).split("\0").filter(Boolean);
  const files = tests?.length ? tests : changed.filter(isTest);
  if (!files.length) return ans(EXIT.refused, "no test", "the change has no new or changed test");
  const notThere = files.filter((f) => { try { git(root, "cat-file", "-e", `${h}:${f}`); return false; } catch { return true; } });
  if (notThere.length) return cant(`this test isn't in the new commit: ${notThere[0]}`);

  const home = mkdtempSync(join(tmpdir(), "broken-first-")), dirs = [];
  const tree = (name, commit) => { const d = join(home, name); dirs.push(d); git(root, "worktree", "add", "-q", "--detach", d, commit); if (deps) { const from = resolve(root, deps), to = join(d, deps); if (!existsSync(from)) throw new Error(`${deps} isn't there`); if (!existsSync(to)) { mkdirSync(dirname(to), { recursive: true }); symlinkSync(from, to); } } return d; };
  try {
    const neu = tree("new", h), old = tree("old", b);
    // The old code gets the new tests, and nothing else that is new: test helpers and sample data come along, code does not.
    for (const f of new Set([...files, ...changed.filter((x) => /(?:^|\/)(?:test|tests|__tests__)\//.test(x))])) { mkdirSync(dirname(join(old, f)), { recursive: true }); cpSync(join(neu, f), join(old, f)); }
    const cmd = words(test, files), before = await runOne(cmd, old, timeoutMs), after = before.state === "could not run" ? before : await runOne(cmd, neu, timeoutMs);
    if (after.state === "could not run") return cant(after.why, after);
    if (after.state === "timed out") return ans(EXIT.refused, "never ends", `the test was stopped after ${timeoutMs / 1000} seconds on the new code`, after);
    if (after.state === "failed") return ans(EXIT.refused, "still fails", "the test fails on the new code too", after);
    if (ranCount(after.out) === 0) return ans(EXIT.refused, "no test", "the command passed, but no test ran", after);
    if (before.state === "passed") return ans(EXIT.refused, "passes without your change", "the test also passes on the old code, so it proves nothing", before);
    if (before.state === "timed out") return ans(EXIT.look, "red for another reason", "on the old code the test never ended; a person looks once", before);
    if (!REAL_FAIL.test(before.out) || (RED_FOR_ANOTHER.test(before.out) && !/ERR_ASSERTION/.test(before.out))) return ans(EXIT.look, "red for another reason", "on the old code it fails because something is missing, not because of the bug; a person looks once", before);
    if (!all) return ans(EXIT.look, "neighbours not checked", "the fix is proved, but the whole suite was not run: give --all", before);
    const suite = await runOne(words(all), neu, timeoutMs * 5);
    if (suite.state === "could not run") return cant(suite.why, suite);
    if (suite.state === "timed out") return ans(EXIT.refused, "never ends", "the whole suite was stopped at its time limit", suite);
    if (suite.state === "failed") {
      const was = await runOne(words(all), tree("base", b), timeoutMs * 5);
      return was.state === "passed" ? ans(EXIT.refused, "broke another test", "the whole suite passed before this change and fails after it", suite) : ans(EXIT.look, "red before too", "the whole suite also fails on the old code, so it can't be told who broke it", suite);
    }
    return ans(EXIT.fix, "real fix", "the test fails on the old code, passes on the new, and the whole suite passes", before);
  } catch (e) { return cant(String(e?.stderr || e?.message).split("\n")[0].slice(0, 200)); }
  finally {
    for (const d of dirs) try { git(root, "worktree", "remove", "--force", d); } catch { /* removed below */ }
    rmSync(home, { recursive: true, force: true }); try { git(root, "worktree", "prune"); } catch { /* nothing left to prune */ }
  }
}

export async function main(argv, log = console, cwd = ".") {
  const o = {}, known = ["base", "head", "test", "all", "timeout", "deps", "tests", "proof"];
  for (let i = 0; i < argv.length; i += 2) { const k = argv[i].replace(/^--/, ""); if (!known.includes(k) || argv[i + 1] === undefined) { log.error(`Don't know ${argv[i]}, or it has no value.`); return EXIT.cant; } o[k] = argv[i + 1]; }
  if (o.proof) { const p = proofFor(o.proof); log.log(p ? `Proof for a ${o.proof}: ${p}.` : `No proof is set for "${o.proof}". Known: bug, screen, speed, tidy-up.`); return p ? 0 : EXIT.cant; }
  const r = await check({ cwd, base: o.base, head: o.head, test: o.test, all: o.all, deps: o.deps, tests: o.tests?.split(",").map((x) => x.trim()).filter(Boolean), timeoutMs: o.timeout === undefined ? undefined : Number(o.timeout) * 1000 });
  log.log(`${r.name}: ${r.why}.`);
  if (r.line) log.log(r.exit === EXIT.fix ? `On the old code: ${r.line}` : r.line);
  if (r.exit !== EXIT.fix && r.last.length) log.log(["", `Last ${r.last.length} lines:`, ...r.last].join("\n"));
  return r.exit;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
