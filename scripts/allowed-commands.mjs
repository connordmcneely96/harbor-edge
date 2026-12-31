#!/usr/bin/env node
// One list of commands agents may run without asking (runway 126, part 1, #498).
// Pure code: no network, no model, changes no settings. Reuses judge from src/command-rules.ts.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { judge } from "../src/command-rules.ts";

export const ALLOWLIST = Object.freeze([
  { id: "git-status", cmd: "git status", purpose: "Check working tree status", args: "read-only flags" },
  { id: "git-diff", cmd: "git diff", purpose: "Inspect file changes", args: "read-only flags and repo paths" },
  { id: "git-log", cmd: "git log", purpose: "Read commit history", args: "read-only flags" },
  { id: "git-show", cmd: "git show", purpose: "Inspect a commit or file", args: "read-only flags and refs" },
  { id: "npm-test", cmd: "npm test", purpose: "Run test suite", args: "optional -- test runner args" },
  { id: "npm-typecheck", cmd: "npm run typecheck", purpose: "Run TypeScript type check", args: "none or -- flags" },
  { id: "check-script", cmd: "node scripts/check-*.mjs", purpose: "Run repo check scripts", args: "read-only flags" },
  { id: "ls", cmd: "ls", purpose: "List files inside the repo", args: "repo-relative paths only" },
  { id: "cat", cmd: "cat", purpose: "Read files inside the repo", args: "repo-relative non-sensitive paths only" },
  { id: "grep", cmd: "grep", purpose: "Search text inside the repo", args: "pattern and repo-relative paths only" },
]);

const RANK = { allowed: 0, ask: 1, never: 2 };
const NEVER_RE = /^(?:sudo|rm|rmdir|dd|mkfs|shutdown|reboot|chmod|chown|mkfifo|mknod)\b/i;
const NEVER_GIT_RE = /^git\s+(?:push\b.*(?:-f|--force)|reset\s+--hard|clean\s+-[a-z]*f)/i;
const SENSITIVE_ARG_RE = /(?:^|[\s/'"])(?:\.env(?:\.|$)|secrets?|credentials?|id_rsa|id_ed25519|\.ssh|\.dev\.vars|\.npmrc|\.netrc|\.git-credentials|password|token)|\.(?:pem|key|p12|pfx)\b/i;
/** Flags that make a reading git command write a file or run another program. */
const GIT_WRITES_RE = /\s(?:--output\b|-o\b|--ext-diff\b|--textconv\b|--no-index\b|-O\S)/;
/** A check script told to change something is no longer only a check. */
const SCRIPT_WRITES_RE = /\s--(?:fix|write|out|update|apply)\b/;
const SKIP_PERM_KEYS = new Set(["dangerouslyskippermissions", "skippermissions", "bypasspermissions", "autoapproveall"]);

function stricter(a, b) {
  return RANK[b.verdict] > RANK[a.verdict] ? b : a;
}

function hasUnsafePath(text) {
  if (/(?:^|[\s'"=])\.\.(?:\/|\\|\s|$)/.test(text)) return true;
  // A path from the root or from home, quoted or not; and a variable, because nobody can see here where it points.
  if (/(?:^|[\s'"=:])(?:~|\/(?!dev\/null\b))/.test(text) || /\$[A-Za-z_{]/.test(text)) return true;
  return SENSITIVE_ARG_RE.test(text);
}

function splitParts(command) {
  const parts = [];
  // $(...) and backtick substitutions are judged separately too.
  for (const m of command.matchAll(/\$\(([^)]*)\)/g)) if (m[1]?.trim()) parts.push(m[1].trim());
  for (const m of command.matchAll(/`([^`]*)`/g)) if (m[1]?.trim()) parts.push(m[1].trim());
  for (const p of command.split(/\s*(?:;|&&|\|\||\||(?<![<>&\d])&(?![&>])|\r?\n)\s*/)) {
    const t = p.trim();
    if (t) parts.push(t);
  }
  return parts;
}

function checkOnePart(part) {
  if (!part || !part.trim()) return { verdict: "ask", rule: "unreadable", reason: "empty command part" };
  const p = part.trim();
  if (NEVER_RE.test(p) || NEVER_GIT_RE.test(p)) {
    return { verdict: "never", rule: "destructive-command", reason: `blocked destructive command: ${p}` };
  }
  if (/(?:^|[^\\\w'"-])(?:\d?>>?|<)\s*\S|\S(?:>>?|<)\s*\S/.test(p.replace(/'[^']*'|"[^"]*"/g, "q"))) {
    return { verdict: "ask", rule: "redirect", reason: "command redirects input or output" };
  }
  if (hasUnsafePath(p)) {
    return { verdict: "ask", rule: "outside-repo-or-sensitive", reason: "path leaves repo or touches a sensitive name" };
  }
  const git = p.match(/^git\s+(status|diff|log|show)(?:\s|$)/);
  if (git && GIT_WRITES_RE.test(p)) return { verdict: "ask", rule: "git-writes", reason: "this flag writes a file or runs another program" };
  if (git) return { verdict: "allowed", rule: `git-${git[1]}`, reason: `read-only git ${git[1]}` };
  if (/^npm\s+test(?:\s|$)/.test(p)) return { verdict: "allowed", rule: "npm-test", reason: "runs test suite" };
  if (/^npm\s+run\s+typecheck(?:\s|$)/.test(p)) return { verdict: "allowed", rule: "npm-typecheck", reason: "runs type check" };
  if (/^node\s+scripts\/check-[A-Za-z0-9_-]+\.mjs(?:\s|$)/.test(p) && !SCRIPT_WRITES_RE.test(p)) {
    return { verdict: "allowed", rule: "check-script", reason: "runs repo check script" };
  }
  const basic = p.match(/^(ls|cat|grep)(?:\s|$)/);
  if (basic) return { verdict: "allowed", rule: basic[1], reason: `read-only ${basic[1]} inside the repo` };
  return { verdict: "ask", rule: "not-in-allowlist", reason: "command is not in the safe allowlist" };
}

/** Decide whether a command is "allowed", "ask", or "never", with the deciding rule. Strictest part wins. */
export function check(command) {
  if (typeof command !== "string" || !command.trim()) {
    return { verdict: "ask", rule: "unreadable", reason: "command is empty or unreadable" };
  }
  const base = judge([], command);
  const best =
    base.verdict === "deny"
      ? { verdict: "never", rule: base.rule, reason: base.reason }
      : base.verdict === "ask"
        ? { verdict: "ask", rule: base.rule, reason: base.reason }
        : { verdict: "allowed", rule: "none", reason: "no built-in rule blocked this" };
  if (best.verdict === "never") return best;
  const parts = splitParts(command);
  if (parts.length === 0) return { verdict: "ask", rule: "unreadable", reason: "could not split command" };
  let result = null;
  for (const part of parts) {
    const r = checkOnePart(part);
    result = result ? stricter(result, r) : r;
  }
  return stricter(best, result);
}

function collectSkipFlags(obj, prefix = "", out = []) {
  if (!obj || typeof obj !== "object") return out;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => collectSkipFlags(v, `${prefix}[${i}]`, out));
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    const lk = k.toLowerCase();
    if (SKIP_PERM_KEYS.has(lk) && v === true) {
      out.push({ kind: "skip-permissions", where: path, detail: `${path} skips permission checks` });
    }
    if (lk === "defaultmode" && typeof v === "string" && /bypass/i.test(v)) {
      out.push({ kind: "skip-permissions", where: path, detail: `${path} is set to ${v}` });
    }
    collectSkipFlags(v, path, out);
  }
  return out;
}

/**
 * Audit a saved settings object against ALLOWLIST without modifying anything.
 * status: "could not read" (not an object), "not on record" (no allow list and no flags),
 * "nothing found" (checked, clean), "ok" (checked, findings listed).
 */
export function auditSettings(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return { status: "could not read", findings: [] };
  }
  const findings = collectSkipFlags(settings);
  const hasList = Array.isArray(settings?.permissions?.allow) || Array.isArray(settings?.allow);
  const allowList = Array.isArray(settings?.permissions?.allow) ? settings.permissions.allow : Array.isArray(settings?.allow) ? settings.allow : [];
  for (const entry of allowList) {
    if (typeof entry !== "string") continue;
    const m = entry.match(/^Bash\((.+)\)$/);
    const rawCmd = m ? m[1].trim() : entry.trim();
    if (/\*/.test(rawCmd)) {
      const base = rawCmd.replace(/\*.*$/, "").replace(/:$/, "").trim();
      const canMutate = !base || !/^(?:git\s+(?:status|diff|log|show)|npm\s+test|npm\s+run\s+typecheck|ls|cat|grep)\b/.test(base);
      if (canMutate) {
        findings.push({ kind: "wildcard-mutating", where: entry, detail: `wildcard allows mutating or broad command: ${entry}` });
        continue;
      }
    }
    if (/\*/.test(rawCmd) && /^(?:ls|cat|grep|git)\b/.test(rawCmd)) {
      findings.push({ kind: "wider-than-allowlist", where: entry, detail: `${entry} also allows files outside the repo, secret files${/^git/.test(rawCmd) ? " and --output" : ""}` });
      continue;
    }
    const res = check(rawCmd.replace(/:\*$/, "").replace(/\*$/, ""));
    if (res.verdict !== "allowed") {
      findings.push({ kind: "wider-than-allowlist", where: entry, detail: `${entry} is ${res.verdict} (${res.rule})` });
    }
  }
  if (findings.length === 0) return { status: hasList ? "nothing found" : "not on record", findings };
  return { status: "ok", findings };
}

function main() {
  const argv = process.argv.slice(2);
  const auditIdx = argv.indexOf("--audit");
  if (auditIdx === -1) {
    process.stdout.write(ALLOWLIST.map((r) => `- ${r.cmd}: ${r.purpose} (${r.args})`).join("\n") + "\n");
    return;
  }
  const file = argv[auditIdx + 1];
  let parsed;
  try {
    if (!file || !existsSync(file)) throw new Error("missing");
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    console.error("could not read settings file");
    process.exitCode = 1;
    return;
  }
  const report = auditSettings(parsed);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (report.status === "could not read") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
