#!/usr/bin/env node
// Routine table (runway 88, part 1, issue #352).
// Lists every schedule in .github/workflows/ and every alarm or timer in src/
// with its runs per week, optional finding counts from --runs <json>, and any
// event alternative noted in a comment. Changes no schedule.
// Pure Node built-ins only: no network, no model.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const COULD_NOT_READ = "could not read";
export const NOT_ON_RECORD = "not on record";
export const HIGH_FREQUENCY_LIMIT = 168;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONTH_NAMES = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const DOW_NAMES = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
// No `g` flag: the regex is used with .test() and must hold no state.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/;
const CONTROL_ALL_RE = new RegExp(CONTROL_RE.source, "g");

/** Clean a name or text value for safe single-line Markdown table output. */
export function cleanCell(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(CONTROL_ALL_RE, " ")
    .replace(/\|/g, "\\|")
    .replace(/@/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseValue(raw, min, max, names) {
  if (raw === undefined || raw === null || raw === "") return null;
  const upper = String(raw).toUpperCase();
  if (names && Object.prototype.hasOwnProperty.call(names, upper)) return names[upper];
  if (!/^\d+$/.test(upper)) return null;
  const n = Number(upper);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

/**
 * Parse one 5-field cron field supporting *, lists (,), ranges (-), and steps (/).
 * Returns a sorted array of unique integers, or null if invalid.
 */
export function parseCronField(field, min, max, names, mapSevenToZero = false) {
  if (typeof field !== "string" || !field.trim()) return null;
  const parts = field.split(",");
  if (parts.some((p) => p === "")) return null;
  const values = new Set();
  for (const part of parts) {
    const slashParts = part.split("/");
    if (slashParts.length > 2) return null;
    const rangeExpr = slashParts[0];
    let step = 1;
    if (slashParts.length === 2) {
      if (!/^\d+$/.test(slashParts[1])) return null;
      step = Number(slashParts[1]);
      if (!Number.isSafeInteger(step) || step <= 0) return null;
    }
    let start;
    let end;
    if (rangeExpr === "*") {
      start = min;
      end = max;
    } else if (rangeExpr.includes("-")) {
      const bounds = rangeExpr.split("-");
      if (bounds.length !== 2) return null;
      start = parseValue(bounds[0], min, max, names);
      end = parseValue(bounds[1], min, max, names);
      if (start === null || end === null || start > end) return null;
    } else {
      const single = parseValue(rangeExpr, min, max, names);
      if (single === null) return null;
      start = single;
      end = slashParts.length === 2 ? max : single;
    }
    for (let v = start; v <= end; v += step) {
      values.add(mapSevenToZero && v === 7 ? 0 : v);
    }
  }
  if (values.size === 0) return null;
  return [...values].sort((a, b) => a - b);
}

/**
 * Compute average runs per week from a 5-field cron expression.
 * Returns a positive number (integer when exact), or null if the cron cannot be read.
 */
export function cronRunsPerWeek(expr) {
  if (typeof expr !== "string") return null;
  if (CONTROL_RE.test(expr)) return null;
  const trimmed = expr.trim();
  if (!trimmed) return null;
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return null;
  const [minRaw, hourRaw, domRaw, monRaw, dowRaw] = fields;
  const minutes = parseCronField(minRaw, 0, 59);
  const hours = parseCronField(hourRaw, 0, 23);
  const doms = parseCronField(domRaw, 1, 31);
  const months = parseCronField(monRaw, 1, 12, MONTH_NAMES);
  const dows = parseCronField(dowRaw, 0, 7, DOW_NAMES, true);
  if (!minutes || !hours || !doms || !months || !dows) return null;

  const perDay = minutes.length * hours.length;
  const domWild = domRaw === "*";
  const dowWild = dowRaw === "*";
  const monWild = monRaw === "*";
  if (domWild && dowWild && monWild) return perDay * 7;
  if (domWild && monWild && !dowWild) return perDay * dows.length;

  // Exact count over a full 4-year Gregorian cycle (2024 is a leap year).
  const domSet = new Set(doms);
  const monSet = new Set(months);
  const dowSet = new Set(dows);
  const startMs = Date.UTC(2024, 0, 1);
  const totalDays = 1461; // 366 + 365 + 365 + 365
  let matchingDays = 0;
  for (let i = 0; i < totalDays; i++) {
    const d = new Date(startMs + i * 86_400_000);
    if (!monSet.has(d.getUTCMonth() + 1)) continue;
    const domOk = domSet.has(d.getUTCDate());
    const dowOk = dowSet.has(d.getUTCDay());
    let dayMatches;
    if (domWild && dowWild) dayMatches = true;
    else if (domWild) dayMatches = dowOk;
    else if (dowWild) dayMatches = domOk;
    else dayMatches = domOk || dowOk; // standard cron OR
    if (dayMatches) matchingDays++;
  }
  if (matchingDays === 0) return null; // 31 February never comes: not a schedule we can read as runs
  const weeks = totalDays / 7;
  return Math.round(((matchingDays * perDay) / weeks) * 100) / 100;
}

const COMMENT_KEYS = "(?:event(?:\\s+alternative)?|alternative|instead(?:\\s+of\\s+schedule)?|trigger|replaced\\s+by)";
const COMMENT_LINE_RE = new RegExp(`^\\s*(?:#|//)\\s*${COMMENT_KEYS}\\s*:\\s*(.+)$`, "i");
const COMMENT_INLINE_RE = new RegExp(`(?:#|//)\\s*${COMMENT_KEYS}\\s*:\\s*(.+)$`, "i");

/**
 * Extract an event alternative only from an explicit comment: on the line itself,
 * or in the comment/blank lines directly above it (up to 3 lines).
 */
export function extractEventComment(lines, lineIndex) {
  const inline = COMMENT_INLINE_RE.exec(lines[lineIndex] ?? "");
  if (inline && inline[1].trim()) return cleanCell(inline[1]);
  for (let i = lineIndex - 1; i >= Math.max(0, lineIndex - 3); i--) {
    const text = lines[i] ?? "";
    const t = text.trim();
    if (t !== "" && !t.startsWith("#") && !t.startsWith("//")) break; // another statement: stop
    const m = COMMENT_LINE_RE.exec(text);
    if (m && m[1].trim()) return cleanCell(m[1]);
  }
  return NOT_ON_RECORD;
}

/** Scan a GitHub Actions workflow YAML string for schedule cron expressions. */
export function parseWorkflowSchedules(content, filePath) {
  if (typeof content !== "string" || !content) return [];
  const lines = content.split(/\r?\n/);
  let workflowName = filePath.split("/").pop() ?? filePath;
  for (const line of lines) {
    const nm = /^name:\s*(.+?)\s*$/.exec(line);
    if (nm) {
      workflowName = nm[1].replace(/^['"]|['"]$/g, "").trim() || workflowName;
      break;
    }
  }
  const routines = [];
  let inSchedule = false;
  let scheduleIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.search(/\S/);
    if (/^schedule\s*:\s*$/.test(trimmed)) {
      inSchedule = true;
      scheduleIndent = indent;
      continue;
    }
    if (!inSchedule) continue;
    if (indent <= scheduleIndent && !trimmed.startsWith("-")) {
      inSchedule = false;
      scheduleIndent = -1;
      continue;
    }
    const cm = /^-\s*cron\s*:\s*(.+?)\s*$/.exec(trimmed);
    if (!cm) continue;
    let expr = cm[1];
    if (expr.startsWith("'") && expr.includes("'", 1)) expr = expr.slice(1, expr.indexOf("'", 1));
    else if (expr.startsWith('"') && expr.includes('"', 1)) expr = expr.slice(1, expr.indexOf('"', 1));
    else expr = expr.replace(/\s+#.*$/, "").trim();
    routines.push({
      name: workflowName,
      source: filePath,
      line: i + 1,
      kind: "cron",
      schedule: expr,
      runsPerWeek: cronRunsPerWeek(expr),
      eventAlternative: extractEventComment(lines, i),
    });
  }
  return routines;
}

/** Evaluate a simple positive millisecond arithmetic expression like `30 * 60 * 1000`. */
export function evalDurationMs(expr, constants = new Map()) {
  if (typeof expr !== "string") return null;
  let cleaned = expr.trim();
  if (!cleaned) return null;
  if (constants.has(cleaned)) cleaned = String(constants.get(cleaned));
  cleaned = cleaned.replace(/_/g, "");
  if (!/^[\d.\s+\-*/()]+$/.test(cleaned)) return null;
  try {
    const tokens = cleaned.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
    if (!tokens || tokens.length === 0) return null;
    let pos = 0;
    const parseExpr = () => {
      let val = parseTerm();
      while (tokens[pos] === "+" || tokens[pos] === "-") {
        const op = tokens[pos++];
        const right = parseTerm();
        val = op === "+" ? val + right : val - right;
      }
      return val;
    };
    const parseTerm = () => {
      let val = parseFactor();
      while (tokens[pos] === "*" || tokens[pos] === "/") {
        const op = tokens[pos++];
        const right = parseFactor();
        val = op === "*" ? val * right : val / right;
      }
      return val;
    };
    const parseFactor = () => {
      const tok = tokens[pos++];
      if (tok === "(") {
        const val = parseExpr();
        if (tokens[pos++] !== ")") throw new Error("unmatched paren");
        return val;
      }
      const num = Number(tok);
      if (!Number.isFinite(num)) throw new Error("bad number");
      return num;
    };
    const result = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(result) || result <= 0) return null;
    return result;
  } catch {
    return null;
  }
}

/** Scan a source file in src/ for alarms, timers, and scheduled handlers. */
export function parseSourceTimers(content, filePath) {
  if (typeof content !== "string" || !content) return [];
  const lines = content.split(/\r?\n/);
  const constants = new Map();
  for (const line of lines) {
    const cm = /\bconst\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::\s*number\s*)?=\s*([\d.\s_+\-*/()]+)\s*;/.exec(line);
    if (cm) {
      const val = evalDurationMs(cm[2]);
      if (val !== null) constants.set(cm[1], val);
    }
  }
  const perWeek = (ms) => Math.round((WEEK_MS / ms) * 100) / 100;
  const routines = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) continue;
    let match;
    if ((match = /\b(setInterval|setTimeout)\s*\(([^,]+),\s*([^,)]+)/.exec(line))) {
      const fn = match[1];
      const ms = evalDurationMs(match[3], constants);
      routines.push({
        name: `${fn} (${filePath}:${i + 1})`,
        source: filePath,
        line: i + 1,
        kind: fn,
        schedule: ms === null ? match[3].trim() : fn === "setTimeout" ? `once, ${ms}ms after it is set` : `every ${ms}ms`,
        runsPerWeek: fn === "setInterval" && ms !== null ? perWeek(ms) : null,
        eventAlternative: extractEventComment(lines, i),
      });
    } else if ((match = /\bsetAlarm\s*\((.+)\)/.exec(line))) {
      const arg = match[1].trim();
      const dm = /Date\.now\(\)\s*\+\s*(.+)/.exec(arg);
      const ms = dm ? evalDurationMs(dm[1], constants) : null;
      routines.push({
        name: `setAlarm (${filePath}:${i + 1})`,
        source: filePath,
        line: i + 1,
        kind: "alarm",
        // An alarm fires once. How often it is set again is decided while the code runs, so no weekly number is claimed.
        schedule: ms !== null ? `once, ${ms}ms after it is set` : arg,
        runsPerWeek: null,
        eventAlternative: extractEventComment(lines, i),
      });
    } else if (/\basync\s+alarm\s*\(/.test(line) || /\balarm\s*\(\s*\)\s*(?::\s*[^{]+)?\{/.test(line)) {
      routines.push({
        name: `alarm() (${filePath}:${i + 1})`,
        source: filePath,
        line: i + 1,
        kind: "alarm",
        schedule: "handler",
        runsPerWeek: null,
        eventAlternative: extractEventComment(lines, i),
      });
    } else if (/\basync\s+scheduled\s*\(/.test(line) || /\bscheduled\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/.test(line)) {
      routines.push({
        name: `scheduled() (${filePath}:${i + 1})`,
        source: filePath,
        line: i + 1,
        kind: "scheduled",
        schedule: "handler",
        runsPerWeek: null,
        eventAlternative: extractEventComment(lines, i),
      });
    }
  }
  return routines;
}

function listFilesRecursive(dir, exts) {
  if (!existsSync(dir)) return [];
  const results = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listFilesRecursive(full, exts));
    else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) results.push(full);
  }
  return results;
}

/** Did a saved run find something? null when the record does not say: that is not an empty run. */
function runFoundSomething(run) {
  if (!run || typeof run !== "object") return null;
  if (typeof run.found === "boolean") return run.found;
  if (typeof run.found === "number") return run.found > 0;
  if (typeof run.foundSomething === "boolean") return run.foundSomething;
  if (typeof run.hasFindings === "boolean") return run.hasFindings;
  if (typeof run.empty === "boolean") return !run.empty;
  if (Array.isArray(run.findings)) return run.findings.length > 0;
  if (typeof run.findings === "number") return run.findings > 0;
  if (typeof run.count === "number") return run.count > 0;
  return null;
}

/** Attach run statistics and flags to discovered routines. */
export function attachRuns(routines, runsData) {
  const list = Array.isArray(runsData)
    ? runsData
    : runsData && typeof runsData === "object" && Array.isArray(runsData.runs)
      ? runsData.runs
      : [];
  return routines.map((r) => {
    const keys = new Set([r.name, r.source, `${r.source}:${r.line}`, r.schedule].map((s) => String(s).toLowerCase()));
    const matched = list.filter((item) => {
      if (!item || typeof item !== "object") return false;
      const id = item.routine ?? item.name ?? item.id ?? item.source ?? item.file ?? item.schedule;
      return id !== undefined && id !== null && keys.has(String(id).toLowerCase());
    });
    const answers = matched.map(runFoundSomething).filter((x) => x !== null);
    const totalRuns = answers.length;
    const foundRuns = answers.filter(Boolean).length;
    const emptyRuns = totalRuns - foundRuns;
    return {
      ...r,
      totalRuns,
      foundRuns,
      emptyRuns,
      mostlyEmpty: totalRuns > 0 && emptyRuns > foundRuns,
      over168: r.runsPerWeek !== null && r.runsPerWeek > HIGH_FREQUENCY_LIMIT,
    };
  });
}

/** Collect all routines under rootDir (.github/workflows/ and src/). */
export function collectRoutines(rootDir, runsData = null) {
  const workflowsDir = join(rootDir, ".github", "workflows");
  const srcDir = join(rootDir, "src");
  const routines = [];
  for (const file of listFilesRecursive(workflowsDir, [".yml", ".yaml"])) {
    const rel = relative(rootDir, file).replace(/\\/g, "/");
    routines.push(...parseWorkflowSchedules(readFileSync(file, "utf8"), rel));
  }
  for (const file of listFilesRecursive(srcDir, [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"])) {
    const rel = relative(rootDir, file).replace(/\\/g, "/");
    routines.push(...parseSourceTimers(readFileSync(file, "utf8"), rel));
  }
  routines.sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line || a.name.localeCompare(b.name));
  return attachRuns(routines, runsData);
}

/** Render the routine table as Markdown. */
export function formatRoutineTable(routines) {
  const lines = [
    "| Routine | Source | Schedule | Runs/week | Found | Flags | Event alternative |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of routines) {
    const runsPerWeek = r.runsPerWeek === null ? COULD_NOT_READ : String(r.runsPerWeek);
    const found = r.totalRuns > 0 ? `${r.foundRuns}/${r.totalRuns}` : NOT_ON_RECORD;
    const flags = [];
    if (r.mostlyEmpty) flags.push("mostly empty");
    if (r.over168) flags.push("over 168/week");
    lines.push(
      `| ${cleanCell(r.name)} | ${cleanCell(`${r.source}:${r.line}`)} | ${cleanCell(r.schedule)} | ${cleanCell(runsPerWeek)} | ${cleanCell(found)} | ${cleanCell(flags.join(", ") || "none")} | ${cleanCell(r.eventAlternative || NOT_ON_RECORD)} |`,
    );
  }
  return lines.join("\n") + "\n";
}

function writeAtomic(outPath, content) {
  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, outPath);
}

function parseArgs(argv) {
  const args = { out: null, runs: null, root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--runs") args.runs = argv[++i] ?? null;
    else if (a === "--root") args.root = argv[++i] ?? process.cwd();
  }
  return args;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out) {
    process.stderr.write("Usage: node scripts/routine-table.mjs --out <file> [--runs <json>] [--root <dir>]\n");
    process.exit(1);
  }
  let runsData = null;
  if (args.runs) runsData = JSON.parse(readFileSync(args.runs, "utf8"));
  const routines = collectRoutines(resolve(args.root), runsData);
  writeAtomic(resolve(args.out), formatRoutineTable(routines));
}
