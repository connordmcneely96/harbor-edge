#!/usr/bin/env node
// Find the routines that could be a plain script (runway 171, part 1, #424).
// Pure code: no network, no model. Writes no script and turns nothing off.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const MIN_RUNS = 10;
export const MIN_ALIKE_RATIO = 0.9;

function cleanName(v, fallback = "unknown") {
  if (typeof v !== "string") return fallback;
  const s = v
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function stepListOf(run) {
  if (!Array.isArray(run?.steps)) return null;
  return run.steps.map((s) => String(s ?? "").trim()).filter(Boolean);
}

function toolListOf(run) {
  if (!Array.isArray(run?.tools)) return [];
  return run.tools.map((t) => String(t ?? "").trim()).filter(Boolean);
}

function signatureOf(steps, tools) {
  // Exact order matters: different order produces a different key.
  return JSON.stringify({ steps, tools });
}

function readCost(run) {
  const c = run?.cost;
  if (typeof c === "number" && Number.isFinite(c) && c >= 0) return c;
  return null;
}

const keyOf = (v) => (typeof v === "string" ? v.trim() : JSON.stringify(v));

function ruleAssessment(matchingRuns) {
  const withResult = matchingRuns.filter(
    (r) => r.result !== undefined && r.result !== null && String(r.result).trim() !== "",
  );
  if (withResult.length === 0) return "can't tell";
  const byInput = new Map();
  let sawRepeatedInput = false;
  for (const r of withResult) {
    const resKey = keyOf(r.result);
    if (r.input !== undefined && r.input !== null) {
      const inKey = keyOf(r.input);
      if (byInput.has(inKey)) {
        sawRepeatedInput = true;
        if (byInput.get(inKey) !== resKey) return "can't tell";
      } else {
        byInput.set(inKey, resKey);
      }
    }
  }
  if (sawRepeatedInput) return "looks rule-based";
  const distinctResults = new Set(withResult.map((r) => keyOf(r.result)));
  if (distinctResults.size === 1) return "looks rule-based";
  return "can't tell";
}

function monthlyCostText(runs, windowDays) {
  const priced = runs.map(readCost).filter((c) => c !== null);
  if (priced.length === 0) return "cost not known";
  const sum = priced.reduce((a, b) => a + b, 0);
  const days =
    typeof windowDays === "number" && Number.isFinite(windowDays) && windowDays > 0 ? windowDays : 30;
  const projected = (sum / days) * 30;
  const suffix = priced.length < runs.length ? ` (${runs.length - priced.length} run(s) cost not known)` : "";
  return `$${projected.toFixed(2)}/month${suffix}`;
}

/** Analyze saved runs and identify routines that could become plain scripts. */
export function findCandidates(runs, opts = {}) {
  if (!Array.isArray(runs)) return { status: "could not read", routines: [] };
  if (runs.length === 0) return { status: "nothing found", routines: [] };
  const windowDays =
    opts && typeof opts.windowDays === "number" && Number.isFinite(opts.windowDays) && opts.windowDays > 0
      ? opts.windowDays
      : 30;
  const groups = new Map();
  const unreadable = new Map(); // runs of a routine whose steps are not there: counted, never left out in silence
  let lost = 0;
  for (const [i, raw] of runs.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { lost++; continue; }
    const routine = cleanName(raw.routine, "unknown");
    const steps = stepListOf(raw);
    if (!steps) { unreadable.set(routine, (unreadable.get(routine) ?? 0) + 1); continue; }
    const tools = toolListOf(raw);
    if (!groups.has(routine)) groups.set(routine, []);
    groups.get(routine).push({
      index: i,
      id: raw.id !== undefined ? cleanName(String(raw.id), `run-${i + 1}`) : `run-${i + 1}`,
      steps,
      tools,
      sig: signatureOf(steps, tools),
      result: raw.result,
      input: raw.input,
      cost: readCost(raw),
    });
  }
  if (groups.size === 0) return { status: "not on record", routines: [], unreadableRuns: lost + [...unreadable.values()].reduce((a, b) => a + b, 0) };

  const routines = [];
  for (const [routine, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const counts = new Map();
    for (const r of list) {
      if (!counts.has(r.sig)) counts.set(r.sig, []);
      counts.get(r.sig).push(r);
    }
    const sorted = [...counts.values()].sort((a, b) => b.length - a.length);
    const top = sorted[0];
    const unread = unreadable.get(routine) ?? 0;
    const ratio = top.length / (list.length + unread); // a run nobody can read is not a run that was alike
    const different = list.filter((r) => r.sig !== top[0].sig);
    const pricedRuns = list.filter((r) => r.cost !== null).length;
    let status;
    if (list.length < MIN_RUNS) status = "too few";
    else if (ratio >= MIN_ALIKE_RATIO) status = "candidate";
    else status = "not alike enough";
    routines.push({
      routine,
      status,
      runs: list.length,
      unreadableRuns: unread,
      matchingRuns: top.length,
      alikeRatio: ratio,
      alikeText: `${top.length}/${list.length + unread} (${Math.floor(ratio * 100)}%)`,
      costKnown: pricedRuns > 0,
      costPerMonth: monthlyCostText(list, windowDays),
      steps: top[0].steps,
      tools: top[0].tools,
      ruleCheck: ruleAssessment(top),
      different: different.map((d) => ({ id: d.id, steps: d.steps, tools: d.tools })),
    });
  }
  return { status: "ok", routines, unreadableRuns: lost + [...unreadable.values()].reduce((a, b) => a + b, 0) };
}

export function formatReport(report) {
  if (!report || report.status === "could not read") return "could not read\n";
  if (report.status === "nothing found") return "nothing found\n";
  if (report.status === "not on record") return "not on record\n";
  const lines = [];
  for (const r of report.routines) {
    lines.push(
      `${r.routine} [${r.status}]`,
      `  runs: ${r.runs}${r.unreadableRuns ? ` (and ${r.unreadableRuns} that could not be read)` : ""}, alike: ${r.alikeText}, cost: ${r.costPerMonth}, rule: ${r.ruleCheck}`,
      `  steps: ${r.steps.join(" -> ")}`,
    );
    if (r.different.length) {
      lines.push(
        `  different (${r.different.length}): ${r.different.map((d) => `${d.id} [${d.steps.join(" -> ")}]`).join("; ")}`,
      );
    } else {
      lines.push("  different: none");
    }
  }
  return lines.join("\n") + "\n";
}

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
