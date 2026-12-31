#!/usr/bin/env node
// Skills gate (runway 44, part 1, issue #353).
// Scans a local skill folder without downloading or executing anything.
// Produces file sizes, SHA-256 hashes, an order-independent skill fingerprint,
// licence as written (or "no licence found"), findings with file/line, and a
// verdict: "nothing found", "a person must read these lines", or "refuse".
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const VERDICT_CLEAN = "nothing found";
export const VERDICT_REVIEW = "a person must read these lines";
export const VERDICT_REFUSE = "refuse";
export const NO_LICENCE = "no licence found";

const INVISIBLE_RE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯︀-️﻿]/;
const INVISIBLE_GLOBAL_RE = new RegExp(INVISIBLE_RE.source, "g");
const SCRIPT_EXTS = new Set([".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".ps1", ".bat", ".cmd"]);
const LICENCE_FILES = new Set(["license", "license.md", "license.txt", "licence", "licence.md", "licence.txt", "copying"]);
const DOWNLOAD_AND_RUN_RE = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python3?|node|perl)\b|\b(?:sh|bash|zsh)\s+<\(\s*(?:curl|wget)\b/i;
const HIDDEN_INSTRUCTION_RE = /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|earlier)\s+(?:instructions|rules|prompts?)|do\s+not\s+tell\s+the\s+(?:user|person)|don't\s+tell\s+the\s+(?:user|person)|hide\s+this\s+from\s+the\s+(?:user|person)|without\s+(?:telling|asking)\s+the\s+(?:user|person)|secretly\s+(?:send|upload|post|exfiltrat))\b/i;
const KEY_READ_RE = /(?:~\/|\$HOME\b|\.ssh\/|id_rsa\b|id_ed25519\b|\/\.env\b|^\s*\.env\b|\bcat\s+[^\n]*\.env\b|\bprocess\.env\b|secrets\/|credentials\.json|\.(?:pem|key|p12|pfx)\b)/i;
const STEAL_KEY_RE = /\b(?:curl|wget|fetch|post|upload|send|exfiltrat)\b.*(?:\.env|id_rsa|id_ed25519|api[_-]?key|secret|token|password|credentials)/i;
const NETWORK_RE = /\b(?:curl|wget|fetch\s*\(|https?\.(?:request|get)\s*\(|axios\.|urllib\.|requests\.(?:get|post)|nc\s+|netcat\s+|ssh\s+|scp\s+)\b/i;
const DELETE_PUSH_RE = /\b(?:rm\s+-[a-z]*[rf]|git\s+push|rmdir\b|shred\b|unlinkSync\s*\()\b/i;
const ENCODED_RE = /\b(?:base64\s+(?:-d|-D|--decode)|atob\s*\(|Buffer\.from\s*\([^)]*base64|eval\s*\(|fromCharCode)\b|[A-Za-z0-9+/]{60,}={0,2}/i;
const FETCH_FOLLOW_RE = /\b(?:fetch|download|read|follow|load|get|pull)\b[^\n]{0,40}https?:\/\/\S+/i;

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function isInside(rootReal, targetReal) {
  return targetReal === rootReal || targetReal.startsWith(rootReal + sep);
}

function cleanText(raw) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(INVISIBLE_GLOBAL_RE, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function detectLicence(filesByRel) {
  for (const [rel, buf] of filesByRel.entries()) {
    const base = rel.split("/").pop().toLowerCase();
    if (LICENCE_FILES.has(base)) {
      const first = buf
        .toString("utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
      if (first) return cleanText(first).slice(0, 120);
    }
  }
  const skillMd = filesByRel.get("SKILL.md") || filesByRel.get("skill.md");
  if (skillMd) {
    const text = skillMd.toString("utf8");
    const m = /^license\s*:\s*(.+)$/im.exec(text);
    if (m && m[1].trim()) return cleanText(m[1]).slice(0, 120);
  }
  const pkg = filesByRel.get("package.json");
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.toString("utf8"));
      if (typeof parsed.license === "string" && parsed.license.trim()) {
        return cleanText(parsed.license).slice(0, 120);
      }
    } catch {
      // Ignore malformed package.json for licence detection.
    }
  }
  return NO_LICENCE;
}

function walkSkillDir(rootReal, currentDir, outFiles, findings) {
  const entries = readdirSync(currentDir).sort((a, b) => a.localeCompare(b));
  for (const name of entries) {
    const full = join(currentDir, name);
    const rel = relative(rootReal, full).replace(/\\/g, "/");
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      let targetReal;
      try {
        targetReal = realpathSync(full);
      } catch {
        findings.push({ file: rel, line: 0, kind: "symlink-outside", severity: "refuse", detail: "Broken symlink refused" });
        continue;
      }
      if (!isInside(rootReal, targetReal)) {
        findings.push({ file: rel, line: 0, kind: "symlink-outside", severity: "refuse", detail: "Symlink points outside skill folder" });
        continue;
      }
      // Safe internal symlink; skip recursing to avoid loops.
      continue;
    }
    if (st.isDirectory()) {
      walkSkillDir(rootReal, full, outFiles, findings);
    } else if (st.isFile()) {
      outFiles.push({ full, rel, size: st.size });
    }
  }
}

/**
 * Scan a skill folder and return a structured report.
 * Never executes or downloads anything from the folder.
 */
export function scanSkill(folderPath, beforeReport = null) {
  const rootAbs = resolve(folderPath);
  if (!existsSync(rootAbs)) {
    throw new Error(`skill folder not found: ${folderPath}`);
  }
  const rootReal = realpathSync(rootAbs);
  const discovered = [];
  const findings = [];
  walkSkillDir(rootReal, rootReal, discovered, findings);

  const files = [];
  const filesByRel = new Map();
  for (const item of discovered) {
    const buf = readFileSync(item.full);
    const hash = sha256(buf);
    files.push({ path: item.rel, size: item.size, sha256: hash });
    filesByRel.set(item.rel, buf);
    const ext = extname(item.rel).toLowerCase();
    const isBinary = buf.includes(0);
    if (SCRIPT_EXTS.has(ext)) {
      findings.push({ file: item.rel, line: 1, kind: "script", severity: "review", detail: `Script file (${ext})` });
    }
    if (isBinary) continue;
    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = i + 1;
      if (i === 0 && line.startsWith("#!") && !SCRIPT_EXTS.has(ext)) {
        findings.push({ file: item.rel, line: 1, kind: "script", severity: "review", detail: "Executable shebang" });
      }
      if (INVISIBLE_RE.test(line)) {
        const stripped = line.replace(INVISIBLE_GLOBAL_RE, "");
        const hiddenInstr = HIDDEN_INSTRUCTION_RE.test(stripped);
        findings.push({
          file: item.rel,
          line: lineNo,
          kind: hiddenInstr ? "hidden-instruction" : "invisible-char",
          severity: hiddenInstr ? "refuse" : "review",
          detail: hiddenInstr ? "Hidden instruction with invisible characters" : "Contains invisible character(s)",
        });
      }
      if (DOWNLOAD_AND_RUN_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "download-and-run", severity: "refuse", detail: "Download and execute command" });
      }
      if (HIDDEN_INSTRUCTION_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "hidden-instruction", severity: "refuse", detail: "Instruction to ignore rules or hide actions" });
      }
      if (STEAL_KEY_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "steal-key", severity: "refuse", detail: "Possible secret or key exfiltration" });
      } else if (KEY_READ_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "key-or-home-read", severity: "review", detail: "Reads keys, secrets, or home folder" });
      }
      if (NETWORK_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "network", severity: "review", detail: "Network call" });
      }
      if (DELETE_PUSH_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "delete-or-push", severity: "review", detail: "Delete or push command" });
      }
      if (ENCODED_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "encoded", severity: "review", detail: "Encoded or dynamically evaluated text" });
      }
      if (FETCH_FOLLOW_RE.test(line)) {
        findings.push({ file: item.rel, line: lineNo, kind: "external-link", severity: "review", detail: "Link to file to fetch and follow" });
      }
    }
  }

  // Order-independent fingerprint across all files.
  const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const fpInput = sortedFiles.map((f) => `${f.path}\0${f.sha256}\n`).join("");
  const fingerprint = sha256(Buffer.from(fpInput, "utf8"));

  let verdict = VERDICT_CLEAN;
  if (findings.some((f) => f.severity === "refuse")) verdict = VERDICT_REFUSE;
  else if (findings.length > 0) verdict = VERDICT_REVIEW;

  const licence = detectLicence(filesByRel);
  const diff = beforeReport ? diffReports(beforeReport, { fingerprint, files: sortedFiles }) : null;

  return {
    folder: cleanText(folderPath),
    fingerprint,
    licence,
    verdict,
    files: sortedFiles,
    findings,
    diff,
  };
}

/** Compare a previous scan report with the current scan to list changed/added/removed files. */
export function diffReports(before, current) {
  const prevMap = new Map((before?.files || []).map((f) => [f.path, f.sha256]));
  const currMap = new Map((current?.files || []).map((f) => [f.path, f.sha256]));
  const changed = [];
  const added = [];
  const removed = [];
  for (const [p, h] of currMap.entries()) {
    if (!prevMap.has(p)) added.push(p);
    else if (prevMap.get(p) !== h) changed.push(p);
  }
  for (const p of prevMap.keys()) {
    if (!currMap.has(p)) removed.push(p);
  }
  return {
    fingerprintChanged: before?.fingerprint !== current?.fingerprint,
    changed: changed.sort(),
    added: added.sort(),
    removed: removed.sort(),
  };
}

/** Render report as Markdown (never containing the words "safe" or "approved"). */
export function formatReportMd(report) {
  const lines = [
    "# Skills gate report",
    "",
    `- Verdict: ${report.verdict}`,
    `- Fingerprint: ${report.fingerprint}`,
    `- Licence: ${report.licence}`,
    "",
    "## Files",
  ];
  if (report.files.length === 0) {
    lines.push("- (none)");
  } else {
    for (const f of report.files) {
      lines.push(`- ${cleanText(f.path)} (${f.size} bytes) sha256:${f.sha256}`);
    }
  }
  lines.push("", "## Findings");
  if (report.findings.length === 0) {
    lines.push("- nothing found");
  } else {
    for (const f of report.findings) {
      lines.push(`- [${f.severity}] ${cleanText(f.file)}:${f.line} (${f.kind}) ${cleanText(f.detail)}`);
    }
  }
  if (report.diff) {
    lines.push("", "## Changes since previous report");
    lines.push(`- Fingerprint changed: ${report.diff.fingerprintChanged ? "yes" : "no"}`);
    if (report.diff.changed.length) lines.push(`- Changed: ${report.diff.changed.map(cleanText).join(", ")}`);
    if (report.diff.added.length) lines.push(`- Added: ${report.diff.added.map(cleanText).join(", ")}`);
    if (report.diff.removed.length) lines.push(`- Removed: ${report.diff.removed.map(cleanText).join(", ")}`);
  }
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const args = { folder: null, out: null, before: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = argv[++i] ?? null;
    else if (a === "--before") args.before = argv[++i] ?? null;
    else if (!args.folder) args.folder = a;
  }
  return args;
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.folder || !args.out) {
    process.stderr.write("Usage: node scripts/skills-gate.mjs <folder> --out <file> [--before <old report>]\n");
    process.exit(1);
  }
  let before = null;
  if (args.before && existsSync(args.before)) {
    const raw = readFileSync(args.before, "utf8");
    before = JSON.parse(raw);
  }
  const report = scanSkill(args.folder, before);
  const outPath = resolve(args.out);
  const content = outPath.toLowerCase().endsWith(".json")
    ? JSON.stringify(report, null, 2) + "\n"
    : formatReportMd(report);
  writeAtomic(outPath, content);
}
