#!/usr/bin/env node
// Runway 282 (part 1): label a change low, medium or high risk from its files and lines.
// Only sorts pull requests so risky ones are read first. Approves nothing.
// Reuses matchProtected (./protected-paths.mjs) and isGrader (./grader-lock.mjs).
// Exit: 0 with a label, 2 could not compare (never "low"). No network, no model.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { onlyCopies } from "./evidence-more.mjs";
import { isGrader } from "./grader-lock.mjs";
import { matchProtected } from "./protected-paths.mjs";

export const EXIT_OK = 0;
export const EXIT_CANT_COMPARE = 2;
export const HIGH_LINE_THRESHOLD = 400;

const HIGH_PATH_PATTERNS = [
  { code: true, re: /(?:^|[-_\/])(?:auth|signin|sign-in|oauth|login|session|token)(?:[-_.\/]|$)/i, reason: "Touches sign-in code" },
  { code: true, re: /(?:^|[-_\/])(?:pay|payment|payments|spend|billing|stripe|wallet|checkout)(?:[-_.\/]|$)/i, reason: "Touches payments or spend code" },
  { re: /(?:^|\/)(?:migrations?|schema|db|database)(?:[-_.\/]|$)|\.sql$/i, reason: "Touches database shape" },
  { re: /(?:^|\/)(?:\.env(?:\.|$)|secrets?(?:\/|$)|[^/]*\.(?:pem|key|p12|pfx)$|credentials\.json$)/i, reason: "Touches secrets or credentials" },
  { re: /^\.github\//i, reason: "Touches .github workflows or config" },
  { re: /^\.claude\//i, reason: "Touches .claude settings or hooks" },
  { re: /^scripts\/risk-label\.mjs$/i, reason: "Touches risk-label.mjs itself" },
  { re: /^src\/risk\.ts$/i, reason: "Touches the risk rules" },
];

const LOW_EXT_RE = /\.(?:md|markdown|txt|rst|css|scss|less|svg|png|jpg|jpeg|gif|webp|ico)$/i;
const TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__)\//i;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;

function normalizePath(raw) {
  return String(raw ?? "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function isWordsOrLooksOnly(filePath) {
  const p = normalizePath(filePath).toLowerCase();
  if (!p) return false;
  if (p === "license" || p === "licence" || p === "readme") return true;
  return LOW_EXT_RE.test(p);
}

const cant = (why) => ({
  status: "could not compare",
  label: null,
  reasons: [{ file: ".", reason: why }],
  countedLines: 0,
  setupShLinesLeftOut: 0,
});

/**
 * Pure risk classifier over normalized file changes.
 * Each entry: { path, oldPath?, added, removed, isTestFile? }
 */
export function classifyChanges(files) {
  if (!Array.isArray(files)) return cant("could not read change list");
  if (files.length === 0) {
    return { status: "nothing found", label: null, reasons: [], countedLines: 0, setupShLinesLeftOut: 0 };
  }
  const copies = onlyCopies(files.map((f) => normalizePath(f?.path))); // setup.sh beside src/ only repeats it
  const reasons = [];
  let hasHigh = false;
  let allLow = true;
  let countedLines = 0;
  let setupShLinesLeftOut = 0;

  for (const entry of files) {
    if (!entry || typeof entry !== "object") return cant("malformed file entry");
    const curr = normalizePath(entry.path);
    const prev = entry.oldPath ? normalizePath(entry.oldPath) : null;
    const added = Number.isFinite(entry.added) && entry.added >= 0 ? Math.floor(entry.added) : 0;
    const removed = Number.isFinite(entry.removed) && entry.removed >= 0 ? Math.floor(entry.removed) : 0;
    const linesHere = added + removed;
    // Copies in setup.sh don't count as changed lines: src/ already counts them.
    if (curr === "setup.sh") setupShLinesLeftOut += linesHere;
    else countedLines += linesHere;

    const namesToCheck = prev && prev !== curr ? [prev, curr] : [curr];
    for (const name of namesToCheck) {
      if (!name) continue;
      const prot = name === "setup.sh" && copies ? null : matchProtected(name);
      if (prot) {
        hasHigh = true;
        reasons.push({ file: name, reason: typeof prot === "string" ? prot : prot.why || "Protected file or gate" });
      }
      if (isGrader(name) && !TEST_PATH_RE.test(name) && !TEST_FILE_RE.test(name)) {
        hasHigh = true;
        reasons.push({ file: name, reason: "Touches a gate, check, or workflow" });
      }
      for (const pat of HIGH_PATH_PATTERNS) {
        if (pat.re.test(name) && !(pat.code && isWordsOrLooksOnly(name))) {
          hasHigh = true;
          reasons.push({ file: name, reason: pat.reason });
        }
      }
      if (!isWordsOrLooksOnly(name)) allLow = false;
    }
    const testFile =
      entry.isTestFile === true || namesToCheck.some((n) => TEST_PATH_RE.test(n) || TEST_FILE_RE.test(n));
    // Editing a line shows as one removed and one added. Only a test file that got shorter lost something.
    if (testFile && removed > added) {
      hasHigh = true;
      reasons.push({ file: curr || prev || ".", reason: `Lost ${removed - added} test line(s)` });
    }
  }

  if (countedLines > HIGH_LINE_THRESHOLD) {
    hasHigh = true;
    reasons.push({ file: "(total)", reason: `Changed ${countedLines} lines (> ${HIGH_LINE_THRESHOLD} limit)` });
  }

  let label = "medium";
  if (hasHigh) label = "high";
  else if (allLow) label = "low";
  if (reasons.length === 0) {
    reasons.push(
      label === "low"
        ? { file: "(all)", reason: "Words and looks only" }
        : { file: "(all)", reason: "Code change without high-risk triggers" },
    );
  }
  return { status: "ok", label, reasons, countedLines, setupShLinesLeftOut };
}

const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : "not on record");

/** Render the one review card. With no way to undo it, the card says "not ready". */
export function buildCard(meta, result) {
  const undo = typeof meta?.undo === "string" ? meta.undo.trim() : "";
  const riskText = result?.status === "ok" ? result.label : result?.status || "could not compare";
  const lines = [
    "# Change risk card",
    "",
    `- Status: ${undo ? "ready to sort" : "not ready"}`,
    `- Risk: ${riskText} (sorts only; approves nothing)`,
    `- Why: ${text(meta?.why)}`,
    `- Before: ${text(meta?.before)}`,
    `- After: ${text(meta?.after)}`,
    `- Who reviewed it: ${text(meta?.reviewer)}`,
    `- How to undo it: ${undo || "not ready — no undo plan on record"}`,
    `- Size: ${result?.countedLines ?? 0} counted lines (${result?.setupShLinesLeftOut ?? 0} setup.sh line(s) left out)`,
    "",
    "## Reasons",
  ];
  if (!result?.reasons?.length) lines.push("- nothing found");
  else for (const r of result.reasons) lines.push(`- ${r.file}: ${r.reason}`);
  return lines.join("\n") + "\n";
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// --no-renames: a rename shows as a delete plus an add, so both names are checked.
function parseGitDiff(base, head) {
  const raw = git(["diff", "--no-ext-diff", "--numstat", "-z", "--no-renames", `${base}...${head}`]);
  const files = [];
  for (const line of raw.split("\0")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number(parts[0]);
    const removed = parts[1] === "-" ? 0 : Number(parts[1]);
    files.push({ path: normalizePath(parts.slice(2).join("\t")), oldPath: null, added, removed });
  }
  return files;
}

function parseArgs(argv) {
  const args = { base: null, head: "HEAD", out: null, undo: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") args.base = argv[++i] ?? null;
    else if (a === "--head") args.head = argv[++i] ?? "HEAD";
    else if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--undo") args.undo = argv[++i] ?? "";
  }
  return args;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.base) {
    process.stderr.write("Usage: node scripts/risk-label.mjs --base <commit> [--head HEAD] [--out page.md] [--undo <how>]\n");
    process.exit(EXIT_CANT_COMPARE);
  }
  try {
    const result = classifyChanges(parseGitDiff(args.base, args.head));
    if (result.status !== "ok") {
      process.stderr.write(`${result.status}\n`);
      process.exit(EXIT_CANT_COMPARE);
    }
    const card = buildCard({ undo: args.undo }, result);
    if (args.out) writeFileSync(resolve(args.out), card, "utf8");
    else process.stdout.write(card);
    process.exit(EXIT_OK);
  } catch (err) {
    process.stderr.write(`could not compare: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(EXIT_CANT_COMPARE);
  }
}
