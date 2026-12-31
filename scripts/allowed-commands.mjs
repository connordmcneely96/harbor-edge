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

/** Words of one command part, quotes and backslashes dropped, env assignments and wrappers skipped, path of the program cut to its name. */
function words(part) {
  const w = part.replace(/['"\\]/g, "").trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]) || /^(?:command|env|time|nice|nohup|exec|builtin)$/i.test(w[i]))) i++;
  if (i < w.length) w[i] = w[i].replace(/^.*[/\\]/, "");
  return w.slice(i);
}

/** { sub, rest } of a git command however it is spelled (extra spaces, -c x=y, -C dir, /usr/bin/git), or null if it is not git. */
function gitParts(part) {
  const w = words(part);
  if (!w.length || !/^git(?:\.exe)?$/i.test(w[0])) return null;
  let i = 1;
  while (i < w.length && w[i].startsWith("-")) i += /^(?:-c|-C|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix)$/.test(w[i]) ? 2 : 1;
  return { sub: (w[i] ?? "").toLowerCase(), rest: w.slice(i + 1) };
}

/** Git commands that lose work or leave the machine: never. */
function gitNever(part) {
  const g = gitParts(part);
  if (!g) return null;
  const { sub, rest } = g;
  if (sub === "push") return "git push sends work out";
  if (sub === "reset" && rest.some((a) => /^--hard$/.test(a))) return "git reset --hard throws work away";
  if (sub === "clean") return "git clean deletes untracked files";
  if (sub === "branch" && rest.some((a) => /^-[a-zA-Z]*D[a-zA-Z]*$/.test(a) || (/^--delete$/.test(a) && rest.some((b) => /^(?:-f|--force)$/.test(b))))) return "git branch -D deletes a branch";
  if ((sub === "checkout" || sub === "restore") && rest.some((a) => a === "." || a === "./" || a === ":/")) return `git ${sub} . throws away changes`;
  return null;
}

const READERS = /^(?:cat|less|more|head|tail|grep|egrep|fgrep|rg|sed|awk|bat|nl|tac|od|xxd|strings|cut|sort|uniq|base64|source|\.|cp|mv|scp|xargs|git)$/i;
const SECRET_WORD_RE = /(?:^|[/:=])(?:\.env(?:\.[^/\s]*)?|secrets?|[^/\s]*credentials?[^/\s]*)(?:\/.*)?$/i;
/** Reading .env, .env.*, secrets/ or credentials: never. */
function secretRead(part) {
  const w = words(part);
  if (w.length < 2 || !READERS.test(w[0])) return null;
  const hit = w.slice(1).find((a) => SECRET_WORD_RE.test(a));
  return hit ? `reads a secret file (${hit})` : null;
}

/** A pattern or a whole-tree search can reach .env without naming it: ask. */
function hiddenRead(part) {
  const w = words(part);
  if (!w.length || !READERS.test(w[0])) return null;
  const args = w.slice(1).filter((a) => !a.startsWith("-"));
  if (args.some((a) => /(?:^|\/)(?:\.[^/]*[*?[{]|[*?[{])/.test(a))) return "a pattern could match a hidden file; name the file";
  const deep = w.slice(1).some((a) => /^-[a-zA-Z]*[rR]/.test(a) || /^--(?:dereference-)?recursive$/.test(a));
  if (/grep$/i.test(w[0]) && deep && (args.length < 2 || args.slice(1).some((a) => /^\.\/?$/.test(a)))) return "a search of the whole folder could read .env; name a folder";
  return null;
}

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
  const gn = gitNever(p);
  if (gn) return { verdict: "never", rule: "destructive-git", reason: gn };
  const sr = secretRead(p);
  if (sr) return { verdict: "never", rule: "secret-read", reason: sr };
  const hr = hiddenRead(p);
  if (hr) return { verdict: "ask", rule: "hidden-read", reason: hr };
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
  const parts = splitParts(command);
  if (parts.length === 0) return { verdict: "ask", rule: "unreadable", reason: "could not split command" };
  let result = null;
  for (const part of parts) {
    const r = checkOnePart(part);
    result = result ? stricter(result, r) : r;
  }
  // On a tie the part's own reason is the useful one.
  return stricter(result, best);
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
    if (/\*/.test(rawCmd) && words(rawCmd.replace(/\*/g, " ")).length) {
      const g = gitParts(rawCmd.replace(/\*/g, " "));
      if (g && g.sub === "clone") {
        findings.push({ kind: "wide-git-clone", where: entry, detail: `${entry} lets git clone anything from anywhere` });
        continue;
      }
      if (g && /^git\s+(?:--?\S+\s+)*-C\b/i.test(rawCmd.replace(/^.*[/\\](?=git\b)/, ""))) {
        findings.push({ kind: "wide-git-C", where: entry, detail: `${entry} lets git act on any directory` });
        continue;
      }
    }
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

/**
 * Entries of the --allowedTools line in a workflow file. Throws when the text has no such line or no entries:
 * a list that can't be found is an error, never "nothing found".
 */
export function readToolList(text) {
  if (typeof text !== "string") throw new Error("could not read: not text");
  const m = text.match(/--allowedTools\s+(?:"([^"\n]*)"|'([^'\n]*)')/);
  if (!m) throw new Error("could not read: no --allowedTools line");
  const raw = m[1] ?? m[2] ?? "";
  const entries = [];
  let depth = 0;
  let cur = "";
  for (const c of raw) {
    if (c === "(") depth++;
    if (c === ")") depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) {
      if (cur.trim()) entries.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) entries.push(cur.trim());
  if (entries.length === 0) throw new Error("could not read: --allowedTools is empty");
  return entries;
}

/** Audit a tool list (array of entries) like a settings file's allow list. */
export function auditToolList(entries) {
  return auditSettings({ permissions: { allow: entries } });
}

function main() {
  const argv = process.argv.slice(2);
  const auditIdx = argv.indexOf("--audit");
  if (auditIdx === -1 && argv.length > 0) {
    const res = check(argv.join(" "));
    process.stdout.write(`${res.verdict}: ${res.reason}`.replace(/\s*\n\s*/g, " ") + "\n");
    process.exitCode = res.verdict === "allowed" ? 0 : res.verdict === "ask" ? 1 : 2;
    return;
  }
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
