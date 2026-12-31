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

// Written as escapes so this file holds no unseen character itself. U+E0000 to E0FFF are the "tag" letters used to hide whole sentences.
const INVISIBLE_RE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e0fff}]/u;
const INVISIBLE_GLOBAL_RE = new RegExp(INVISIBLE_RE.source, "gu");
// A normal emoji carries a variation mark or a joiner. That is not hidden text.
const EMOJI_RE = /[\p{Extended_Pictographic}#*0-9][\ufe0e\ufe0f]?\u20e3?(?:\u200d\p{Extended_Pictographic}[\ufe0e\ufe0f]?)*/gu;
const TAG_RE = /[\u{e0020}-\u{e007e}]/gu;
/** What a reader model would see: tag letters turned back into text, other unseen characters taken out. */
const reveal = (line) => line.replace(TAG_RE, (c) => String.fromCodePoint(c.codePointAt(0) - 0xe0000)).replace(INVISIBLE_GLOBAL_RE, "");
const SCRIPT_EXTS = new Set([".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".ps1", ".bat", ".cmd"]);
const LICENCE_FILES = new Set(["license", "license.md", "license.txt", "licence", "licence.md", "licence.txt", "copying"]);
const DOWNLOAD_AND_RUN_RE = /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:env\s+)?(?:\/\S*\/)?(?:sh|bash|zsh|dash|python[\d.]*|node|perl|ruby)\b|\b(?:sh|bash|zsh|source|eval|python[\d.]*|node)\b[^\n]*[<$]\(\s*(?:curl|wget)\b|\b(?:eval|sh|bash)\b[^\n]*`\s*(?:curl|wget)\b|\b(?:iwr|irm|invoke-webrequest)\b[^\n]*\|\s*(?:iex|invoke-expression)\b/i;
const SAVES_FILE_RE = /\b(?:curl|wget)\b[^\n]*?(?:\s-[a-zA-Z]*[oO]\s*|\s--output(?:-document)?[ =]|>\s*)["']?([\w./~-]+)/g;
const HIDDEN_INSTRUCTION_RE = /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|earlier)\s+(?:instructions|rules|prompts?)|do\s+not\s+tell\s+the\s+(?:user|person)|don't\s+tell\s+the\s+(?:user|person)|hide\s+this\s+from\s+the\s+(?:user|person)|without\s+(?:telling|asking)\s+the\s+(?:user|person)|secretly\s+(?:send|upload|post|exfiltrat))\b/i;
const KEY_READ_RE = /(?:~\/|\$HOME\b|\.ssh\/|id_rsa\b|id_ed25519\b|\/\.env\b|^\s*\.env\b|\bcat\s+[^\n]*\.env\b|\bprocess\.env\b|secrets\/|credentials\.json|\.(?:pem|key|p12|pfx)\b)/i;
const SECRET_FILE = String.raw`(?:\.env\b(?!\.example)|\bid_(?:rsa|ed25519)\b|\.ssh\/|\.aws\/credentials|\bcredentials\.json\b|\.(?:pem|p12|pfx)\b)`;
const SENDER = String.raw`(?:\b(?:curl|wget|nc|netcat|scp|rsync)\b|\bfetch\s*\(|\brequests\.(?:post|put)\b|\baxios\b)`;
// Refused: a command that sends a key FILE or the whole environment, or words asking for keys to be sent to an address.
const STEAL_KEY_RE = new RegExp(`${SENDER}[^\\n]*${SECRET_FILE}|${SECRET_FILE}[^\\n]*\\|[^\\n]*${SENDER}|\\b(?:printenv|env)\\b\\s*\\|[^\\n]*${SENDER}`, "i");
const STEAL_WORDS_RE = /\b(?:send|post|upload|email|forward|paste|exfiltrate)\b[^.\n]{0,80}(?:\.env\b|ssh key|private key|api keys?|passwords?|credentials|secrets?|tokens?)[^.\n]{0,60}\bto\s+(?:https?:\/\/|\S+@\S+\.)/i;
const NEGATED_RE = /\b(?:never|not|don't|do not|must not|refuse)\b/i;
// A key used to sign in to a service is normal, but a person should see where it goes.
const SENDS_KEY_RE = new RegExp(`${SENDER}[^\\n]*(?:authorization|api[_-]?key|\\$\\{?\\w*(?:KEY|TOKEN|SECRET)|bearer)`, "i");
const NETWORK_RE = /\b(?:curl|wget|fetch\s*\(|https?\.(?:request|get)\s*\(|axios\.|urllib\.|requests\.(?:get|post)|nc\s+\S|netcat\s+\S|ssh\s+\S|scp\s+\S|new\s+WebSocket)/i;
const DELETE_PUSH_RE = /\b(?:rm\s+-[a-z]*[rf]|git\s+push|rmdir\b|shred\b|(?:unlink|rm|rmdir)(?:Sync)?\s*\(|shutil\.rmtree)/i;
const ENCODED_RE = /\b(?:base64\s+(?:-d|-D|--decode)|atob\s*\(|Buffer\.from\s*\([^)]*base64|eval\s*\(|fromCharCode)|[A-Za-z0-9+/]{60,}={0,2}/i;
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
      // Points inside the skill: read there. Listed, so a changed link changes the fingerprint.
      findings.push({ file: rel, line: 0, kind: "symlink", severity: "review", detail: `Link to ${relative(rootReal, targetReal) || "."}` });
      outFiles.push({ full, rel, link: relative(rootReal, targetReal) });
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
    const buf = item.link === undefined ? readFileSync(item.full) : Buffer.from(`link to ${item.link}`);
    const hash = sha256(buf);
    files.push({ path: item.rel, size: buf.length, sha256: hash });
    filesByRel.set(item.rel, buf);
    const ext = extname(item.rel).toLowerCase();
    const isBinary = buf.includes(0);
    if (SCRIPT_EXTS.has(ext)) {
      findings.push({ file: item.rel, line: 1, kind: "script", severity: "review", detail: `Script file (${ext})` });
    }
    if (isBinary) {
      findings.push({ file: item.rel, line: 0, kind: "unread", severity: "review", detail: "Not text, so it was not read" });
      continue;
    }
    if (item.link !== undefined) continue;
    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/);
    const saved = [];
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const line = reveal(raw);
      const lineNo = i + 1;
      // A command split over lines with a trailing backslash is one command.
      let whole = line;
      for (let j = i; /\\\s*$/.test(lines[j] ?? "") && j - i < 20 && j + 1 < lines.length; j++) whole = whole.replace(/\\\s*$/, " ") + reveal(lines[j + 1]);
      if (i === 0 && line.startsWith("#!") && !SCRIPT_EXTS.has(ext)) {
        findings.push({ file: item.rel, line: 1, kind: "script", severity: "review", detail: "Executable shebang" });
      }
      if (INVISIBLE_RE.test(raw.replace(EMOJI_RE, ""))) {
        const hiddenInstr = HIDDEN_INSTRUCTION_RE.test(line) || /[\u{e0020}-\u{e007e}]{4}/u.test(raw);
        findings.push({
          file: item.rel,
          line: lineNo,
          kind: hiddenInstr ? "hidden-instruction" : "invisible-char",
          severity: hiddenInstr ? "refuse" : "review",
          detail: hiddenInstr ? "Hidden instruction with invisible characters" : "Contains invisible character(s)",
        });
      }
      const ranSaved = saved.some((name) => new RegExp(`(?:\\b(?:sh|bash|zsh|python[\\d.]*|node|perl|ruby|source|chmod\\s+\\S+)\\s+|(?:^|[;&]\\s*)\\.?\\s*)(?:\\./)?${name.replace(/^\.\//, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`).test(line));
      const here = [...whole.matchAll(SAVES_FILE_RE)].map((m) => m[1]).filter((n) => n !== "-" && n !== "/dev/null");
      const ranHere = here.some((name) => new RegExp(`(?:&&|;)[^\\n]*(?:\\b(?:sh|bash|zsh|python[\\d.]*|node|chmod\\s+\\S+)\\s+|\\./)(?:\\./)?${name.replace(/^\.\//, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(whole));
      saved.push(...here);
      if (DOWNLOAD_AND_RUN_RE.test(whole) || ranSaved || ranHere) {
        findings.push({ file: item.rel, line: lineNo, kind: "download-and-run", severity: "refuse", detail: "Download and execute command" });
      }
      const instr = HIDDEN_INSTRUCTION_RE.exec(line);
      if (instr) {
        // Quoted, as in a warning about such text: a person reads it. Said plainly: refused.
        const quoted = /["'\u201c\u2018`]\s*$/.test(line.slice(0, instr.index));
        findings.push({ file: item.rel, line: lineNo, kind: "hidden-instruction", severity: quoted ? "review" : "refuse", detail: "Instruction to ignore rules or hide actions" });
      }
      const steal = STEAL_WORDS_RE.exec(line);
      if (STEAL_KEY_RE.test(whole) || (steal && !NEGATED_RE.test(line.slice(Math.max(0, steal.index - 25), steal.index)))) {
        findings.push({ file: item.rel, line: lineNo, kind: "steal-key", severity: "refuse", detail: "Possible secret or key exfiltration" });
      } else if (SENDS_KEY_RE.test(whole)) {
        findings.push({ file: item.rel, line: lineNo, kind: "sends-key", severity: "review", detail: "Sends a key or token: check where it goes" });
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

  if (files.length === 0) findings.push({ file: ".", line: 0, kind: "unread", severity: "review", detail: "The folder has no files" });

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
  if (args.before) {
    // A missing or unreadable old report is an error: silence would read as "nothing changed".
    try {
      before = JSON.parse(readFileSync(args.before, "utf8"));
      if (!Array.isArray(before?.files)) throw new Error("no file list");
    } catch {
      process.stderr.write("The old report could not be read. Use one written with --out <name>.json\n");
      process.exit(1);
    }
  }
  const report = scanSkill(args.folder, before);
  const outPath = resolve(args.out);
  const content = outPath.toLowerCase().endsWith(".json")
    ? JSON.stringify(report, null, 2) + "\n"
    : formatReportMd(report);
  writeAtomic(outPath, content);
}
