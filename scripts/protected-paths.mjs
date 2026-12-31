#!/usr/bin/env node
// Protected files detector (runway 186, part 1, issue #351).
// Lists every protected file added, edited, renamed, deleted, mode-changed,
// or symlinked between <base> and <head>.
// Exit codes: 0 = none, 3 = some, 2 = can't tell.
// Judges nothing and blocks nothing. No network, no model.
import { execFileSync } from "node:child_process";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT_NONE = 0;
export const EXIT_CANT_TELL = 2;
export const EXIT_FOUND = 3;

/**
 * Single place listing all protected files, folders, and gate scripts.
 * Matching is case-insensitive and normalizes slashes.
 */
export const PROTECTED = Object.freeze({
  nestedNames: [
    { name: "claude.md", why: "Agent instructions control how assistants behave in this folder." },
    { name: "agents.md", why: "Agent rules control how builders work in this folder." },
  ],
  folders: [
    { prefix: "skills/", why: "Shared skills shape what agents are instructed to do." },
    { prefix: ".claude/", why: "Local assistant settings and hooks can change tool permissions." },
    { prefix: ".github/", why: "Workflows and automation control checks, triggers, and merges." },
  ],
  files: [
    { path: "harbor.config.env", why: "Runtime configuration changes how Harbor is set up and run." },
    { path: "wrangler.toml", why: "Deployment settings control the Worker environment and bindings." },
    { path: "wrangler.json", why: "Deployment settings control the Worker environment and bindings." },
    { path: "wrangler.jsonc", why: "Deployment settings control the Worker environment and bindings." },
    { path: "scripts/protected-paths.mjs", why: "Changing this script changes which protected files get reported." },
    { path: "scripts/check-embeds.mjs", why: "This gate verifies that setup.sh matches the source files." },
    { path: "scripts/risk-label.mjs", why: "This gate labels pull requests by risk." },
    { path: "scripts/skills-gate.mjs", why: "This gate scans skills before they enter the shared folder." },
    { path: "src/guard.ts", why: "Guard code enforces safety checks before actions run." },
    { path: "src/spec.ts", why: "The spec gate defines which changes meet repository requirements." },
    { path: "src/tool-gate.ts", why: "The tool gate controls which tool calls are allowed." },
    { path: "src/decision-gate.ts", why: "The decision gate checks model answers before acting." },
    { path: "src/command-rules.ts", why: "Command rules decide which shell commands are allowed or refused." },
    { path: "src/loop-guard.ts", why: "The loop guard stops runaway automated retries." },
    { path: "src/provider-rules.ts", why: "Provider rules govern model and external service access." },
    { path: "src/contract.ts", why: "The contract defines shared boundaries between components." },
    { path: "src/merge.ts", why: "This decides who may merge from the app." },
    { path: "src/admission.ts", why: "This decides which builds may start." },
    { path: "src/breaker.ts", why: "This stops work going to a tool or model that keeps failing." },
    { path: "src/seat-rights.ts", why: "This decides what each agent's key may do." },
    { path: "src/needs-person.ts", why: "This lists what always waits for a person." },
    { path: "scripts/dispatch.mjs", why: "This starts builds and holds the limit on how many run." },
    { path: "setup.sh", why: "This is what a deploy runs." },
  ],
});

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\ufeff]/g;

function clean(s) {
  return String(s ?? "").replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
}

function normalizePath(p) {
  if (typeof p !== "string") return "";
  return p
    .normalize("NFKC")
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .trim()
    .toLowerCase();
}

/** Match a single repo-relative path against PROTECTED (case-insensitive). */
export function matchProtected(rawPath) {
  const norm = normalizePath(rawPath);
  if (!norm) return null;
  for (const entry of PROTECTED.files) {
    if (norm === entry.path.toLowerCase()) return entry.why;
  }
  for (const entry of PROTECTED.folders) {
    if (norm.startsWith(entry.prefix.toLowerCase()) || norm === entry.prefix.slice(0, -1).toLowerCase()) {
      return entry.why;
    }
  }
  const base = norm.split("/").pop();
  for (const entry of PROTECTED.nestedNames) {
    if (base === entry.name.toLowerCase()) return entry.why;
  }
  return null;
}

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

function parseRawDiff(rawOut) {
  // Format: :<oldmode> <newmode> <oldsha> <newsha> <status>\t<path>[\t<newpath>]
  const entries = [];
  // Read with -z: without it git quotes a path with an accent, and a quoted name matches nothing.
  const parts = rawOut.split("\0");
  for (let i = 0; i < parts.length; ) {
    const head = parts[i++];
    if (!head.startsWith(":")) continue;
    const [oldMode = "", newMode = "", , , statusRaw = ""] = head.slice(1).trim().split(/\s+/);
    const status = statusRaw[0] || "";
    const oldPath = parts[i++] ?? "";
    const newPath = status === "R" || status === "C" ? parts[i++] ?? "" : oldPath;
    entries.push({ oldMode, newMode, status, statusRaw, oldPath, newPath });
  }
  return entries;
}

function parseNumstat(numOut) {
  // Key by new path (and old path for renames).
  const stats = new Map();
  const fields = numOut.split("\0");
  for (let i = 0; i < fields.length; ) {
    const line = fields[i++];
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    if (parts[2] === "") { parts[2] = fields[i++] ?? ""; parts.push(fields[i++] ?? ""); } // a rename: old name, then new
    const added = parts[0] === "-" ? 0 : Number(parts[0]) || 0;
    const deleted = parts[1] === "-" ? 0 : Number(parts[1]) || 0;
    const total = added + deleted;
    const path = parts.length >= 4 ? parts[3] : parts[2];
    stats.set(path, total);
    if (parts.length >= 4) stats.set(parts[2], total);
  }
  return stats;
}

function resolveSymlinkTarget(linkPath, rawTarget) {
  const target = String(rawTarget || "").trim().replace(/\\/g, "/");
  if (!target) return "";
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  const dir = posix.dirname(linkPath.replace(/\\/g, "/"));
  return posix.normalize(posix.join(dir === "." ? "" : dir, target));
}

function actionLabel(entry, isSymlinkHit, modeChanged) {
  if (isSymlinkHit) return "symlink to protected file";
  if (entry.status === "R") return `renamed (${clean(entry.oldPath)} -> ${clean(entry.newPath)})`;
  if (entry.status === "A") return "added";
  if (entry.status === "D") return "deleted";
  if (entry.status === "C") return `copied (${clean(entry.oldPath)} -> ${clean(entry.newPath)})`;
  if (modeChanged && entry.status === "M") return `edited and mode changed (${entry.oldMode} -> ${entry.newMode})`;
  if (modeChanged) return `mode changed (${entry.oldMode} -> ${entry.newMode})`;
  return "edited";
}

/**
 * Inspect git diff between base and head and return { exitCode, findings, reason? }.
 */
export function checkProtectedPaths({ repo, base, head }) {
  if (!base || !head) {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: "can't tell: missing <base> or <head>" };
  }
  const shallow = tryGit(repo, ["rev-parse", "--is-shallow-repository"]);
  if (!shallow.ok) {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: "can't tell: not a readable git repository" };
  }
  if (shallow.out.trim() === "true") {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: "can't tell: shallow clone" };
  }
  const baseCheck = tryGit(repo, ["rev-parse", "--verify", `${base}^{commit}`]);
  if (!baseCheck.ok) {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: `can't tell: unknown commit ${clean(base)}` };
  }
  const headCheck = tryGit(repo, ["rev-parse", "--verify", `${head}^{commit}`]);
  if (!headCheck.ok) {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: `can't tell: unknown commit ${clean(head)}` };
  }
  // From where the change began, so what landed on main since is not called part of it.
  const forkRes = tryGit(repo, ["merge-base", base, head]);
  if (!forkRes.ok) {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: "can't tell: the two commits share no history" };
  }
  const from = forkRes.out.trim();
  const rawRes = tryGit(repo, ["diff", "--raw", "-z", "-M", from, head]);
  if (!rawRes.ok) {
    return { exitCode: EXIT_CANT_TELL, findings: [], reason: "can't tell: could not diff commits" };
  }
  const numRes = tryGit(repo, ["diff", "--numstat", "-z", "-M", from, head]);
  const numStats = numRes.ok ? parseNumstat(numRes.out) : new Map();
  const entries = parseRawDiff(rawRes.out);
  const findings = [];
  for (const entry of entries) {
    const modeChanged =
      entry.oldMode !== "000000" && entry.newMode !== "000000" && entry.oldMode !== entry.newMode;
    const oldWhy = entry.oldPath ? matchProtected(entry.oldPath) : null;
    const newWhy = entry.newPath ? matchProtected(entry.newPath) : null;
    let symlinkWhy = null;
    if (entry.newMode === "120000" && entry.status !== "D") {
      const targetRes = tryGit(repo, ["show", `${head}:${entry.newPath}`]);
      if (targetRes.ok) {
        const resolvedTarget = resolveSymlinkTarget(entry.newPath, targetRes.out);
        symlinkWhy = matchProtected(resolvedTarget) || matchProtected(targetRes.out);
      }
    }
    const why = newWhy || oldWhy || symlinkWhy;
    if (!why) continue;
    const isSymlinkHit = Boolean(symlinkWhy && !newWhy && !oldWhy);
    const lines = numStats.get(entry.newPath) ?? numStats.get(entry.oldPath) ?? 0;
    findings.push({
      path: clean(entry.newPath || entry.oldPath),
      action: actionLabel(entry, isSymlinkHit, modeChanged),
      lines,
      why,
    });
  }
  return { exitCode: findings.length > 0 ? EXIT_FOUND : EXIT_NONE, findings };
}

export function formatReport(result) {
  if (result.exitCode === EXIT_CANT_TELL) {
    return `${result.reason || "can't tell"}\n`;
  }
  if (result.findings.length === 0) return "No protected files changed.\n";
  const lines = ["Protected files changed:"];
  for (const f of result.findings) {
    lines.push(`- ${f.path} — ${f.action}, ${f.lines} line(s): ${f.why}`);
  }
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const positional = [];
  let repo = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") repo = argv[++i] ?? process.cwd();
    else positional.push(a);
  }
  return { base: positional[0] ?? null, head: positional[1] ?? null, repo };
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const result = checkProtectedPaths({ repo: resolve(args.repo), base: args.base, head: args.head });
  const text = formatReport(result);
  if (result.exitCode === EXIT_CANT_TELL) process.stderr.write(text);
  else process.stdout.write(text);
  process.exit(result.exitCode);
}
