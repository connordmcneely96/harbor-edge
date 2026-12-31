#!/usr/bin/env node
// Docs desk (runway 78, part 1, issue #334).
// Reads a git range from the local clone and writes:
//   - CHANGES.md (grouped draft changelog from merged PR titles as plain words)
//   - stale-docs.md (doc lines referencing commands, paths, or env/settings missing at <to>)
// Never edits any doc, never guesses new wording, no network, no model.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const AREAS = ["app", "agents", "builds", "safety", "set-up"];

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g;
const DOC_PREFIXES = ["docs/", "skills/"];
const DOC_FILES = new Set(["AGENTS.md"]);

function git(repo, args) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryGit(repo, args) {
  try {
    return { ok: true, out: git(repo, args) };
  } catch (err) {
    return { ok: false, out: String(err?.stderr || err?.message || "") };
  }
}

/**
 * Strip HTML tags, mentions, links, markdown formatting, and control chars so
 * PR titles come out as plain words only.
 */
export function plainWords(raw) {
  if (raw === null || raw === undefined) return "";
  return String(raw)
    .replace(/<[^>]*>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@/g, "")
    .replace(CONTROL_RE, " ")
    .replace(/[`*_~#|\\<>[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A name out of our own docs: kept as written (underscores matter), with only markup and unseen characters taken out. */
const nameText = (raw) => "`" + String(raw ?? "").replace(CONTROL_RE, "").replace(/[`<>|]/g, "") + "`";

/** Classify a PR title / subject into one of the five changelog areas. */
export function classifyArea(title) {
  const s = String(title || "").toLowerCase();
  if (/\b(?:guard|gate|secret|auth|sign[- ]?in|hold|planted|trust|safety|rule|permission|security|scrub)\b/.test(s)) {
    return "safety";
  }
  if (/\b(?:setup|set[- ]?up|install|config|wrangler|deploy|embed|env|migration|backup|docker)\b/.test(s)) {
    return "set-up";
  }
  if (/\b(?:agent|claude|grok|gemini|antigravity|hand[- ]?off|dispatch|model|prompt|cross[- ]?check|decision)\b/.test(s)) {
    return "agents";
  }
  if (/\b(?:app|ui|css|theme|phone|screen|view|bridge|tab|button|render|page|docs?|changelog)\b/.test(s)) {
    return "app";
  }
  return "builds";
}

function extractRunway(text) {
  const m = /\brunway\s+(\d+)\b/i.exec(String(text || ""));
  return m ? m[1] : null;
}

/**
 * Parse merged PR records from a git log output formatted with ASCII record/field separators.
 * Preserves duplicate PR titles because deduplication is by commit hash / PR number.
 */
export function parseMergedPrs(logOutput) {
  if (!logOutput || !logOutput.trim()) return [];
  const records = logOutput.split("\x1e").map((r) => r.trim()).filter(Boolean);
  const prs = [];
  for (const rec of records) {
    const [hash = "", subject = "", body = ""] = rec.split("\x1f");
    const mergeMatch = /^Merge pull request #(\d+)\b/i.exec(subject);
    const squashMatch = /\(#(\d+)\)\s*$/.exec(subject);
    let prNumber = null;
    let rawTitle = subject;
    if (mergeMatch) {
      prNumber = Number(mergeMatch[1]);
      const firstBodyLine = body.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      rawTitle = firstBodyLine || subject;
    } else if (squashMatch) {
      prNumber = Number(squashMatch[1]);
      rawTitle = subject.replace(/\s*\(#\d+\)\s*$/, "");
    } else {
      continue;
    }
    // The runway number gets its own place at the end of the line, so it is not said twice.
    const title = plainWords(rawTitle.replace(/\s*\((?:runway)\s+[^)]*\)\s*$/i, "")) || plainWords(rawTitle) || "untitled";
    const runway = extractRunway(`${rawTitle}\n${body}`);
    prs.push({
      hash: hash.trim(),
      number: prNumber,
      title,
      runway,
      area: classifyArea(rawTitle),
    });
  }
  return prs;
}

/** Render CHANGES.md draft grouped by area. */
export function formatChangesMd(prs, fromRef, toRef) {
  const lines = [
    `# Changes draft (${plainWords(fromRef)}..${plainWords(toRef)})`,
    "",
  ];
  const byArea = new Map(AREAS.map((a) => [a, []]));
  for (const pr of prs) {
    const bucket = byArea.get(pr.area) ?? byArea.get("builds");
    bucket.push(pr);
  }
  for (const area of AREAS) {
    const list = byArea.get(area) || [];
    if (list.length === 0) continue;
    lines.push(`## ${area}`);
    for (const pr of list) {
      const runwayPart = pr.runway ? ` (runway ${pr.runway})` : "";
      lines.push(`- #${pr.number} ${pr.title}${runwayPart}`);
    }
    lines.push("");
  }
  if (prs.length === 0) {
    lines.push("No merged pull requests found in this range.");
    lines.push("");
  }
  return lines.join("\n");
}

function isDocPath(p) {
  return DOC_FILES.has(p) || (DOC_PREFIXES.some((pre) => p.startsWith(pre)) && /\.(?:md|markdown|txt)$/i.test(p));
}

function isCodePath(p) {
  return !isDocPath(p) && /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx|json|sh|toml|yml|yaml|env)$/i.test(p);
}

/** Extract candidate commands, file paths, and UPPER_SNAKE env/setting names from one doc line. */
export function extractDocReferences(line) {
  const refs = [];
  const seen = new Set();
  const push = (kind, name) => {
    const key = `${kind}\0${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push({ kind, name });
    }
  };
  // npm run <script>
  for (const m of line.matchAll(/\bnpm\s+run\s+([a-zA-Z0-9:_-]+)/g)) {
    push("command", `npm run ${m[1]}`);
  }
  // node scripts/<file>
  for (const m of line.matchAll(/\bnode\s+(scripts\/[a-zA-Z0-9_./-]+\.(?:mjs|cjs|js))/g)) {
    push("command", m[1]);
  }
  // Explicit repo file paths inside backticks or whitespace.
  for (const m of line.matchAll(/(?:^|[\s`("'])((?:src|scripts|test|harbor-app|web-theme)\/[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)/g)) {
    push("path", m[1]);
  }
  // Backticked UPPER_SNAKE_CASE env/setting names (at least one underscore, >= 5 chars).
  for (const m of line.matchAll(/`([A-Z][A-Z0-9]*_[A-Z0-9_]{2,})`/g)) {
    push("setting", m[1]);
  }
  return refs;
}

/** Render stale-docs.md with items removed in this range listed first. */
export function formatStaleDocsMd(findings, fromRef, toRef) {
  const sorted = [...findings].sort((a, b) => {
    if (a.removedInRange !== b.removedInRange) return a.removedInRange ? -1 : 1;
    return a.doc.localeCompare(b.doc) || a.line - b.line || a.name.localeCompare(b.name);
  });
  const lines = [
    `# Stale doc references (${plainWords(fromRef)}..${plainWords(toRef)})`,
    "",
  ];
  if (sorted.length === 0) {
    lines.push("No missing commands, file paths, or setting names found in docs.");
    lines.push("");
    return lines.join("\n");
  }
  for (const f of sorted) {
    const tag = f.removedInRange ? " [removed in range]" : "";
    lines.push(`- ${nameText(f.doc)}, line ${f.line}: missing ${f.kind} ${nameText(f.name)}${tag}`);
  }
  lines.push("");
  return lines.join("\n");
}

function writeAtomic(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

/**
 * Run docs desk on a local git repository and return generated markdown strings.
 * Throws explicit Error messages for unknown commit, shallow clone, or empty range.
 */
export function runDocsDesk({ repo, fromRef, toRef }) {
  if (!fromRef || !toRef) {
    throw new Error("missing commit range: provide <from> and <to>");
  }
  const shallow = tryGit(repo, ["rev-parse", "--is-shallow-repository"]);
  if (shallow.ok && shallow.out.trim() === "true") {
    throw new Error("shallow clone: fetch full history before running docs-desk");
  }
  const fromCheck = tryGit(repo, ["rev-parse", "--verify", `${fromRef}^{commit}`]);
  if (!fromCheck.ok) throw new Error(`unknown commit: ${fromRef}`);
  const toCheck = tryGit(repo, ["rev-parse", "--verify", `${toRef}^{commit}`]);
  if (!toCheck.ok) throw new Error(`unknown commit: ${toRef}`);

  const range = `${fromRef}..${toRef}`;
  const commitsRes = tryGit(repo, ["rev-list", "--count", range]);
  if (!commitsRes.ok || Number(commitsRes.out.trim()) === 0) {
    throw new Error(`empty range: no commits in ${range}`);
  }

  const logOut = git(repo, ["log", range, "--format=%x1e%H%x1f%s%x1f%b"]);
  const prs = parseMergedPrs(logOut);

  // Build file tree and code symbol/setting sets at <to>.
  const treeFiles = new Set(git(repo, ["ls-tree", "-r", "--name-only", toRef]).split(/\r?\n/).filter(Boolean));
  const pkgRes = tryGit(repo, ["show", `${toRef}:package.json`]);
  let npmScripts = new Set();
  if (pkgRes.ok) {
    try {
      const pkg = JSON.parse(pkgRes.out);
      npmScripts = new Set(Object.keys(pkg.scripts || {}));
    } catch {
      npmScripts = new Set();
    }
  }

  // Collect all code text at <to> for setting/env existence checks.
  const codeTextChunks = [];
  for (const p of treeFiles) {
    if (!isCodePath(p)) continue;
    const res = tryGit(repo, ["show", `${toRef}:${p}`]);
    if (res.ok) codeTextChunks.push(res.out);
  }
  const codeCorpus = codeTextChunks.join("\n");

  // Collect paths and removed lines inside <from>..<to> to prioritize recently removed items.
  const deletedFiles = new Set(
    tryGit(repo, ["diff", "--name-only", "--diff-filter=D", fromRef, toRef]).out
      .split(/\r?\n/)
      .filter(Boolean),
  );
  const diffOut = tryGit(repo, ["diff", "-U0", fromRef, toRef]).out;
  const removedLinesText = diffOut
    .split(/\r?\n/)
    .filter((l) => l.startsWith("-") && !l.startsWith("---"))
    .join("\n");

  // "No longer exists" means it once did. A name from someone else's guide (src/Button.tsx, a WebGPU flag) never did, and is not stale.
  const past = new Map();
  const everExisted = (ref) => {
    const key = `${ref.kind} ${ref.name}`;
    if (!past.has(key)) {
      const name = ref.name.startsWith("npm run ") ? `"${ref.name.slice(8)}"` : ref.name;
      const isFile = ref.kind === "path" || (ref.kind === "command" && !ref.name.startsWith("npm run "));
      const where = isFile ? [toRef, "--", name] : [`-S${name}`, toRef, "--", ".", ":!docs", ":!skills", ":!.claude", ":!*.md"];
      past.set(key, tryGit(repo, ["log", "-1", "--format=%h", ...where]).out.trim() !== "");
    }
    return past.get(key);
  };

  const findings = [];
  const docPaths = [...treeFiles].filter(isDocPath).sort();
  for (const doc of docPaths) {
    const res = tryGit(repo, ["show", `${toRef}:${doc}`]);
    if (!res.ok) continue;
    const lines = res.out.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const refs = extractDocReferences(lines[i]);
      for (const ref of refs) {
        let exists = true;
        let removedInRange = false;
        if (ref.kind === "path") {
          exists = treeFiles.has(ref.name);
          removedInRange = deletedFiles.has(ref.name);
        } else if (ref.kind === "command") {
          if (ref.name.startsWith("npm run ")) {
            const scriptName = ref.name.slice("npm run ".length);
            exists = npmScripts.has(scriptName);
            removedInRange = !exists && removedLinesText.includes(`"${scriptName}"`);
          } else {
            exists = treeFiles.has(ref.name);
            removedInRange = deletedFiles.has(ref.name);
          }
        } else if (ref.kind === "setting") {
          exists = new RegExp(`(?<![A-Z0-9_])${ref.name}(?![A-Z0-9_])`).test(codeCorpus);
          removedInRange = !exists && removedLinesText.includes(ref.name);
        }
        if (!exists && (removedInRange || everExisted(ref))) {
          findings.push({ doc, line: i + 1, kind: ref.kind, name: ref.name, removedInRange });
        }
      }
    }
  }

  return {
    changesMd: formatChangesMd(prs, fromRef, toRef),
    staleDocsMd: formatStaleDocsMd(findings, fromRef, toRef),
    prs,
    findings,
  };
}

function parseArgs(argv) {
  const positional = [];
  let out = null;
  let repo = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") out = argv[++i] ?? null;
    else if (a === "--repo") repo = argv[++i] ?? process.cwd();
    else positional.push(a);
  }
  return { fromRef: positional[0] ?? null, toRef: positional[1] ?? null, out, repo };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.fromRef || !args.toRef || !args.out) {
    process.stderr.write("Usage: node scripts/docs-desk.mjs <from> <to> --out <folder> [--repo <dir>]\n");
    process.exit(1);
  }
  try {
    const res = runDocsDesk({ repo: resolve(args.repo), fromRef: args.fromRef, toRef: args.toRef });
    const outDir = resolve(args.out);
    mkdirSync(outDir, { recursive: true });
    writeAtomic(join(outDir, "CHANGES.md"), res.changesMd);
    writeAtomic(join(outDir, "stale-docs.md"), res.staleDocsMd);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
