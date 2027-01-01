#!/usr/bin/env node
// Find the routines that could be a plain script (runway 171, part 1, #424; rules moved to src/script-candidates.ts in part 2).
// Pure code: no network, no model. Writes no script and turns nothing off.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findCandidates, formatReport, MIN_RUNS, MIN_ALIKE_RATIO } from "../src/script-candidates.ts";

export { findCandidates, formatReport, MIN_RUNS, MIN_ALIKE_RATIO };

function parseArgs(argv) {
  const out = { file: null, out: null, days: 30 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") out.out = argv[++i] ?? null;
    else if (a === "--days") out.days = Number(argv[++i]);
    else if (!out.file) out.file = a;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error("usage: node scripts/script-candidates.mjs <runs.json> [--out <file>] [--days <n>]");
    process.exitCode = 1;
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(args.file, "utf8"));
  } catch {
    console.error("could not read runs file");
    process.exitCode = 1;
    return;
  }
  const runs = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.runs) ? parsed.runs : null;
  const report = findCandidates(runs, { windowDays: args.days });
  const text = formatReport(report);
  if (args.out) writeFileSync(args.out, text, "utf8");
  else process.stdout.write(text);
  if (report.status === "could not read") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
