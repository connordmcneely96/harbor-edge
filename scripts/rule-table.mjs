#!/usr/bin/env node
// Rule table (runway 283, part 1).
// Reads the rules in AGENTS.md and writes a table: the rule, what enforces it (code, test, workflow or nothing), where,
// and whether it changed from the last page. A file enforces a rule only through a comment `enforces: <rule id>`.
// A mark naming a missing rule is listed as "points at nothing". A rule's id comes from its words; a reworded rule
// with most words alike shows as changed, not as a new one and a lost one.
//
// One past mistake record:
//   { kind: string, where?: string, input?: string, wrong?: string, right?: string,
//     caught?: boolean | null, shownFailing?: boolean | null }
// `caught` = a check now catches it; `shownFailing` = a check was shown failing on the real mistake.
// Missing or null is "not on record"; a wrong type is "could not read". Neither is 0 or empty.
// mistakes(list) groups by kind from the second time; answerKey(list) makes one row per record.
// It only proposes: it changes no rule, deletes nothing, and never proposes removing a safety rule.
// Node only: no network, no model. `node scripts/rule-table.mjs [--out page.md]`.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractRules } from "./rules-files.mjs";
import { alike } from "../src/rule-from-mistake.ts";

const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".sh", ".yml", ".yaml", ".py", ".toml"]);
const SAME_AT = 0.6;
const NOTHING = "nothing", NOT_ON_RECORD = "not on record", COULD_NOT_READ = "could not read";
const FIX_ORDER = [
  { level: "code", text: "change the code so it can't happen" },
  { level: "type", text: "a type" },
  { level: "check", text: "a lint rule or test whose message says what to do" },
  { level: "words", text: "words" },
];

const flat = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const ruleId = (text) => `r-${createHash("sha1").update(flat(text)).digest("hex").slice(0, 8)}`;

function commentSpans(content, file) {
  const ext = file.toLowerCase().slice(file.lastIndexOf("."));
  const spans = [];
  if ([".md", ".markdown", ".html", ".htm"].includes(ext)) {
    for (const m of content.matchAll(/<!--([\s\S]*?)-->/g)) spans.push({ line: content.slice(0, m.index).split("\n").length, text: m[1] });
    return spans;
  }
  const hash = [".yml", ".yaml", ".sh", ".toml", ".py"].includes(ext), lineMark = hash ? "#" : "//";
  let i = 0, line = 1, quote = "";
  while (i < content.length) {
    const c = content[i], n = content[i + 1];
    if (c === "\n") { line++; quote = ""; i++; continue; }
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; i++; continue; }
    if (!hash && c === "/" && n === "*") {
      const end = content.indexOf("*/", i + 2), stop = end < 0 ? content.length : end + 2;
      spans.push({ line, text: content.slice(i + 2, end < 0 ? content.length : end) });
      line += (content.slice(i, stop).match(/\n/g) ?? []).length;
      i = stop;
    } else if (c === "'" || c === '"' || c === "`") { quote = c; i++; }
    else if (content.startsWith(lineMark, i)) {
      const end = content.indexOf("\n", i), stop = end < 0 ? content.length : end;
      spans.push({ line, text: content.slice(i + lineMark.length, stop) });
      i = stop;
    } else i++;
  }
  return spans;
}

const kindOf = (p) =>
  /^\.github\/workflows\//.test(p) ? "workflow"
  : /(^|\/)test\//.test(p) || /\.(test|spec)\.[^.]+$/.test(p) ? "test" : "code";

function listSourceFiles(root) {
  const out = [], unreadable = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); }
    catch (e) { unreadable.push({ path: relative(root, dir).replace(/\\/g, "/") || ".", reason: String(e?.code ?? e) }); return; }
    for (const e of entries) {
      if ([".git", "node_modules", ".wrangler"].includes(e.name)) continue;
      const full = join(dir, e.name), rel = relative(root, full).replace(/\\/g, "/");
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && rel !== "setup.sh") {
        const dot = e.name.lastIndexOf(".");
        if (dot >= 0 && SOURCE_EXTS.has(e.name.slice(dot).toLowerCase())) out.push(rel);
      }
    }
  };
  walk(root);
  return { files: out, unreadable };
}

function scanMarks(root, files) {
  const marks = [], unreadable = [];
  for (const file of files) {
    let content;
    try { content = readFileSync(join(root, file), "utf8"); }
    catch (e) { unreadable.push({ path: file, reason: String(e?.code ?? e) }); continue; }
    if (!content.includes("enforces:")) continue;
    for (const span of commentSpans(content, file))
      for (const m of span.text.matchAll(/\benforces:\s*([A-Za-z0-9][A-Za-z0-9._-]*)/g))
        marks.push({ id: m[1], file, line: span.line, kind: kindOf(file) });
  }
  return { marks, unreadable };
}

export function ruleTable(rulesText, marks = [], previous = null) {
  const base = { status: "checked", rows: [], broken: [], gone: [], unreadable: [] };
  if (rulesText === null || rulesText === undefined) return { ...base, status: "not_on_record", why: "AGENTS.md text was not given." };
  if (typeof rulesText !== "string") return { ...base, status: "could_not_read", why: "AGENTS.md text is not a string." };
  if (marks !== null && marks !== undefined && !Array.isArray(marks)) return { ...base, status: "could_not_read", why: "marks are not a list." };
  const rules = [], seen = new Set();
  for (const r of extractRules(rulesText)) {
    const id = ruleId(r.text);
    if (!seen.has(id)) { seen.add(id); rules.push({ id, text: r.text.trim(), whole: typeof r.whole === "string" ? r.whole.trim() : r.text.trim(), line: r.line }); }
  }
  const known = new Set(rules.map((r) => r.id)), byRule = new Map(), broken = [];
  for (const m of Array.isArray(marks) ? marks : []) {
    if (!m || typeof m.id !== "string" || typeof m.file !== "string") continue;
    if (!known.has(m.id)) { broken.push({ id: m.id, file: m.file, line: Number.isInteger(m.line) ? m.line : 0, reason: "points at nothing" }); continue; }
    if (!byRule.has(m.id)) byRule.set(m.id, { kinds: new Set(), where: new Set() });
    const slot = byRule.get(m.id);
    slot.kinds.add(typeof m.kind === "string" && m.kind ? m.kind : "code");
    slot.where.add(`${m.file}${Number.isInteger(m.line) ? `:${m.line}` : ""}`);
  }
  const prev = Array.isArray(previous) ? previous.filter((p) => p && typeof p.id === "string" && typeof p.text === "string") : null;
  // Rules that did not change keep their place first, so a new rule can never be taken for a reworded copy of one.
  const usedPrev = new Set((prev ?? []).filter((p) => known.has(p.id)).map((p) => p.id)), renamed = new Map();
  const rows = rules.map((r) => {
    const slot = byRule.get(r.id);
    let change = NOT_ON_RECORD;
    if (prev) {
      change = "new";
      if (usedPrev.has(r.id)) change = "same";
      else {
        let best = null, score = 0;
        for (const p of prev) {
          if (usedPrev.has(p.id)) continue;
          const s = alike(r.text, p.text);
          if (s >= SAME_AT && s > score) { best = p; score = s; }
        }
        if (best) { usedPrev.add(best.id); renamed.set(best.id, r.id); change = `changed from ${best.id}`; }
      }
    }
    return { ...r, enforcedBy: slot ? [...slot.kinds].sort().join(", ") : NOTHING, where: slot ? [...slot.where].sort().join(", ") : NOTHING, change };
  });
  for (const b of broken) if (renamed.has(b.id)) b.reason = `points at nothing: that rule was reworded and is now ${renamed.get(b.id)}`;
  const gone = (prev ?? []).filter((p) => !usedPrev.has(p.id)).map((p) => ({ id: p.id, text: p.text }));
  return { status: rules.length ? "checked" : "nothing_found", rows, broken, gone, unreadable: [] };
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();

const UNGUARDED_TOP = "Rules only words keep (nothing enforces them). Each needs a check, strongest fix first: change the code so it can't happen, then a type, then a test or lint rule whose message says what to do, then a skill, then a person.";

/** The one unguarded rule to turn into a check next: the first that quotes a code pattern with brackets (a scan can find it), else one that names code, else the first. */
export function nextCheck(rows) {
  const open = (Array.isArray(rows) ? rows : []).filter((r) => r && r.enforcedBy === NOTHING);
  return open.find((r) => /`[^`]*\([^`]*\)[^`]*`/.test(r.text)) ?? open.find((r) => /`[^`]+`/.test(r.text)) ?? open[0] ?? null;
}

export function formatRuleTable(a) {
  if (!a || a.status === "not_on_record") return `Rule table: ${NOT_ON_RECORD}: ${a?.why ?? "no rules text"}.\n`;
  if (a.status === "could_not_read" && !a.rows?.length) return `Rule table: ${COULD_NOT_READ}: ${a.why ?? "bad input"}.\n`;
  const lines = ["# Rule table", "", "Made by `node scripts/rule-table.mjs --out docs/rule-table.md`. A file keeps a rule only with a comment `enforces: <rule id>`; `npm test` fails when a mark names a rule that is gone. A rule with no mark is not a failure. Rules kept in `.github/` or `.claude/` are not marked here (those folders are off limits to builders); a person marks them.", ""];
  const open = (a.rows ?? []).filter((r) => r.enforcedBy === NOTHING);
  if (open.length) {
    lines.push(`## Only words keep these (${open.length})`, "", UNGUARDED_TOP, "");
    for (const r of open) lines.push(`- \`${r.id}\` ${cell(r.whole ?? r.text)}`);
    const n = nextCheck(a.rows);
    lines.push("", `Turn into a check next: \`${n.id}\` (AGENTS.md line ${n.line}).`, "", "## All rules", "");
  } else if ((a.rows ?? []).length) lines.push("## All rules", "", "Every rule found has a mark.", "");
  lines.push("| Rule id | Rule | Whole sentence | Enforced by | Where | Change | AGENTS.md line |", "| --- | --- | --- | --- | --- | --- | --- |");
  if (a.status === "nothing_found") lines.push(`| ${NOTHING} | nothing found | ${NOTHING} | ${NOTHING} | ${NOTHING} | ${NOT_ON_RECORD} | ${NOTHING} |`);
  for (const r of a.rows ?? []) lines.push(`| ${cell(r.id)} | ${cell(r.text)} | ${cell(r.whole ?? r.text)} | ${cell(r.enforcedBy)} | ${cell(r.where)} | ${cell(r.change)} | ${cell(r.line)} |`);
  if (a.broken?.length) {
    lines.push("", "Marks that point at nothing:");
    for (const b of a.broken) lines.push(`- \`${b.id}\` at ${b.file}:${b.line} ${b.reason}.`);
  }
  if (a.gone?.length) {
    lines.push("", "On the last page, no longer in AGENTS.md:");
    for (const g of a.gone) lines.push(`- \`${g.id}\` ${cell(g.text)}`);
  }
  if (a.unreadable?.length) lines.push("", `Could not read: ${a.unreadable.map((u) => `${u.path} (${u.reason})`).join(", ")}. That is not "nothing".`);
  return lines.join("\n") + "\n";
}

function parsePage(md) {
  const rows = [];
  for (const line of String(md).split(/\r?\n/)) {
    if (!/^\|\s*r-[0-9a-f]+\s*\|/.test(line)) continue;
    const parts = line.replace(/\\\|/g, "\u0000").split("|").map((p) => p.replace(/\u0000/g, "|").trim());
    if (parts[1] && parts[2]) rows.push({ id: parts[1], text: parts[2] });
  }
  return rows;
}

export function readRuleTable({ cwd = ".", previousPath = null } = {}) {
  let agents;
  try { agents = readFileSync(join(cwd, "AGENTS.md"), "utf8"); }
  catch (e) {
    if (e?.code === "ENOENT") return { status: "nothing_found", why: "AGENTS.md not found.", rows: [], broken: [], unreadable: [] };
    return { status: "could_not_read", why: `could not read AGENTS.md (${e?.code ?? e})`, rows: [], broken: [], unreadable: [] };
  }
  let previous = null;
  if (previousPath) {
    try { previous = parsePage(readFileSync(previousPath, "utf8")); }
    catch (e) {
      if (e?.code !== "ENOENT") return { status: "could_not_read", why: `could not read ${previousPath} (${e?.code ?? e})`, rows: [], broken: [], unreadable: [] };
    }
  }
  const listed = listSourceFiles(cwd), scanned = scanMarks(cwd, listed.files);
  const out = ruleTable(agents, scanned.marks, previous);
  out.unreadable = [...listed.unreadable, ...scanned.unreadable];
  if (out.unreadable.length && out.status === "checked") out.status = "could_not_read";
  return out;
}

const textFor = (v) => (typeof v === "string" ? v.trim() : null);
const yesNo = (v) => (v === undefined || v === null ? NOT_ON_RECORD : v ? "yes" : "no");

function bad(list) {
  if (list === null || list === undefined) return { status: "not_on_record", why: "no mistakes on record" };
  if (!Array.isArray(list)) return { status: "could_not_read", why: "the mistakes list is not a list" };
  if (!list.length) return { status: "nothing_found", why: "no mistakes found" };
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m || typeof m !== "object" || Array.isArray(m)) return { status: "could_not_read", why: `mistake ${i} is not a record` };
    if (typeof m.kind !== "string" || !m.kind.trim()) return { status: "could_not_read", why: `mistake ${i} has no kind` };
    for (const k of ["where", "input", "wrong", "right"]) if (m[k] !== undefined && m[k] !== null && typeof m[k] !== "string") return { status: "could_not_read", why: `mistake ${i} ${k} is not text` };
    for (const k of ["caught", "shownFailing"]) if (m[k] !== undefined && m[k] !== null && typeof m[k] !== "boolean") return { status: "could_not_read", why: `mistake ${i} ${k} is not true, false or null` };
  }
  return null;
}

export function mistakes(list) {
  const invalid = bad(list);
  if (invalid) return { ...invalid, groups: [] };
  const byKind = new Map();
  for (const m of list) {
    const kind = m.kind.trim();
    if (!byKind.has(kind)) byKind.set(kind, { kind, count: 0, where: new Set() });
    const g = byKind.get(kind), w = textFor(m.where);
    g.count++;
    if (w) g.where.add(w);
  }
  const groups = [...byKind.values()].filter((g) => g.count >= 2)
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
    .map((g) => ({ kind: g.kind, count: g.count, where: [...g.where].sort(), whereStatus: g.where.size ? "on_record" : "not_on_record",
      fixKind: FIX_ORDER[0].level, fix: FIX_ORDER[0].text, tryNext: FIX_ORDER.slice(1).map((f) => f.text) }));
  return { status: "checked", groups };
}

export function answerKey(list) {
  const invalid = bad(list);
  if (invalid) return { ...invalid, rows: [] };
  const rows = list.map((m) => ({ input: textFor(m.input) || NOT_ON_RECORD, wrong: textFor(m.wrong) || NOT_ON_RECORD,
    right: textFor(m.right) || NOT_ON_RECORD, caught: yesNo(m.caught), shownFailing: yesNo(m.shownFailing) }));
  return { status: "checked", rows };
}

export function main(argv, { cwd = process.cwd(), log = console } = {}) {
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") { out = argv[++i] ?? null; if (!out) { log.error("--out needs a file."); return 2; } }
    else { log.error(`Unknown option: ${argv[i]}`); return 2; }
  }
  const outPath = out ? resolve(cwd, out) : null;
  const a = readRuleTable({ cwd, previousPath: outPath }), text = formatRuleTable(a);
  if (outPath) {
    try { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, text, "utf8"); }
    catch (e) { log.error(`Could not write ${out}: ${e?.code ?? e}`); return 2; }
  } else log.log(text);
  return a.status === "could_not_read" ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
