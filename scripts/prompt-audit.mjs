#!/usr/bin/env node
// When a new model arrives, which prompts need a look (runway 208, part 1, #429).
// Pure code: no network, no model. Proposes only; edits nothing.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MODEL_VERSION_RE =
  /\b(?:(?:claude[-\s])?(?:opus|sonnet|haiku|fable|mythos)[-\s]\d+(?:[.-]\d+)?|(?:grok|qwen|deepseek|gemma|mistral|kimi|glm)[-\s]?v?\d+(?:\.\d+)?|claude[-\s]?(?:3|4)(?:[.\-\s]?\d)?(?:[-\s]?(?:opus|sonnet|haiku))?|opus[-\s]?\d+(?:\.\d+)?|sonnet[-\s]?\d+(?:\.\d+)?|haiku[-\s]?\d+(?:\.\d+)?|gpt[-\s]?\d+(?:\.\d+)?[a-z]?|gemini[-\s]?\d+(?:\.\d+)?(?:[-\s]?(?:pro|flash|ultra))?|o[134][-\s]?(?:mini|pro|preview)?|llama[-\s]?\d+(?:\.\d+)?)\b/i;
const LIMIT_ADVICE_RE =
  /\b(?:\d[\d,]*\s*k?\s*tokens?|context\s+window\s+of\s+\d+|can(?:not|'t)\s+(?:see|read|view)\s+images|can(?:not|'t)\s+browse)\b/i;
const SHOUTING_RE = /\b[A-Z]{3,}(?:\s+[A-Z]{3,}){1,}\b/;
const PROMPT_COMMENT_RE = /(?:#|\/\/|\*)\s*prompt:\s*(.+)$/i;

const RULE_STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "not", "are", "was", "were",
  "always", "never", "must", "should", "can", "may", "will", "you", "your", "when", "after",
  "before", "only", "all", "any", "each", "file", "files", "every",
]);

function ruleKeywords(line) {
  return [
    ...new Set(
      String(line || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !RULE_STOP.has(w)),
    ),
  ];
}

/** What an "always" or "never" is about: the first words after it, up to the end of that part of the sentence. */
function ruled(line) {
  const m = /\b(?:always|never)\b([^.;:!?|]*)/i.exec(line);
  return m ? ruleKeywords(m[1]).slice(0, 4) : [];
}
/** The same thing: the same first word (the verb), or two of the first four. */
const sameThing = (a, b) => a.length > 0 && b.length > 0 && (a[0] === b[0] || a.filter((w) => b.includes(w)).length >= 2);

function jaccard(a, b) {
  const sa = new Set(a);
  const sb = new Set(b);
  if (!sa.size || !sb.size) return 0;
  let both = 0;
  for (const w of sa) if (sb.has(w)) both++;
  return both / (sa.size + sb.size - both);
}

function collectFiles(root) {
  const found = [];
  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (
        e.name === "AGENTS.md" ||
        e.name === "CLAUDE.md" ||
        e.name === "SKILL.md" ||
        /\.(?:ts|tsx|js|mjs|py)$/i.test(e.name)
      ) {
        found.push(full);
      }
    }
  }
  walk(root);
  return found;
}

function isRuleDoc(relPath) {
  const base = relPath.split("/").pop();
  return base === "AGENTS.md" || base === "CLAUDE.md" || base === "SKILL.md";
}

/** Without the line number: a line added at the top of a file must not make every finding below it "new". */
function findingKey(f) {
  return `${f.kind}|${f.places.map((p) => p.file).sort().join(",")}|${f.detail}`;
}

/** Audit a folder without modifying any file. */
export function auditFolder(folder) {
  if (typeof folder !== "string" || !folder.trim() || !existsSync(folder)) {
    return { status: "could not read", findings: [] };
  }
  const root = resolve(folder);
  const files = collectFiles(root);
  const findings = [];
  const ruleEntries = [];
  const unreadable = [];
  if (files.length === 0) return { status: "not on record", findings: [], filesRead: 0, unreadable }; // nothing was looked at: not the same as nothing found

  for (const full of files) {
    const rel = relative(root, full).replace(/\\/g, "/");
    let raw;
    try {
      raw = readFileSync(full, "utf8");
    } catch {
      unreadable.push(rel);
      continue;
    }
    const lines = raw.split(/\r?\n/);
    const ruleDoc = isRuleDoc(rel);

    if (rel.endsWith("SKILL.md")) {
      const hasGotchas = lines.some((l) => /^#{1,3}\s+gotchas\b/i.test(l.trim()));
      if (!hasGotchas) {
        findings.push({
          kind: "missing-gotchas",
          places: [{ file: rel, line: 1 }],
          detail: "SKILL.md has no Gotchas section",
          suggestion: "propose only: add a short Gotchas section for known edge cases",
        });
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const line = lines[i];
      let textToCheck = null;
      if (ruleDoc) {
        textToCheck = line;
      } else {
        const cm = line.match(PROMPT_COMMENT_RE);
        if (cm) textToCheck = cm[1];
      }
      if (!textToCheck || !textToCheck.trim()) continue;

      const modelMatch = textToCheck.match(MODEL_VERSION_RE);
      if (modelMatch) {
        findings.push({
          kind: "model-version",
          places: [{ file: rel, line: lineNo }],
          detail: `names model version "${modelMatch[0]}"`,
          suggestion: "propose only: check whether this instruction still applies to the new model",
        });
      }

      const limitMatch = textToCheck.match(LIMIT_ADVICE_RE);
      if (limitMatch) {
        findings.push({
          kind: "limit-advice",
          places: [{ file: rel, line: lineNo }],
          detail: `mentions limit or capability "${limitMatch[0]}"`,
          suggestion: "propose only: confirm this limit still holds on the new model",
        });
      }

      if (SHOUTING_RE.test(textToCheck)) {
        const trimmed = textToCheck.trim();
        if (!/^[A-Z0-9 _:=/-]+$/.test(trimmed)) {
          findings.push({
            kind: "shouting",
            places: [{ file: rel, line: lineNo }],
            detail: `uses ALL CAPS emphasis: "${trimmed.slice(0, 80)}"`,
            suggestion: "propose only: rewrite calmly in sentence case",
          });
        }
      }

      const lower = textToCheck.toLowerCase();
      const furniture = ruleDoc && /^\s*(?:#|\|)/.test(textToCheck); // a heading or a table row is not a rule
      if (!furniture && /\b(?:always|never)\b/.test(lower)) {
        const cleaned = textToCheck.replace(/^[-*]\s*/, "").trim();
        ruleEntries.push({
          file: rel,
          line: lineNo,
          text: cleaned,
          polarity: /\b(always|never)\b/.exec(lower)[1],
          about: ruled(textToCheck),
          keywords: ruleKeywords(cleaned),
        });
      } else if (ruleDoc && /^[-*]\s+/.test(textToCheck.trim())) {
        const cleaned = textToCheck.replace(/^[-*]\s*/, "").trim();
        const kws = ruleKeywords(cleaned);
        if (kws.length >= 2) {
          ruleEntries.push({ file: rel, line: lineNo, text: cleaned, polarity: "neutral", keywords: kws });
        }
      }
    }
  }

  // Pairwise check: duplicate rules across two files, and maybe-contradictions (always vs never).
  const dupSeen = new Set();
  const contraSeen = new Set();
  for (let i = 0; i < ruleEntries.length; i++) {
    for (let j = i + 1; j < ruleEntries.length; j++) {
      const a = ruleEntries[i];
      const b = ruleEntries[j];
      if (!a.keywords.length || !b.keywords.length) continue;
      const sim = jaccard(a.keywords, b.keywords);
      if (
        (a.polarity === "always" && b.polarity === "never") ||
        (a.polarity === "never" && b.polarity === "always")
      ) {
        if (sameThing(a.about, b.about)) {
          const key = `${a.file}:${a.line}|${b.file}:${b.line}`;
          if (!contraSeen.has(key)) {
            contraSeen.add(key);
            findings.push({
              kind: "maybe-contradiction",
              places: [
                { file: a.file, line: a.line },
                { file: b.file, line: b.line },
              ],
              detail: `maybe contradicts: "${a.text}" vs "${b.text}"`,
              suggestion: "propose only: let a person judge whether these two rules conflict",
            });
          }
        }
        continue;
      }
      if (
        a.file !== b.file &&
        a.polarity === b.polarity &&
        (sim >= 0.6 || a.text.toLowerCase() === b.text.toLowerCase())
      ) {
        const key = `${a.file}:${a.line}|${b.file}:${b.line}`;
        if (!dupSeen.has(key)) {
          dupSeen.add(key);
          findings.push({
            kind: "duplicate-rule",
            places: [
              { file: a.file, line: a.line },
              { file: b.file, line: b.line },
            ],
            detail: `same rule appears in two files: "${a.text}"`,
            suggestion: "propose only: keep the rule in one place and link to it",
          });
        }
      }
    }
  }

  return { status: findings.length > 0 ? "ok" : unreadable.length ? "could not read" : "nothing found", findings, filesRead: files.length - unreadable.length, unreadable };
}

/** Compare an old audit report against a new one. */
export function diffReports(oldReport, newReport) {
  const oldMap = new Map((oldReport?.findings || []).map((f) => [findingKey(f), f]));
  const newMap = new Map((newReport?.findings || []).map((f) => [findingKey(f), f]));
  const added = [];
  const resolved = [];
  for (const [k, f] of newMap.entries()) if (!oldMap.has(k)) added.push(f);
  for (const [k, f] of oldMap.entries()) if (!newMap.has(k)) resolved.push(f);
  return { added, resolved };
}

export function formatReport(report, diff = null) {
  if (!report || report.status === "could not read") return "could not read\n";
  if (report.status === "not on record") return "no prompt files here, so nothing was checked\n";
  if (report.status === "nothing found" && !diff) return "nothing found\n";
  const lines = [];
  const where = (f) => f.places.map((p) => `${p.file}:${p.line}`).join(", ");
  if (diff) {
    lines.push(`New findings: ${diff.added.length}`);
    for (const f of diff.added) lines.push(`+ [${f.kind}] ${where(f)} — ${f.detail} (${f.suggestion})`);
    lines.push(`Resolved findings: ${diff.resolved.length}`);
    for (const f of diff.resolved) lines.push(`- [${f.kind}] ${where(f)} — ${f.detail}`);
    return lines.join("\n") + "\n";
  }
  if (report.unreadable?.length) lines.push(`could not read: ${report.unreadable.join(", ")}`);
  for (const f of report.findings) {
    lines.push(`- [${f.kind}] ${where(f)}: ${f.detail} (${f.suggestion})`);
  }
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const out = { folder: null, out: null, since: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") out.out = argv[++i] ?? null;
    else if (a === "--since") out.since = argv[++i] ?? null;
    else if (!out.folder) out.folder = a;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.folder) {
    console.error("usage: node scripts/prompt-audit.mjs <folder> [--out <file>] [--since <old.json>]");
    process.exitCode = 1;
    return;
  }
  const report = auditFolder(args.folder);
  if (report.status === "could not read") {
    console.error("could not read folder");
    process.exitCode = 1;
    return;
  }
  let diff = null;
  if (args.since) {
    if (!existsSync(args.since)) {
      console.error("could not read old report: file not found");
      process.exitCode = 1;
      return;
    }
    try {
      const oldReport = JSON.parse(readFileSync(args.since, "utf8"));
      if (!Array.isArray(oldReport?.findings)) throw new Error("not a report"); // else every finding would look new
      diff = diffReports(oldReport, report);
    } catch {
      console.error("could not read old report");
      process.exitCode = 1;
      return;
    }
  }
  const output =
    args.out && args.out.endsWith(".json")
      ? JSON.stringify(diff ? { ...report, diff } : report, null, 2) + "\n"
      : formatReport(report, diff);
  if (args.out) writeFileSync(args.out, output, "utf8");
  else process.stdout.write(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
