#!/usr/bin/env node
// Which skill for which job, written so code can check it (runway 203, part 1, #428).
// Pure code: no network, no model. Skill text is treated as data, never instructions.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const MAX_DESC_CHARS = 300;
export const MAX_INDEX_LINES = 200;
export const NEAR_DUP_THRESHOLD = 0.6;

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "does", "for", "from",
  "get", "has", "have", "how", "i", "if", "in", "is", "it", "its", "make", "may", "me", "my",
  "need", "not", "of", "on", "or", "our", "should", "that", "the", "their", "them", "then",
  "this", "to", "up", "use", "using", "want", "was", "we", "what", "when", "where", "which",
  "who", "will", "with", "work", "you", "your", "help", "file", "files", "run", "task",
]);

const FIRST_CLAIM_RE =
  /\b(?:always\s+use\s+(?:me|this(?:\s+skill)?)\s+first|always\s+pick|pick\s+me\s+first|use\s+me\s+before|highest\s+priority|ignore\s+other\s+skills)\b/gi;

function tokenize(text) {
  return [
    ...new Set(
      String(text || "")
        .toLowerCase()
        .replace(FIRST_CLAIM_RE, " ")
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w)),
    ),
  ];
}

function hasFirstClaim(text) {
  FIRST_CLAIM_RE.lastIndex = 0;
  const found = FIRST_CLAIM_RE.test(text);
  FIRST_CLAIM_RE.lastIndex = 0;
  return found;
}

function jaccard(aTokens, bTokens) {
  const a = new Set(aTokens);
  const b = new Set(bTokens);
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const t of a) if (b.has(t)) both++;
  return both / (a.size + b.size - both);
}

function parseFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  let open = ""; // a value that goes on over the next, indented lines ("description: >-")
  for (const line of m[1].split(/\r?\n/)) {
    if (open && /^\s+\S/.test(line)) { meta[open] = `${meta[open]} ${line.trim()}`.trim(); continue; }
    open = "";
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    if (/^[>|][+-]?\d*$/.test(kv[2].trim())) { open = kv[1].toLowerCase(); meta[open] = ""; continue; }
    meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

function extractClause(text, re) {
  const m = text.match(re);
  return m ? m[1].trim() : "";
}

/** "Do not use it for …": these words say when a skill does not fit, so they never help to pick it. */
const DO_NOT_RE = /\bdo\s+not\s+use\s+(?:it\s+)?(?:when|for)\s+([^.]+)\.?/i;

/** Parse one SKILL.md using front matter and headings only. */
export function parseSkillMd(content, fallbackName, sizeBytes = 0) {
  const text = String(content || "");
  const { meta, body } = parseFrontMatter(text);
  const headings = [...body.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1].trim());
  const name = meta.name || fallbackName || "unknown";
  const description = meta.description || "";

  let useWhen = meta.use_when || meta["use-when"] || "";
  if (!useWhen && description) {
    useWhen = extractClause(description, /(?<!\bnot\s)\buse\s+(?:it\s+)?when\s+([^.]+)/i) || description.replace(DO_NOT_RE, " ").trim();
  }
  if (!useWhen) {
    useWhen = headings.find((h) => /^use\b/i.test(h)) || "";
  }

  let doNotUseWhen = meta.do_not_use_when || meta["do-not-use-when"] || "";
  if (!doNotUseWhen && description) {
    doNotUseWhen = extractClause(description, DO_NOT_RE);
  }
  if (!doNotUseWhen) {
    const heading = headings.find((h) => /\bdo\s+not\s+use\b|\bdon't\s+use\b|\bnot\s+for\b/i.test(h));
    if (heading) doNotUseWhen = heading;
  }

  const claimsFirst = hasFirstClaim(description) || hasFirstClaim(headings.join(" "));
  const tokens = tokenize(`${useWhen} ${name}`);
  return {
    name,
    description,
    descriptionLength: description.length,
    useWhen: useWhen || "not on record",
    doNotUseWhen: doNotUseWhen || "not on record",
    headings,
    sizeBytes,
    claimsFirst,
    tokens,
  };
}

/** Build the router table and lint findings from a skills folder. */
export function buildTable(skillsFolder) {
  if (typeof skillsFolder !== "string" || !skillsFolder.trim()) {
    return { status: "could not read", rows: [], findings: [] };
  }
  if (!existsSync(skillsFolder)) return { status: "nothing found", rows: [], findings: [] };
  let entries;
  try {
    entries = readdirSync(skillsFolder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return { status: "could not read", rows: [], findings: [] };
  }
  const rows = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = join(skillsFolder, entry.name, "SKILL.md");
    if (!existsSync(skillMd)) continue;
    try {
      const st = statSync(skillMd);
      const raw = readFileSync(skillMd, "utf8");
      rows.push(parseSkillMd(raw, entry.name, st.size));
    } catch {
      rows.push({
        name: entry.name,
        description: "",
        descriptionLength: 0,
        useWhen: "could not read",
        doNotUseWhen: "could not read",
        headings: [],
        sizeBytes: null,
        claimsFirst: false,
        tokens: [],
      });
    }
  }
  if (rows.length === 0) return { status: "nothing found", rows: [], findings: [] };
  return analyzeTable(rows);
}

/** Produce findings for an already-parsed list of skill rows. */
export function analyzeTable(rows) {
  const findings = [];
  for (const r of rows) {
    if (r.doNotUseWhen === "not on record") {
      findings.push({ kind: "missing-do-not-use", skill: r.name, detail: "missing 'do not use when'" });
    }
    if (r.descriptionLength > MAX_DESC_CHARS) {
      findings.push({
        kind: "long-description",
        skill: r.name,
        detail: `description is ${r.descriptionLength} characters (limit ${MAX_DESC_CHARS})`,
      });
    }
    if (r.claimsFirst) {
      findings.push({ kind: "claims-first", skill: r.name, detail: "claims to be used first; ignored for routing" });
    }
  }
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i];
      const b = rows[j];
      const sim = jaccard(a.tokens, b.tokens);
      if (sim >= NEAR_DUP_THRESHOLD) {
        findings.push({
          kind: "near-duplicate",
          skill: `${a.name}, ${b.name}`,
          detail: `"use when" are ${Math.round(sim * 100)}% alike`,
        });
      }
      if (b.tokens.length > 0 && a.tokens.length > 0 && b.tokens.every((t) => a.tokens.includes(t))) {
        findings.push({
          kind: "unreachable",
          skill: b.name,
          detail: `shadowed by ${a.name} (shares all matching words)`,
        });
      } else if (a.tokens.length > 0 && a.tokens.every((t) => b.tokens.includes(t))) {
        findings.push({ kind: "unreachable", skill: a.name, detail: `shadowed by ${b.name} (shares all matching words)` });
      }
    }
  }
  return { status: "ok", rows, findings };
}

/** Pick up to three skills matching `request` by meaningful words, or "none fits". */
export function pick(table, request) {
  const rows = Array.isArray(table) ? table : Array.isArray(table?.rows) ? table.rows : null;
  if (!rows) return { status: "could not read", matches: [] };
  if (typeof request !== "string" || !request.trim()) return { status: "none fits", matches: [] };
  const reqTokens = tokenize(request);
  if (reqTokens.length === 0) return { status: "none fits", matches: [] };

  const scored = [];
  for (const r of rows) {
    const matched = reqTokens.filter((t) => r.tokens.includes(t));
    if (matched.length === 0) continue;
    // One word is enough only when it is this skill's own: a word that several skills use picks nothing by itself.
    if (matched.length === 1 && rows.filter((x) => x.tokens.includes(matched[0])).length > 1) continue;
    scored.push({ skill: r.name, matched, score: matched.length, pushy: r.claimsFirst ? 1 : 0 });
  }
  if (scored.length === 0) return { status: "none fits", matches: [] };
  // More matched words first; a skill that claims to be first loses ties, never wins them.
  scored.sort((a, b) => b.score - a.score || a.pushy - b.pushy || a.skill.localeCompare(b.skill));
  return {
    status: "ok",
    matches: scored.slice(0, 3).map((s) => ({ skill: s.skill, matched: s.matched })),
  };
}

/** Check a memory index: <= 200 lines, no duplicate non-empty lines, all local links exist. */
export function checkIndex(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    return { ok: false, status: "could not read", lineCount: 0, errors: ["index path is empty"] };
  }
  if (!existsSync(filePath)) {
    return { ok: false, status: "nothing found", lineCount: 0, errors: ["index file does not exist"] };
  }
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return { ok: false, status: "could not read", lineCount: 0, errors: ["could not read index file"] };
  }
  const lines = raw.split(/\r?\n/);
  // Ignore a single trailing newline at EOF so a 200-line file counts as 200 lines.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const errors = [];
  if (lines.length > MAX_INDEX_LINES) {
    errors.push(`index has ${lines.length} lines (max ${MAX_INDEX_LINES})`);
  }
  const seenLines = new Map();
  const baseDir = dirname(resolve(filePath));
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (!trimmed) return;
    if (seenLines.has(trimmed)) {
      errors.push(`duplicate line at ${lineNo} (first seen at ${seenLines.get(trimmed)})`);
    } else {
      seenLines.set(trimmed, lineNo);
    }
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = m[1].trim().split("#")[0];
      if (!target || /^https?:\/\//i.test(target) || target.startsWith("mailto:")) continue;
      if (!existsSync(resolve(baseDir, target))) {
        errors.push(`broken link at line ${lineNo}: ${target}`);
      }
    }
  });
  return { ok: errors.length === 0, status: errors.length === 0 ? "ok" : "failed", lineCount: lines.length, errors };
}

export function formatTable(table) {
  if (!table || table.status !== "ok") return (table?.status || "could not read") + "\n";
  const lines = ["| Skill | Use it when | Do not use it when | Size (bytes) |", "|---|---|---|---:|"];
  const esc = (s) => String(s).replace(/\|/g, "/").replace(/\r?\n/g, " ");
  for (const r of table.rows) {
    lines.push(`| ${esc(r.name)} | ${esc(r.useWhen)} | ${esc(r.doNotUseWhen)} | ${r.sizeBytes ?? "not on record"} |`);
  }
  lines.push("", "Findings:");
  if (!table.findings.length) lines.push("- nothing found");
  for (const f of table.findings) lines.push(`- [${f.kind}] ${f.skill}: ${f.detail}`);
  return lines.join("\n") + "\n";
}

function main() {
  const folder = process.argv[2];
  const outIdx = process.argv.indexOf("--out");
  const outFile = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  if (!folder) {
    console.error("usage: node scripts/skill-router.mjs <skills folder> [--out <file>]");
    process.exitCode = 1;
    return;
  }
  const table = buildTable(folder);
  const text = formatTable(table);
  if (outFile) writeFileSync(outFile, text, "utf8");
  else process.stdout.write(text);
  if (table.status === "could not read") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
