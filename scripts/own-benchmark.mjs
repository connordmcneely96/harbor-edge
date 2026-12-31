#!/usr/bin/env node
// Five real tasks to try every new model on (runway 169, part 1, #423).
// Calls no model and no network. Reuses passK from scripts/pass-k.mjs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { passK } from "./pass-k.mjs";

export const MIN_TASKS = 5;

function cleanText(v, fallback = "not on record") {
  if (typeof v !== "string") return fallback;
  const s = v
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮]/g, "")
    .replace(/\|/g, " ")
    .replace(/@/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

/** Validate a task list directly. */
export function validateTaskList(tasks) {
  if (!Array.isArray(tasks)) {
    return { ok: false, status: "could not read", errors: ["tasks must be a list"], tasks: [] };
  }
  const errors = [];
  const seenIds = new Set();
  const valid = [];
  for (const [i, t] of tasks.entries()) {
    if (!t || typeof t !== "object" || Array.isArray(t)) {
      errors.push(`task ${i + 1}: could not read`);
      continue;
    }
    const id = typeof t.id === "string" ? t.id.trim() : "";
    if (!id) {
      errors.push(`task ${i + 1}: missing id`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`duplicate task id: ${id}`);
      continue;
    }
    seenIds.add(id);
    const request = typeof t.request === "string" ? t.request.trim() : "";
    if (!request) errors.push(`task ${id}: missing request`);
    const checkCommand =
      typeof t.checkCommand === "string" ? t.checkCommand.trim() : typeof t.command === "string" ? t.command.trim() : "";
    if (!checkCommand) errors.push(`task ${id}: missing deciding command`);
    const timeLimitMs = t.timeLimitMs ?? t.timeLimit;
    if (typeof timeLimitMs !== "number" || !Number.isFinite(timeLimitMs) || timeLimitMs <= 0) {
      errors.push(`task ${id}: missing or invalid time limit`);
    }
    const startFiles = Array.isArray(t.startFiles) ? t.startFiles : Array.isArray(t.files) ? t.files : [];
    valid.push({ id, request, startFiles, checkCommand, timeLimitMs });
  }
  if (tasks.length < MIN_TASKS) {
    errors.push(`need at least ${MIN_TASKS} tasks; found ${tasks.length}`);
  }
  return {
    ok: errors.length === 0,
    status: tasks.length === 0 ? "nothing found" : errors.length === 0 ? "ok" : "refused",
    errors,
    tasks: valid,
  };
}

/** Check a folder of `.json` task files. Refuses missing deciding commands, duplicate IDs, or < 5 tasks. */
export function checkTasks(folder) {
  if (typeof folder !== "string" || !folder.trim()) {
    return { ok: false, status: "could not read", errors: ["folder path is empty"], tasks: [] };
  }
  if (!existsSync(folder)) {
    return { ok: false, status: "nothing found", errors: ["task folder does not exist"], tasks: [] };
  }
  let files;
  try {
    files = readdirSync(folder).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return { ok: false, status: "could not read", errors: ["could not read task folder"], tasks: [] };
  }
  if (files.length === 0) {
    return { ok: false, status: "nothing found", errors: [`need at least ${MIN_TASKS} tasks; found 0`], tasks: [] };
  }
  const tasks = [];
  const readErrors = [];
  for (const file of files) {
    try {
      tasks.push(JSON.parse(readFileSync(join(folder, file), "utf8")));
    } catch {
      readErrors.push(`could not read ${file}`);
    }
  }
  const checked = validateTaskList(tasks);
  const allErrors = [...readErrors, ...checked.errors];
  return {
    ok: allErrors.length === 0,
    status: allErrors.length === 0 ? "ok" : readErrors.length && !checked.tasks.length ? "could not read" : "refused",
    errors: allErrors,
    tasks: checked.tasks,
  };
}

/**
 * Score saved model results using passK from scripts/pass-k.mjs.
 * Each model entry: `{ model, cost, timeMs, runs: { [taskId]: boolean[] } }`.
 */
export async function scoreResults(results, taskIds, k = 1) {
  if (!Array.isArray(results) || results.length === 0) return { status: "nothing found", rows: [] };
  const ids =
    Array.isArray(taskIds) && taskIds.length > 0
      ? [...new Set(taskIds)]
      : [...new Set(results.flatMap((r) => (r && r.runs && typeof r.runs === "object" ? Object.keys(r.runs) : [])))];
  if (ids.length === 0) return { status: "not on record", rows: [] };

  const candidates = {};
  const meta = new Map();
  for (const entry of results) {
    if (!entry || typeof entry !== "object" || typeof entry.model !== "string" || !entry.model.trim()) continue;
    const model = cleanText(entry.model, "unknown");
    const runsByTask = entry.runs && typeof entry.runs === "object" ? entry.runs : {};
    meta.set(model, {
      cost: typeof entry.cost === "number" && Number.isFinite(entry.cost) && entry.cost >= 0 ? entry.cost : null,
      timeMs:
        typeof entry.timeMs === "number" && Number.isFinite(entry.timeMs) && entry.timeMs >= 0 ? entry.timeMs : null,
      runsByTask,
    });
    candidates[model] = (input, ctx) => {
      const list = runsByTask[input.id];
      if (!Array.isArray(list)) return false;
      return list[ctx.run - 1] === true;
    };
  }
  if (Object.keys(candidates).length === 0) return { status: "not on record", rows: [] };

  const cases = ids.map((id) => ({ id, input: { id } }));
  const report = await passK({ candidates, cases, k });
  const rawRows = Object.entries(report).map(([model, r]) => {
    const info = meta.get(model);
    const passedIds = r.cases.filter((c) => c.passed).map((c) => c.id);
    const anyRecorded = ids.some((id) => Array.isArray(info.runsByTask[id]) && info.runsByTask[id].length > 0);
    return {
      model,
      passedIds,
      passedCount: r.passedCases,
      total: r.total,
      missingIds: ids.filter((id) => !Array.isArray(info.runsByTask[id]) || info.runsByTask[id].length < k),
      notRun: !anyRecorded,
      cost: info.cost,
      timeMs: info.timeMs,
    };
  });
  return { status: "ok", rows: compareModels(rawRows) };
}

/** Label each model relative to the previous one: "better" only if gained > 0 and broken === 0. */
export function compareModels(rows) {
  return rows.map((row, idx) => {
    if (idx === 0) return { ...row, verdict: "baseline", change: "first model" };
    const prev = rows[idx - 1];
    if (row.notRun || prev.notRun) {
      return { ...row, verdict: "not run", change: row.notRun ? "not run" : "previous model not run" };
    }
    const prevSet = new Set(prev.passedIds);
    const curSet = new Set(row.passedIds);
    const gained = row.passedIds.filter((id) => !prevSet.has(id));
    const unknown = new Set(row.missingIds ?? []);
    const missing = prev.passedIds.filter((id) => unknown.has(id)); // passed before, not run now: not broken, and not fine either
    const broken = prev.passedIds.filter((id) => !curSet.has(id) && !unknown.has(id));
    if (gained.length > 0 && broken.length === 0 && missing.length === 0) {
      return { ...row, verdict: "better", change: `better (+${gained.join(", +")})` };
    }
    if (gained.length === 0 && broken.length === 0 && missing.length === 0) return { ...row, verdict: "same", change: "no change" };
    const parts = [];
    if (gained.length) parts.push(`gained: ${gained.join(", ")}`);
    if (broken.length) parts.push(`broken: ${broken.join(", ")}`);
    if (missing.length) parts.push(`not run: ${missing.join(", ")}`);
    return { ...row, verdict: broken.length || !missing.length ? "not better" : "can't tell", change: parts.join("; ") };
  });
}

export function formatTable(rows) {
  const lines = [
    "| Model | Tasks passed | Cost | Time | Changed since last |",
    "|---|---:|---:|---:|---|",
  ];
  for (const r of rows) {
    const passed = r.notRun ? "not run" : `${r.passedCount}/${r.total}${r.missingIds?.length ? ` (${r.missingIds.length} not run)` : ""}`;
    const cost = r.cost === null ? "not on record" : "$" + r.cost.toFixed(2);
    const time = r.timeMs === null ? "not on record" : `${Math.round(r.timeMs / 1000)}s`;
    lines.push(`| ${r.model} | ${passed} | ${cost} | ${time} | ${cleanText(r.change)} |`);
  }
  return lines.join("\n") + "\n";
}

function loadResultsFolder(folder) {
  const fail = (status) => ({ status, results: [], taskIds: [], k: 1 });
  if (!existsSync(folder)) return fail("nothing found");
  let files;
  try {
    files = readdirSync(folder).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return fail("could not read");
  }
  if (!files.length) return fail("nothing found");
  const results = [];
  let k = 1;
  for (const f of files) {
    try {
      const parsed = JSON.parse(readFileSync(join(folder, f), "utf8"));
      if (parsed && Array.isArray(parsed.results)) {
        results.push(...parsed.results);
        if (Number.isInteger(parsed.k) && parsed.k >= 1) k = parsed.k;
      } else if (parsed && typeof parsed.model === "string") {
        results.push(parsed);
      }
    } catch {
      return fail("could not read");
    }
  }
  const taskIds = [...new Set(results.flatMap((r) => (r?.runs ? Object.keys(r.runs) : [])))];
  return { status: "ok", results, taskIds, k };
}

function parseArgs(argv) {
  const out = { folder: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out.out = argv[++i] ?? null;
    else if (!out.folder) out.folder = argv[i];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.folder) {
    console.error("usage: node scripts/own-benchmark.mjs <results folder> [--out <file>]");
    process.exitCode = 1;
    return;
  }
  const loaded = loadResultsFolder(args.folder);
  if (loaded.status !== "ok") {
    console.error(loaded.status);
    process.exitCode = loaded.status === "nothing found" ? 0 : 1;
    return;
  }
  const scored = await scoreResults(loaded.results, loaded.taskIds, loaded.k);
  const text = scored.status === "ok" ? formatTable(scored.rows) : scored.status + "\n";
  if (args.out) writeFileSync(args.out, text, "utf8");
  else process.stdout.write(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
