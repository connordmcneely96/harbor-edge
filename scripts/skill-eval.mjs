#!/usr/bin/env node
// Skill check with held-out examples (runway 159, part 1, issue #350).
// Evaluates saved results of the same tasks done with and without a skill,
// using passK from ./pass-k.mjs. Calls no model and runs no skill.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { passK } from "./pass-k.mjs";

export const MIN_HELD_OUT = 5;
export const VERDICT_HELPS = "helps";
export const VERDICT_NO_DIFF = "no difference";
export const VERDICT_HARMS = "harms";
export const VERDICT_TOO_FEW = "too few";
export const VERDICT_NOT_VALID = "not valid";

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g;

function clean(s) {
  return String(s ?? "").replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
}

function normalizeForMatch(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(CONTROL_RE, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export const TRIGGERS_NOT_TRIED = "not tried";
export const TRIGGERS_TOO_FEW = "too few asks";
export const TRIGGERS_RIGHT = "starts when it should, quiet when it should not";
export const TRIGGERS_MISFIRES = "starts wrong";
export const MIN_TRIGGER_ASKS = 3;

/**
 * Did the skill start when it should and stay quiet when it should not?
 * `raw` is { shouldStart: [{id, started}], shouldNotStart: [{id, started}] }, saved by a person.
 * No asks at all is "not tried"; a list that cannot be read throws (it is never turned into "not tried" or "fine").
 */
export function evaluateTriggers(raw) {
  if (raw === undefined || raw === null) return { status: TRIGGERS_NOT_TRIED, shouldStart: 0, shouldNotStart: 0, missed: [], wrongStart: [] };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("triggers must be an object with shouldStart and shouldNotStart");
  const lists = {};
  const seen = new Set();
  for (const key of ["shouldStart", "shouldNotStart"]) {
    const list = raw[key] ?? [];
    if (!Array.isArray(list)) throw new Error(`triggers.${key} must be a list`);
    lists[key] = list.map((a) => {
      const id = clean(a?.id);
      if (!id) throw new Error(`triggers.${key}: an ask has no id`);
      if (seen.has(id)) throw new Error(`triggers: ask ${id} is listed twice`);
      seen.add(id);
      if (typeof a.started !== "boolean") throw new Error(`triggers: ask ${id} needs started true or false`);
      return { id, started: a.started };
    });
  }
  const a = lists.shouldStart;
  const b = lists.shouldNotStart;
  const missed = a.filter((x) => !x.started).map((x) => x.id);
  const wrongStart = b.filter((x) => x.started).map((x) => x.id);
  let status;
  if (a.length === 0 && b.length === 0) status = TRIGGERS_NOT_TRIED;
  else if (a.length < MIN_TRIGGER_ASKS || b.length < MIN_TRIGGER_ASKS) status = TRIGGERS_TOO_FEW;
  else if (missed.length || wrongStart.length) status = TRIGGERS_MISFIRES;
  else status = TRIGGERS_RIGHT;
  return { status, shouldStart: a.length, shouldNotStart: b.length, missed, wrongStart };
}

const FINGERPRINT_RE = /^[0-9a-f]{64}$/;

/** Who ran it, with which model, and for which version of the skill. Throws when any of the three is not on record. */
export function readRecord(data) {
  const fingerprint = String(data?.fingerprint ?? "").trim().toLowerCase();
  if (!FINGERPRINT_RE.test(fingerprint)) throw new Error("fingerprint must be the skill's 64-character fingerprint (scripts/skill-pins.mjs)");
  const ranBy = clean(data?.ranBy);
  const model = clean(data?.model);
  if (!ranBy) throw new Error("ranBy is not on record");
  if (!model) throw new Error("model is not on record");
  return { fingerprint, ranBy, model };
}

export function readSkillFiles(skillDir) {
  if (!skillDir || !existsSync(skillDir)) return [];
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        const buf = readFileSync(full);
        if (buf.includes(0)) continue;
        out.push({ path: relative(skillDir, full).replace(/\\/g, "/"), text: buf.toString("utf8") });
      }
    }
  };
  walk(skillDir);
  return out;
}

/** Check whether any held-out task text or id appears inside the skill's files. */
export function findHeldOutLeaks(heldOutTasks, skillFiles) {
  const leaks = [];
  if (!Array.isArray(skillFiles) || skillFiles.length === 0) return leaks;
  for (const task of heldOutTasks) {
    const needles = [];
    const promptNorm = normalizeForMatch(task.prompt ?? task.text ?? "");
    if (promptNorm.length >= 16) needles.push({ kind: "text", value: promptNorm });
    const idNorm = normalizeForMatch(task.id);
    if (idNorm.length >= 6 && !/^task[-_]?\d+$/.test(idNorm)) {
      needles.push({ kind: "id", value: idNorm });
    }
    if (needles.length === 0) continue;
    for (const file of skillFiles) {
      const hay = normalizeForMatch(file.text);
      const hit = needles.find((n) => hay.includes(n.value));
      if (hit) leaks.push({ taskId: clean(task.id), file: clean(file.path), matched: hit.kind });
    }
  }
  return leaks;
}

function normalizeTask(raw) {
  const setRaw = String(raw.set ?? raw.split ?? "practice").trim().toLowerCase().replace(/[\s_]+/g, "-");
  const isHeldOut = setRaw === "held-out" || setRaw === "heldout";
  // A misspelt set would quietly leave the verdict, so it stops here.
  if (!isHeldOut && setRaw !== "practice") throw new Error(`task ${clean(raw.id)}: unknown set "${clean(setRaw)}" (practice or held-out)`);
  const withoutRuns = Array.isArray(raw.withoutRuns)
    ? raw.withoutRuns
    : Array.isArray(raw.without)
      ? raw.without
      : Array.isArray(raw.baseline)
        ? raw.baseline
        : [];
  const withRuns = Array.isArray(raw.withRuns)
    ? raw.withRuns
    : Array.isArray(raw.with)
      ? raw.with
      : Array.isArray(raw.candidate)
        ? raw.candidate
        : [];
  return {
    id: String(raw.id ?? ""),
    set: isHeldOut ? "held-out" : "practice",
    prompt: raw.prompt ?? raw.text ?? "",
    withoutRuns,
    withRuns,
  };
}

/**
 * Evaluate saved skill comparison data using passK from ./pass-k.mjs.
 * Returns { verdict, k, heldOutTotal, practiceTotal, withoutPassed, withPassed, harmed, leaks, report }.
 */
export async function evaluateSkill(data, skillFiles = []) {
  const tasks = Array.isArray(data?.tasks) ? data.tasks.map(normalizeTask) : [];
  const seen = new Set();
  for (const t of tasks) {
    if (!t.id.trim()) throw new Error("a task has no id");
    if (seen.has(t.id)) throw new Error(`task ${clean(t.id)} is listed twice`);
    seen.add(t.id);
  }
  const allHeldOut = tasks.filter((t) => t.set === "held-out");
  // With a run missing on the "without" side there is nothing fair to compare with: counting it as a fail would flatter the skill.
  const longest = Math.max(1, Number.isInteger(data?.k) ? data.k : 1, ...allHeldOut.flatMap((t) => [t.withoutRuns.length, t.withRuns.length]));
  const noBaseline = allHeldOut.filter((t) => t.withoutRuns.filter((r) => r !== undefined && r !== null).length < longest);
  const heldOut = allHeldOut.filter((t) => !noBaseline.includes(t));
  const practice = tasks.filter((t) => t.set !== "held-out");

  // Every saved run counts, so a stated k never hides a later failed run.
  const k = longest;

  const leaks = findHeldOutLeaks(allHeldOut, skillFiles);
  const triggers = evaluateTriggers(data?.triggers);

  const cases = heldOut.map((t) => ({ id: t.id, input: t }));
  const report = await passK({
    candidates: {
      // A missing run (undefined) is not a pass.
      without: (task, ctx) => {
        const entry = task.withoutRuns[ctx.run - 1];
        return entry === undefined ? false : entry;
      },
      with: (task, ctx) => {
        const entry = task.withRuns[ctx.run - 1];
        return entry === undefined ? false : entry;
      },
    },
    cases,
    k,
  });

  const withoutMap = new Map(report.without.cases.map((c) => [c.id, c.passed]));
  const withMap = new Map(report.with.cases.map((c) => [c.id, c.passed]));

  // A held-out task that passed without the skill and failed with it is named.
  const harmed = [];
  for (const t of heldOut) {
    if (withoutMap.get(t.id) === true && withMap.get(t.id) === false) harmed.push(clean(t.id));
  }

  const withoutPassed = report.without.passedCases;
  const withPassed = report.with.passedCases;

  let verdict;
  if (leaks.length > 0) verdict = VERDICT_NOT_VALID;
  else if (heldOut.length < MIN_HELD_OUT) verdict = VERDICT_TOO_FEW;
  else if (withPassed > withoutPassed) verdict = VERDICT_HELPS;
  else if (withPassed < withoutPassed) verdict = VERDICT_HARMS;
  else verdict = VERDICT_NO_DIFF;

  return {
    verdict,
    k,
    heldOutTotal: heldOut.length,
    practiceTotal: practice.length,
    withoutPassed,
    withPassed,
    harmed,
    noBaseline: noBaseline.map((t) => clean(t.id)),
    leakChecked: Array.isArray(skillFiles) && skillFiles.length > 0,
    leaks,
    triggers,
    report,
  };
}

export function formatEvalSummary(res) {
  const lines = [
    `Verdict: ${res.verdict}`,
    `Held-out tasks: ${res.heldOutTotal} (practice ignored for verdict: ${res.practiceTotal})`,
    `Pass^${res.k} without skill: ${res.withoutPassed}/${res.heldOutTotal}`,
    `Pass^${res.k} with skill: ${res.withPassed}/${res.heldOutTotal}`,
  ];
  const t = res.triggers;
  lines.push(`Starts when it should: ${t.status} (${t.shouldStart} asks that should start it, ${t.shouldNotStart} that should not)`);
  if (t.missed.length) lines.push(`Did not start when it should: ${t.missed.join(", ")}`);
  if (t.wrongStart.length) lines.push(`Started when it should not: ${t.wrongStart.join(", ")}`);
  if (res.harmed.length > 0) {
    lines.push(`Harmed (passed without skill, failed with skill): ${res.harmed.join(", ")}`);
  }
  if (res.noBaseline.length > 0) lines.push(`Left out, a run without the skill is missing: ${res.noBaseline.join(", ")}`);
  if (!res.leakChecked) lines.push("Not checked: the skill's own files were not given, so a copied task would not be seen.");
  if (res.leaks.length > 0) {
    lines.push("Held-out task found in skill files:");
    for (const l of res.leaks) lines.push(`- ${l.taskId} in ${l.file} (${l.matched})`);
  }
  return lines.join("\n") + "\n";
}

/** Load results.json and optional skill files from a results folder. */
export function loadResultsFolder(folder, options = {}) {
  const dir = resolve(folder);
  const resultsPath = join(dir, "results.json");
  if (!existsSync(resultsPath)) throw new Error(`results.json not found in ${folder}`);
  const data = JSON.parse(readFileSync(resultsPath, "utf8"));
  const skillDir = data.skillDir
    ? resolve(dir, data.skillDir)
    : existsSync(join(dir, "skill"))
      ? join(dir, "skill")
      : existsSync(join(dir, "SKILL.md"))
        ? dir
        : null;
  const skillFiles = options.skillFiles ?? (skillDir ? readSkillFiles(skillDir) : []);
  return { data, skillFiles };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const folder = process.argv[2];
  if (!folder) {
    process.stderr.write("Usage: node scripts/skill-eval.mjs <results folder>\n");
    process.exit(1);
  }
  try {
    const { data, skillFiles } = loadResultsFolder(folder);
    const res = await evaluateSkill(data, skillFiles);
    process.stdout.write(formatEvalSummary(res));
    if (res.verdict === VERDICT_NOT_VALID) process.exit(2);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
