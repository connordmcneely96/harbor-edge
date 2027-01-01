// Runway 282, part 2: every pull request shows its risk (low, medium or high) and one card, so the risky ones are read first.
//
// Harbor runs this from the deployed copy of main (like src/guard.ts), so a pull request can't edit its judge. It only sorts:
// it blocks nothing, approves nothing, and low risk never merges by itself.
// The rules are the same as scripts/risk-label.mjs (part 1). Harbor's Worker can't import a script, so test/risk.test.ts runs
// both over the same cases and over every protected path: if they drift, that test fails.
// Three different answers, never turned into one another: "could not compare" (unreadable), "nothing found" (no files),
// and a label. "Not on record" is a missing note on the card, not a risk.

export interface RiskFile { filename: string; previous_filename?: string; additions?: number; deletions?: number; status?: string }
export type Risk = "low" | "medium" | "high";
export interface RiskReason { file: string; reason: string }
export type RiskResult =
  | { status: "ok"; label: Risk; reasons: RiskReason[]; countedLines: number; setupShLinesLeftOut: number }
  | { status: "could not compare" | "nothing found"; label: null; reasons: RiskReason[]; countedLines: number; setupShLinesLeftOut: number };

export const MARK = "<!-- harbor-risk-card -->";
export const HIGH_LINE_THRESHOLD = 400;
export const RISK_LABELS: Record<Risk, string> = { low: "risk: low", medium: "risk: medium", high: "risk: high" };
export const isRiskLabel = (name: unknown): boolean => typeof name === "string" && Object.values(RISK_LABELS).includes(name);

// Copy of PROTECTED in scripts/protected-paths.mjs. test/risk.test.ts checks every entry against the script.
export const PROTECTED_FILES: string[] = [
  "harbor.config.env", "wrangler.toml", "wrangler.json", "wrangler.jsonc", "scripts/protected-paths.mjs", "scripts/check-embeds.mjs",
  "scripts/risk-label.mjs", "scripts/skills-gate.mjs", "src/guard.ts", "src/spec.ts", "src/tool-gate.ts", "src/decision-gate.ts",
  "src/command-rules.ts", "src/loop-guard.ts", "src/provider-rules.ts", "src/contract.ts", "src/merge.ts", "src/admission.ts",
  "src/breaker.ts", "src/seat-rights.ts", "src/needs-person.ts", "scripts/dispatch.mjs", "setup.sh",
];
const PROTECTED_FOLDERS = ["skills/", ".claude/", ".github/"];
const PROTECTED_NAMES = ["claude.md", "agents.md"];

function protectedKey(p: string): string {
  return p.normalize("NFKC").replace(/​|‌|‍|﻿/g, "").replace(/\\/g, "/").replace(/^\.\/+/, "").trim().toLowerCase();
}
function matchProtected(raw: string): boolean {
  const n = protectedKey(raw);
  if (!n) return false;
  if (PROTECTED_FILES.includes(n)) return true;
  if (PROTECTED_FOLDERS.some((f) => n.startsWith(f) || n === f.slice(0, -1))) return true;
  return PROTECTED_NAMES.includes(n.split("/").pop() ?? "");
}
const TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__)\//i;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
// Copy of isGrader in scripts/grader-lock.mjs.
const isGrader = (p: string) => TEST_PATH_RE.test(p) || TEST_FILE_RE.test(p) || /^scripts\/[^/]*(?:check|gate|guard|verdict|verify|lint|audit|lock)[^/]*\.[cm]?js$/i.test(p) || /^\.github\/workflows\//.test(p);

const HIGH_PATH_PATTERNS: { code?: boolean; re: RegExp; reason: string }[] = [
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

const norm = (raw: unknown) => String(raw ?? "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
function wordsOrLooksOnly(path: string): boolean {
  const p = norm(path).toLowerCase();
  if (!p) return false;
  return p === "license" || p === "licence" || p === "readme" || LOW_EXT_RE.test(p);
}
const cant = (why: string): RiskResult => ({ status: "could not compare", label: null, reasons: [{ file: ".", reason: why }], countedLines: 0, setupShLinesLeftOut: 0 });
const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);

/**
 * Risk of a change from its files. `truncated`: GitHub lists at most 3000 files, so a list that was cut can still say high,
 * but never low or medium: the rest was not read.
 */
export function classify(files: RiskFile[] | null | undefined, truncated = false): RiskResult {
  if (!Array.isArray(files)) return cant("could not read change list");
  if (files.length === 0) return truncated ? cant("the change list was cut") : { status: "nothing found", label: null, reasons: [], countedLines: 0, setupShLinesLeftOut: 0 };
  for (const e of files) if (!e || typeof e !== "object" || typeof e.filename !== "string") return cant("malformed file entry");
  const copies = files.some((e) => norm(e.filename) === "setup.sh") && files.some((e) => norm(e.filename).startsWith("src/"));
  const reasons: RiskReason[] = [];
  let hasHigh = false, allLow = true, counted = 0, left = 0;
  for (const e of files) {
    const curr = norm(e.filename), prev = e.previous_filename ? norm(e.previous_filename) : null;
    const added = count(e.additions), removed = count(e.deletions);
    if (curr === "setup.sh") left += added + removed; else counted += added + removed;
    const names = prev && prev !== curr ? [prev, curr] : [curr];
    for (const name of names) {
      if (!name) continue;
      if (!(name === "setup.sh" && copies) && matchProtected(name)) { hasHigh = true; reasons.push({ file: name, reason: "Protected file or gate" }); }
      if (isGrader(name) && !TEST_PATH_RE.test(name) && !TEST_FILE_RE.test(name)) { hasHigh = true; reasons.push({ file: name, reason: "Touches a gate, check, or workflow" }); }
      for (const pat of HIGH_PATH_PATTERNS) if (pat.re.test(name) && !(pat.code && wordsOrLooksOnly(name))) { hasHigh = true; reasons.push({ file: name, reason: pat.reason }); }
      if (!wordsOrLooksOnly(name)) allLow = false;
    }
    // An edited line is one removed and one added; only a test file that got shorter lost something.
    if (names.some((n) => TEST_PATH_RE.test(n) || TEST_FILE_RE.test(n)) && removed > added) { hasHigh = true; reasons.push({ file: curr || prev || ".", reason: `Lost ${removed - added} test line(s)` }); }
  }
  if (counted > HIGH_LINE_THRESHOLD) { hasHigh = true; reasons.push({ file: "(total)", reason: `Changed ${counted} lines (> ${HIGH_LINE_THRESHOLD} limit)` }); }
  if (truncated && !hasHigh) return cant("the change list was cut, so the rest was not read");
  const label: Risk = hasHigh ? "high" : allLow ? "low" : "medium";
  if (!reasons.length) reasons.push(label === "low" ? { file: "(all)", reason: "Words and looks only" } : { file: "(all)", reason: "Code change without high-risk triggers" });
  return { status: "ok", label, reasons, countedLines: counted, setupShLinesLeftOut: left };
}

/** One line of plain text: no code marks, links, mentions, tables or HTML; a name with odd characters can't break out of the card. */
export const plain = (v: unknown, max = 200): string => {
  const s = String(v ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/`/g, "'").replace(/[<>|]/g, "").replace(/@(?=\w)/g, "@ ").replace(/\]\(/g, "] (").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** What the builder wrote in the pull request: "Why:", "Before:", "After:", "Undo:" / "How to undo:" lines. Missing = null. */
export interface Notes { why: string | null; before: string | null; after: string | null; undo: string | null }
export function notesOf(body: string | null | undefined): Notes {
  const text = String(body ?? "");
  const grab = (names: string): string | null => {
    const m = new RegExp(`^[ \\t>*_#-]*(?:${names})[ \\t]*\\**[ \\t]*:[ \\t]*\\**[ \\t]*(.+)$`, "im").exec(text);
    const v = m ? plain(m[1]!.replace(/\*+/g, ""), 240) : "";
    return v && !/^(none|n\/a|tbd|unknown|-+)$/i.test(v) ? v : null;
  };
  return { why: grab("why|goal"), before: grab("before"), after: grab("after"), undo: grab("how to undo(?: it)?|undo|rollback|roll back") };
}

/** Who reviewed it: a list of logins, [] when nobody has, null when Harbor could not read the reviews. */
export type Reviewers = string[] | null;

/** The one card. No way to undo on record: "not ready" (never made up). */
export function card(meta: Notes, result: RiskResult, reviewers: Reviewers, sha?: string): string {
  const v = (s: string | null) => s ?? "not on record";
  const risk = result.status === "ok" ? result.label : result.status;
  const who = reviewers === null ? "could not read the reviews" : reviewers.length ? reviewers.map((r) => plain(r, 40)).join(", ") : "no review yet";
  const rows = result.reasons.slice(0, 12).map((r) => `- \`${plain(r.file, 120)}\`: ${plain(r.reason, 160)}`);
  return [
    `${MARK}${sha ? `<!-- head:${plain(sha, 40)} -->` : ""}`,
    "### Change risk card", "",
    `- **Status:** ${meta.undo ? "ready to read" : "not ready (no way to undo it is on record)"}`,
    `- **Risk:** ${risk}. It only sorts; it approves nothing and merges nothing.`,
    `- **Why:** ${v(meta.why)}`, `- **Before:** ${v(meta.before)}`, `- **After:** ${v(meta.after)}`,
    `- **Who reviewed it:** ${who}`,
    `- **How to undo it:** ${meta.undo ?? "not ready: no way to undo it is on record"}`,
    result.status === "ok" ? `- **Size:** ${result.countedLines} lines counted (${result.setupShLinesLeftOut} in setup.sh left out)` : "- **Size:** could not be counted",
    "", "**Reasons**", ...(rows.length ? rows : ["- nothing found"]), ...(result.reasons.length > 12 ? [`- and ${result.reasons.length - 12} more`] : []),
  ].join("\n");
}
