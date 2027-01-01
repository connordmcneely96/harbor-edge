#!/usr/bin/env node
// Plain customer page from one drill of what works with no signal (runway 312).
//   node scripts/offline-page.mjs <results.json> [--check page.md]
// Exit: 0 ok · 1 page does not match or a must-work thing failed · 2 could not read / not on record.
// Node built-ins only. No network, no model.
//
// Each result has one name per field:
//   action    the thing a person does, e.g. "open a waiting card"
//   expected  what should happen, in words
//   actual    what happened, in words; null when never tried
//   triedAt   ISO 8601 date or date-time when tried; null when never tried
//   passed    true if it worked, false if it did not; null when never tried
//   waits     true if it should wait until the signal is back; false if it must work with no signal.
// Times are compared with now in milliseconds since 1970 UTC. Older than 30 days is not tested lately.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DAY = 86_400_000;
const STALE = 30 * DAY;
const HEADINGS = [
  ["works", "Works"],
  ["waits", "Waits until the signal is back"],
  ["fails", "Does not work"],
  ["untried", "Not tested"],
  ["stale", "Not tested lately"],
];

const one = (s) => s.replace(/\s+/g, " ").trim(); // one line each, so a result can never make its own heading
function bad(field) {
  throw new Error(`${field} not on record`);
}

function classify(r, now) {
  if (!r || typeof r !== "object" || Array.isArray(r)) bad("result");
  if (typeof r.action !== "string" || r.action.trim() === "") bad("action");
  if (typeof r.expected !== "string" || r.expected.trim() === "") bad("expected");
  if (typeof r.waits !== "boolean") bad("waits");
  if (!Object.hasOwn(r, "triedAt")) bad("triedAt");
  if (r.triedAt === null) {
    if (r.actual !== null || r.passed !== null) bad("triedAt");
    return { action: one(r.action), expected: one(r.expected), actual: r.actual, triedAt: null, waits: r.waits, bucket: "untried" };
  }
  if (typeof r.triedAt !== "string" || r.triedAt.trim() === "") bad("triedAt");
  if (typeof r.actual !== "string" || r.actual.trim() === "") bad("actual");
  if (typeof r.passed !== "boolean") bad("passed");
  const at = Date.parse(r.triedAt);
  if (!Number.isFinite(at)) bad("triedAt");
  if (at > now) bad("triedAt");
  const bucket = !r.passed ? "fails" : now - at > STALE ? "stale" : r.waits ? "waits" : "works";
  return { action: one(r.action), expected: one(r.expected), actual: one(r.actual), triedAt: at, waits: r.waits, bucket }; // an old failure is still a failure until it is tried again
}

function build(results, now) {
  if (!Array.isArray(results)) bad("results");
  if (!Number.isFinite(now)) bad("now");
  const out = { works: [], waits: [], fails: [], untried: [], stale: [], failedMustWork: false };
  for (const raw of results) {
    const r = classify(raw, now);
    out[r.bucket].push(r);
    if (r.bucket === "fails" && !r.waits) out.failedMustWork = true;
  }
  return out;
}

const when = (ms) => new Date(ms).toISOString().slice(0, 10);

function entry(r) {
  if (r.bucket === "works" || r.bucket === "waits") return `- ${r.action} (tried ${when(r.triedAt)})`;
  if (r.bucket === "fails") return `- ${r.action}: ${r.actual} (expected: ${r.expected}; tried ${when(r.triedAt)})`;
  if (r.bucket === "untried") return `- ${r.action}: never tried`;
  return `- ${r.action}: last tried ${when(r.triedAt)}`;
}

export function page(results, now) {
  const b = build(results, now);
  const out = ["# What works with no signal", ""];
  if (results.length === 0) out.push("Nothing was tested.");
  else if (b.fails.length) out.push('Some things did not work. They are under "Does not work" below.');
  else out.push("What was tried with the signal off.");
  out.push("");
  for (const [key, title] of HEADINGS) {
    out.push(`## ${title}`);
    if (!b[key].length) out.push("None.");
    else for (const r of b[key]) out.push(entry(r));
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

function linesOf(text) {
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n").map((l) => l.trimEnd());
}

function diffLines(have, want) {
  const n = have.length, m = want.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = have[i] === want[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (have[i] === want[j]) { i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(`Page has: ${have[i++]}`);
    else out.push(`Results give: ${want[j++]}`);
  }
  while (i < n) out.push(`Page has: ${have[i++]}`);
  while (j < m) out.push(`Results give: ${want[j++]}`);
  return out;
}

export function compare(saved, results, now = Date.now()) {
  if (typeof saved !== "string") bad("saved page");
  const have = linesOf(saved);
  const want = linesOf(page(results, now));
  const lines = diffLines(have, want);
  return { matches: lines.length === 0, lines };
}

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(`Could not read ${file}: ${e.code ?? e.message}`);
  }
}

function readResults(file) {
  const text = readText(file);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Could not read ${file}: not valid JSON`);
  }
}

function parseArgs(argv) {
  let file = null, check = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") {
      if (i + 1 >= argv.length) throw new Error("Could not read check page: no file named");
      check = argv[++i];
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else if (file === null) file = a;
    else throw new Error("Too many files named");
  }
  if (!file) throw new Error("Could not read results: no file named");
  return { file, check };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  let code = 0;
  try {
    const { file, check } = parseArgs(process.argv.slice(2));
    const results = readResults(file);
    const now = Date.now();
    const fresh = page(results, now);
    const failed = build(results, now).failedMustWork;
    if (check === null) {
      process.stdout.write(fresh);
      code = failed ? 1 : 0;
    } else {
      const cmp = compare(readText(check), results, now);
      if (cmp.matches) process.stdout.write("The page matches the results.\n");
      else {
        process.stdout.write("The page does not match the results:\n");
        for (const line of cmp.lines) process.stdout.write(`${line}\n`);
      }
      if (failed) process.stdout.write("A must-work thing failed.\n");
      code = cmp.matches && !failed ? 0 : 1;
    }
  } catch (e) {
    process.stderr.write(`${e?.message ?? e}\n`);
    code = 2;
  }
  process.exitCode = code;
}
