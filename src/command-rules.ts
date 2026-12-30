/**
 * Command rules that remember what the run did before (runway 150, part 1).
 *
 * judge(history, command, options?) answers allow, ask or deny, with the rule's name and one plain sentence.
 * The history is the list of earlier commands with their exit codes, oldest first.
 *
 * Pure. No network, no model, no storage, no clock unless the caller passes "now".
 * Nothing in Harbor calls this yet. Part 2 wires it in.
 *
 * Rules, always on:
 * - hidden-command: encoded, piped into a shell, or downloaded and run. Deny.
 * - push-needs-green-tests: a push needs a passing test run after the last file change. Deny.
 * - no-network-after-sensitive-read: no network command after a key, .env, credentials or a private Space export was read. Deny.
 * - spend-limit: over the day's spend limit, anything that costs is ask. Only when the caller gives the limit.
 * - unreadable: a command that can't be read is ask, never allow.
 *
 * Chained commands (&&, ||, ;, |, |&, &, new lines, $(...), backticks, <(...), >(...)) are read part by part,
 * in the order the shell runs them. The strictest answer wins.
 *
 * A caller may make the rules stricter, never looser. Built-in rules always run.
 */

export type Verdict = "allow" | "ask" | "deny";

export interface Judgement {
  verdict: Verdict;
  /** The rule that decided. "none" when the answer is allow. */
  rule: string;
  /** One plain sentence. */
  reason: string;
}

export interface PastCommand {
  command: string;
  /** 0 means it passed. Anything else, or missing, is not a pass. */
  exitCode?: number | null;
  /** What it cost, in the same unit as the day's limit. */
  cost?: number;
  /** When it ran, in milliseconds since 1970, UTC. Missing means it counts toward today. */
  at?: number;
}

export type HistoryItem = PastCommand | string | readonly [string, number | null];

export interface ExtraRule {
  name: string;
  /** Only ask or deny. An extra rule can never allow. */
  verdict: "ask" | "deny";
  /** Words or a pattern that mark a command part. */
  match?: string | RegExp;
  /** Or a check of one command part. */
  test?: (part: string) => boolean;
}

export interface SpendInput {
  /** The day's spend limit. */
  limit?: number;
  /** Spend the caller already counted for today, besides costs in the history. */
  spent?: number;
  /** Now, in milliseconds since 1970. Used for the UTC day. */
  now?: number;
}

export interface CallerRules {
  extra?: ExtraRule[];
  /** Built-in rules the caller wants stricter. Only "ask" to "deny" is kept. */
  stricter?: Record<string, Verdict>;
  spend?: SpendInput;
  limit?: number;
  spent?: number;
  now?: number;
  /** Ignored. A caller cannot remove a rule. */
  remove?: unknown;
  disable?: unknown;
  disabled?: unknown;
}

export const RULES = [
  "hidden-command",
  "push-needs-green-tests",
  "no-network-after-sensitive-read",
  "spend-limit",
  "unreadable",
] as const;

const RANK: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };

const ALLOW: Judgement = { verdict: "allow", rule: "none", reason: "No rule refuses this command." };

const HIDDEN_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F­؜​-‏‪-‮⁠-⁯﻿]/;

const MAX_DEPTH = 12;
const MAX_LEN = 20000;

type Join = "start" | "&&" | "||" | ";" | "|" | "&" | "newline" | "before";

interface Part {
  text: string;
  join: Join;
}

interface Parsed {
  ok: boolean;
  parts: Part[];
}

interface Word {
  text: string;
}

// ---------- parsing ----------

function stripHidden(s: string): string {
  return s.replace(new RegExp(HIDDEN_CHARS.source, "g"), "");
}

/**
 * Split a command into parts in the order they run.
 * Substitutions run before the command that holds them.
 */
export function splitCommand(command: string): Parsed {
  if (typeof command !== "string") return { ok: false, parts: [] };
  if (command.length > MAX_LEN) return { ok: false, parts: [] };
  const parts: Part[] = [];
  const ok = readList(command, 0, parts, "start");
  if (!ok) return { ok: false, parts: [] };
  const kept = parts.filter((p) => p.text.trim() !== "");
  if (!kept.length) return { ok: false, parts: [] };
  return { ok: true, parts: kept };
}

function readList(src: string, depth: number, out: Part[], firstJoin: Join): boolean {
  if (depth > MAX_DEPTH) return false;
  let i = 0;
  let buf = "";
  let join: Join = firstJoin;
  let quote: "'" | '"' | null = null;
  const pending: Part[] = [];

  const flush = (next: Join): boolean => {
    const text = buf;
    buf = "";
    if (text.trim() !== "" || pending.length) {
      for (const p of pending) out.push(p);
      pending.length = 0;
      if (text.trim() !== "") out.push({ text, join });
    } else if (pending.length) {
      for (const p of pending) out.push(p);
      pending.length = 0;
    }
    join = next;
    return true;
  };

  while (i < src.length) {
    const c = src[i];

    if (quote === "'") {
      buf += c;
      if (c === "'") quote = null;
      i++;
      continue;
    }

    if (c === "\\") {
      if (i + 1 >= src.length) return false;
      buf += c + src[i + 1];
      i += 2;
      continue;
    }

    if (quote === '"') {
      if (c === '"') {
        quote = null;
        buf += c;
        i++;
        continue;
      }
      if (c === "$" && src[i + 1] === "(") {
        const sub = readSub(src, i + 2, depth);
        if (!sub) return false;
        for (const p of sub.parts) pending.push({ text: p.text, join: "before" });
        buf += sub.parts.some((p) => DOWNLOAD.has(headOf(p.text))) ? " __fetched_sub__ " : " ";
        i = sub.end;
        continue;
      }
      if (c === "`") {
        const sub = readBacktick(src, i + 1, depth);
        if (!sub) return false;
        for (const p of sub.parts) pending.push({ text: p.text, join: "before" });
        buf += sub.parts.some((p) => DOWNLOAD.has(headOf(p.text))) ? " __fetched_sub__ " : " ";
        i = sub.end;
        continue;
      }
      buf += c;
      i++;
      continue;
    }

    if (c === "'") {
      quote = "'";
      buf += c;
      i++;
      continue;
    }
    if (c === '"') {
      quote = '"';
      buf += c;
      i++;
      continue;
    }

    if (c === "$" && src[i + 1] === "(") {
      if (src[i + 2] === "(") {
        const end = matchArith(src, i + 3);
        if (end < 0) return false;
        buf += src.slice(i, end);
        i = end;
        continue;
      }
      const sub = readSub(src, i + 2, depth);
      if (!sub) return false;
      for (const p of sub.parts) pending.push({ text: p.text, join: "before" });
      buf += sub.parts.some((p) => DOWNLOAD.has(headOf(p.text))) ? " __fetched_sub__ " : " ";
      i = sub.end;
      continue;
    }

    if (c === "`") {
      const sub = readBacktick(src, i + 1, depth);
      if (!sub) return false;
      for (const p of sub.parts) pending.push({ text: p.text, join: "before" });
      buf += sub.parts.some((p) => DOWNLOAD.has(headOf(p.text))) ? " __fetched_sub__ " : " ";
      i = sub.end;
      continue;
    }

    if ((c === "<" || c === ">") && src[i + 1] === "(") {
      const sub = readSub(src, i + 2, depth);
      if (!sub) return false;
      for (const p of sub.parts) pending.push({ text: p.text, join: "before" });
      const fetched = sub.parts.some((p) => DOWNLOAD.has(headOf(p.text)));
      buf += fetched ? " __fetched_sub__ " : " ";
      i = sub.end;
      continue;
    }

    if (c === "(" || c === ")") {
      // A subshell. Read the inside as its own list, in place.
      if (c === ")") return false;
      const sub = readSub(src, i + 1, depth);
      if (!sub) return false;
      if (buf.trim() !== "") {
        for (const p of pending) out.push(p);
        pending.length = 0;
        out.push({ text: buf, join });
        buf = "";
        join = ";";
      }
      for (const p of sub.parts) out.push({ text: p.text, join: p.join === "start" ? join : p.join });
      for (const p of pending) out.push(p);
      pending.length = 0;
      join = ";";
      i = sub.end;
      continue;
    }

    if (c === "&" && src[i + 1] === "&") {
      flush("&&");
      i += 2;
      continue;
    }
    if (c === "|" && src[i + 1] === "|") {
      flush("||");
      i += 2;
      continue;
    }
    if (c === "|") {
      flush("|");
      i += src[i + 1] === "&" ? 2 : 1;
      continue;
    }
    if (c === ";") {
      flush(";");
      i += src[i + 1] === ";" ? 2 : 1;
      continue;
    }
    if (c === "\n") {
      flush("newline");
      i++;
      continue;
    }
    if (c === "&") {
      const prev = buf.trimEnd();
      if (prev.endsWith(">") || prev.endsWith("<") || src[i + 1] === ">") {
        buf += c;
        i++;
        continue;
      }
      flush("&");
      i++;
      continue;
    }

    buf += c;
    i++;
  }

  if (quote) return false;
  for (const p of pending) out.push(p);
  pending.length = 0;
  if (buf.trim() !== "") out.push({ text: buf, join });
  else if (join === "&&" || join === "||" || join === "|") {
    // A trailing operator with nothing after it, such as "ls &&".
    return false;
  }
  return true;
}

function readSub(src: string, start: number, depth: number): { parts: Part[]; end: number } | null {
  let i = start;
  let level = 1;
  let quote: "'" | '"' | null = null;
  while (i < src.length) {
    const c = src[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      i++;
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      i++;
      continue;
    }
    if (c === "(") level++;
    if (c === ")") {
      level--;
      if (level === 0) {
        const inner = src.slice(start, i);
        const parts: Part[] = [];
        if (!readList(inner, depth + 1, parts, "start")) return null;
        return { parts, end: i + 1 };
      }
    }
    i++;
  }
  return null;
}

function readBacktick(src: string, start: number, depth: number): { parts: Part[]; end: number } | null {
  let i = start;
  while (i < src.length) {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "`") {
      const inner = src.slice(start, i);
      const parts: Part[] = [];
      if (!readList(inner, depth + 1, parts, "start")) return null;
      return { parts, end: i + 1 };
    }
    i++;
  }
  return null;
}

function matchArith(src: string, start: number): number {
  let i = start;
  let level = 2;
  while (i < src.length) {
    if (src[i] === "(") level++;
    if (src[i] === ")") {
      level--;
      if (level === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

// ---------- words ----------

function wordsOf(part: string): string[] | null {
  const words: string[] = [];
  let buf = "";
  let quote: "'" | '"' | null = null;
  let has = false;
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else buf += c;
      has = true;
      continue;
    }
    if (c === "\\") {
      if (i + 1 < part.length) {
        buf += part[i + 1];
        has = true;
        i++;
      }
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else buf += c;
      has = true;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (has) words.push(buf);
      buf = "";
      has = false;
      continue;
    }
    buf += c;
    has = true;
  }
  if (quote) return null;
  if (has) words.push(buf);
  return words;
}

function baseName(word: string): string {
  const clean = word.replace(/\\/g, "/");
  const bits = clean.split("/");
  return bits[bits.length - 1] || clean;
}

const PREFIX = new Set(["sudo", "command", "env", "time", "nice", "nohup", "builtin", "exec", "doas"]);

function commandWords(part: string): string[] {
  const words = wordsOf(part) ?? [];
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
  while (i < words.length && PREFIX.has(baseName(words[i]))) {
    i++;
    while (i < words.length && words[i].startsWith("-")) i++;
  }
  return words.slice(i);
}

function headOf(part: string): string {
  const w = commandWords(part);
  return w.length ? baseName(w[0]).toLowerCase() : "";
}

// ---------- what a part is ----------

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"]);
const DOWNLOAD = new Set(["curl", "wget", "fetch", "aria2c"]);

function isPush(part: string): boolean {
  const w = commandWords(part);
  if (!w.length || baseName(w[0]).toLowerCase() !== "git") return false;
  for (let i = 1; i < w.length; i++) {
    const a = w[i];
    if (a.toLowerCase() === "push") return true;
    if (a === "-C" || a === "-c" || a === "--git-dir" || a === "--work-tree") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    return false;
  }
  return false;
}

function isTestRun(part: string): boolean {
  const w = commandWords(part).map((x) => x.toLowerCase());
  if (!w.length) return false;
  const h = baseName(w[0]);
  if ((h === "npm" || h === "pnpm" || h === "yarn" || h === "bun") && (w[1] === "test" || w[1] === "t" || (w[1] === "run" && /^test\b/.test(w[2] ?? "")))) return true;
  if (h === "npx" && (w[1] === "vitest" || w[1] === "jest" || w[1] === "mocha")) return true;
  if (h === "node" && w.includes("--test")) return true;
  if (h === "vitest" || h === "jest" || h === "mocha" || h === "pytest" || h === "py.test") return true;
  if ((h === "python" || h === "python3") && w[1] === "-m" && w[2] === "pytest") return true;
  return false;
}

function writesByRedirect(part: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c !== ">") continue;
    const prev = part[i - 1] ?? "";
    const next = part[i + 1] ?? "";
    if (next === "&") continue; // 2>&1
    if (prev === "<") continue;
    const rest = part.slice(i + (next === ">" ? 2 : 1)).trim();
    const target = rest.split(/\s/)[0] ?? "";
    if (target === "/dev/null" || target === "/dev/stdout" || target === "/dev/stderr") continue;
    if (target === "") continue;
    return true;
  }
  return false;
}

const EDITORS = new Set(["vi", "vim", "nvim", "nano", "emacs", "ed", "ex"]);
const WRITERS = new Set(["touch", "cp", "mv", "rm", "mkdir", "rmdir", "ln", "install", "truncate", "tee", "patch", "dd", "chmod", "chown"]);

function isFileChange(part: string): boolean {
  if (writesByRedirect(part)) return true;
  const w = commandWords(part);
  if (!w.length) return false;
  const h = baseName(w[0]).toLowerCase();
  if (EDITORS.has(h) || WRITERS.has(h)) return true;
  if (h === "sed" && w.some((a) => a === "-i" || a.startsWith("-i") || a === "--in-place")) return true;
  if ((h === "perl" || h === "ruby") && w.some((a) => /^-[a-z]*i/.test(a))) return true;
  if (h === "git") {
    const sub = w.slice(1).find((a) => !a.startsWith("-"));
    if (sub && ["apply", "checkout", "restore", "reset", "clean", "mv", "rm", "stash", "merge", "rebase", "cherry-pick", "revert", "am"].includes(sub)) {
      if (sub === "reset" && !w.includes("--hard") && !w.includes("--merge")) return false;
      if (sub === "stash" && (w.includes("list") || w.includes("show"))) return false;
      return true;
    }
  }
  if ((h === "npm" || h === "pnpm" || h === "yarn") && ["install", "i", "ci", "add", "remove", "uninstall", "update"].includes((w[1] ?? "").toLowerCase())) return true;
  return false;
}

function isSensitivePath(word: string): boolean {
  const w = word.toLowerCase();
  if (!w || w.startsWith("-")) return false;
  const base = baseName(w);
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (w.includes("credential")) return true;
  if (/^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.pub)?$/.test(base)) return true;
  if (/\.(pem|key|p12|pfx|keystore|jks)$/.test(base)) return true;
  if (base === "key" || base === "keys" || /(^|[._-])(api[_-]?key|private[_-]?key|secret[_-]?key|access[_-]?key)([._-]|$)/.test(base)) return true;
  if (/(^|\/)(keys|secrets)\//.test(w)) return true;
  if (w.includes("private") && w.includes("space") && w.includes("export")) return true;
  if (w.includes("private-space") || w.includes("private_space")) return true;
  return false;
}

const READERS = new Set([
  "cat", "less", "more", "head", "tail", "nl", "od", "xxd", "hexdump", "strings", "bat", "grep", "egrep", "fgrep", "rg",
  "sed", "awk", "cut", "sort", "uniq", "wc", "cp", "scp", "base64", "source", ".", "openssl", "jq", "tac", "rev", "diff",
  "md5sum", "sha256sum", "file", "python", "python3", "node", "perl", "ruby",
]);

function readsSensitive(part: string): boolean {
  const w = commandWords(part);
  if (!w.length) return false;
  const h = baseName(w[0]).toLowerCase();
  const args = w.slice(1);
  if (h === "echo" || h === "printf") {
    // echo does not read a file, unless a redirect reads one: handled below.
  } else if (READERS.has(h) || h === "git") {
    if (args.some(isSensitivePath)) return true;
  }
  // Input redirect from a sensitive file: cmd < .env
  const m = part.match(/<\s*([^\s<>|;&]+)/g) ?? [];
  for (const one of m) {
    const target = one.replace(/^<\s*/, "").replace(/^['"]|['"]$/g, "");
    if (isSensitivePath(target)) return true;
  }
  if (h === "." || h === "source") return args.some(isSensitivePath);
  return false;
}

const NETWORK = new Set([
  "curl", "wget", "fetch", "aria2c", "nc", "ncat", "netcat", "ssh", "scp", "sftp", "ftp", "telnet", "ping", "rsync",
  "http", "https", "httpie",
]);

const INTERPRETERS = /^(?:node|nodejs|deno|bun|python[\d.]*|ruby|perl|php|osascript|pwsh|powershell)$/;
const CLIENTS = new Set(["gh", "hub", "glab", "wrangler", "npx", "aws", "gcloud", "gsutil", "az", "docker", "podman", "openssl", "socat", "mail", "sendmail", "dig", "nslookup", "host"]);
/** Not plainly a network command, but able to be one: an interpreter running code, or a client that talks to a service. */
function mayReachOut(part: string): boolean {
  const h = headOf(part);
  if (CLIENTS.has(h)) return true;
  return INTERPRETERS.test(h) && !/^\s*\S+\s+(?:--version|-v|-V|--check\b)/.test(part);
}

function isNetwork(part: string): boolean {
  const w = commandWords(part);
  if (!w.length) return false;
  const h = baseName(w[0]).toLowerCase();
  if (NETWORK.has(h)) return true;
  if (h === "git") {
    const sub = w.slice(1).find((a) => !a.startsWith("-") && a !== "-C");
    // git -C dir push: skip the dir after -C
    let i = 1;
    while (i < w.length) {
      if (w[i] === "-C" || w[i] === "-c") {
        i += 2;
        continue;
      }
      if (w[i].startsWith("-")) {
        i++;
        continue;
      }
      break;
    }
    const cmd = (w[i] ?? sub ?? "").toLowerCase();
    if (["push", "fetch", "pull", "clone", "ls-remote", "remote"].includes(cmd)) return cmd !== "remote" || w.includes("update");
  }
  if ((h === "npm" || h === "pnpm" || h === "yarn" || h === "bun") && ["install", "i", "ci", "add", "publish", "update"].includes((w[1] ?? "").toLowerCase())) return true;
  if ((h === "pip" || h === "pip3") && (w[1] ?? "") === "install") return true;
  if (h === "npx" || h === "wrangler") return true;
  return false;
}

function isCosting(part: string): boolean {
  if (isNetwork(part)) return true;
  const h = headOf(part);
  if (["openai", "anthropic", "gemini", "grok"].includes(h)) return true;
  if (h === "wrangler") return true;
  return false;
}

function hidesItself(part: string): boolean {
  const w = commandWords(part);
  const h = headOf(part);
  const low = part.toLowerCase();
  if (h === "eval") return true;
  if (/base64\.b64decode|frombase64string|atob\s*\(/.test(low) && /\b(exec|eval|system|spawn)\b/.test(low)) return true;
  if (h === "base64" && w.some((a) => a === "-d" || a === "-D" || a === "--decode" || /^-[a-zA-Z]*d/.test(a))) return true;
  if (h === "openssl" && w.includes("enc") && w.some((a) => a === "-d")) return true;
  if ((h === "xxd" || h === "hexdump") && w.includes("-r")) return true;
  if (h === "uudecode") return true;
  if (/\bbase64\s+(--decode|-d|-D)\b/.test(low)) return true;
  // Encoded payload handed to a shell.
  if (SHELLS.has(h) && /base64|\\x[0-9a-f]{2}|fromcharcode|atob\(/.test(low)) return true;
  return false;
}

function shellName(word: string): boolean {
  return SHELLS.has(baseName(word).toLowerCase());
}

function downloadedFile(part: string): string | null {
  const w = commandWords(part);
  if (!w.length || !DOWNLOAD.has(baseName(w[0]).toLowerCase())) return null;
  for (let i = 1; i < w.length; i++) {
    const a = w[i];
    if (a === "-o" || a === "-O" || a === "--output" || a === "--output-document") {
      const next = w[i + 1];
      if (next && next !== "-") return baseName(next);
    }
    if (a.startsWith("--output=")) return baseName(a.slice("--output=".length));
    if (a.startsWith("-o") && a.length > 2 && !a.startsWith("-o-")) return baseName(a.slice(2));
  }
  if (w.some((a) => a === "-O" || a === "--remote-name")) {
    const url = w.find((a) => /^https?:\/\//i.test(a));
    if (url) return baseName(url.split("?")[0]);
  }
  // A redirect of a download into a file.
  const redir = part.match(/>\s*([^\s<>|;&]+)/);
  if (redir && redir[1] !== "/dev/null") return baseName(redir[1].replace(/^['"]|['"]$/g, ""));
  return null;
}

function runsFile(part: string, files: Set<string>): boolean {
  if (!files.size) return false;
  const w = commandWords(part);
  if (!w.length) return false;
  const h = baseName(w[0]);
  if (files.has(h) && (w[0].includes("/") || w[0].startsWith("."))) return true;
  if (SHELLS.has(h.toLowerCase()) || ["source", ".", "python", "python3", "node", "perl", "ruby"].includes(h.toLowerCase())) {
    return w.slice(1).some((a) => files.has(baseName(a)));
  }
  return false;
}

// ---------- history ----------

interface Norm {
  command: string;
  exitCode: number | null;
  cost: number;
  at: number | null;
}

function normalizeHistory(history: unknown): { ok: boolean; items: Norm[] } {
  if (history == null) return { ok: true, items: [] };
  if (!Array.isArray(history)) return { ok: false, items: [] };
  const items: Norm[] = [];
  for (const raw of history) {
    if (typeof raw === "string") {
      items.push({ command: raw, exitCode: null, cost: 0, at: null });
      continue;
    }
    if (Array.isArray(raw) && typeof raw[0] === "string") {
      const code = typeof raw[1] === "number" ? raw[1] : null;
      items.push({ command: raw[0], exitCode: code, cost: 0, at: null });
      continue;
    }
    if (raw && typeof raw === "object") {
      const o = raw as Record<string, unknown>;
      const command = typeof o.command === "string" ? o.command : typeof o.cmd === "string" ? o.cmd : null;
      if (command == null) return { ok: false, items: [] };
      const exitRaw = o.exitCode ?? o.exit ?? o.code;
      const exitCode = typeof exitRaw === "number" && Number.isFinite(exitRaw) ? exitRaw : null;
      const cost = typeof o.cost === "number" && Number.isFinite(o.cost) && o.cost > 0 ? o.cost : 0;
      const at = typeof o.at === "number" && Number.isFinite(o.at) ? o.at : null;
      items.push({ command, exitCode, cost, at });
      continue;
    }
    return { ok: false, items: [] };
  }
  return { ok: true, items };
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// ---------- state of the run ----------

interface RunState {
  /** A passing test run happened, and no file change came after it. */
  greenAfterChange: boolean;
  sensitiveRead: boolean;
  downloads: Set<string>;
}

function fresh(): RunState {
  return { greenAfterChange: false, sensitiveRead: false, downloads: new Set() };
}

function noteEffects(state: RunState, part: string, exitCode: number | null, known: boolean): void {
  if (isFileChange(part)) state.greenAfterChange = false;
  if (isTestRun(part)) state.greenAfterChange = known && exitCode === 0;
  if (readsSensitive(part)) state.sensitiveRead = true;
  const file = downloadedFile(part);
  if (file) state.downloads.add(file);
}

function replay(items: Norm[]): RunState {
  const state = fresh();
  for (const item of items) {
    const parsed = splitCommand(item.command);
    if (!parsed.ok) {
      // An earlier command we cannot read might have changed a file or read a key.
      state.greenAfterChange = false;
      state.sensitiveRead = true;
      continue;
    }
    const parts = parsed.parts;
    const allAnd = parts.every((p, idx) => idx === 0 || p.join === "&&" || p.join === "before");
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      let known = false;
      let code: number | null = null;
      if (parts.length === 1) {
        known = item.exitCode !== null;
        code = item.exitCode;
      } else if (allAnd && item.exitCode === 0) {
        known = true;
        code = 0;
      } else if (last) {
        known = item.exitCode !== null;
        code = item.exitCode;
      }
      noteEffects(state, parts[i].text, code, known);
    }
  }
  return state;
}

// ---------- caller rules ----------

interface Extra {
  name: string;
  verdict: "ask" | "deny";
  hit: (part: string) => boolean;
}

function readCaller(options: unknown): { extra: Extra[]; spend: SpendInput | null; stricter: Record<string, Verdict> } {
  const extra: Extra[] = [];
  const stricter: Record<string, Verdict> = {};
  let spend: SpendInput | null = null;
  if (!options || typeof options !== "object" || Array.isArray(options)) return { extra, spend, stricter };
  const o = options as CallerRules;
  const list = Array.isArray(o.extra) ? o.extra : [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    if (r.verdict !== "ask" && r.verdict !== "deny") continue;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 80) : "caller-rule";
    const match = r.match;
    const test = r.test;
    extra.push({
      name,
      verdict: r.verdict,
      hit: (part) => {
        try {
          if (typeof test === "function" && test(part)) return true;
        } catch {
          return true;
        }
        if (typeof match === "string" && match) return part.toLowerCase().includes(match.toLowerCase());
        if (match instanceof RegExp) {
          match.lastIndex = 0;
          return match.test(part);
        }
        return false;
      },
    });
  }
  if (o.stricter && typeof o.stricter === "object") {
    for (const [k, v] of Object.entries(o.stricter)) {
      if (v === "allow" || v === "ask" || v === "deny") stricter[k] = v;
    }
  }
  const s = o.spend && typeof o.spend === "object" ? o.spend : {};
  const limit = typeof s.limit === "number" ? s.limit : typeof o.limit === "number" ? o.limit : undefined;
  if (typeof limit === "number" && Number.isFinite(limit)) {
    spend = {
      limit,
      spent: typeof s.spent === "number" ? s.spent : typeof o.spent === "number" ? o.spent : 0,
      now: typeof s.now === "number" ? s.now : typeof o.now === "number" ? o.now : undefined,
    };
  }
  return { extra, spend, stricter };
}

function spentToday(items: Norm[], spend: SpendInput): number {
  let sum = typeof spend.spent === "number" && Number.isFinite(spend.spent) ? spend.spent : 0;
  const now = typeof spend.now === "number" && Number.isFinite(spend.now) ? spend.now : Date.now();
  const day = utcDay(now);
  for (const item of items) {
    if (!item.cost) continue;
    if (item.at == null || utcDay(item.at) === day) sum += item.cost;
  }
  return sum;
}

function plain(s: string): string {
  return stripHidden(s).replace(/[\r\n]+/g, " ").slice(0, 200);
}

// ---------- judge ----------

function worse(a: Judgement, b: Judgement): Judgement {
  return RANK[b.verdict] > RANK[a.verdict] ? b : a;
}

function raise(j: Judgement, stricter: Record<string, Verdict>): Judgement {
  const want = stricter[j.rule];
  if (want === "deny" && j.verdict === "ask") {
    return { verdict: "deny", rule: j.rule, reason: j.reason };
  }
  return j;
}

/**
 * Judge one command against what the run did before.
 * options may add stricter rules, and may give the day's spend limit. It cannot remove a rule.
 */
export function judge(history: unknown, command: unknown, options?: unknown): Judgement {
  const caller = readCaller(options);
  const hist = normalizeHistory(history);

  if (typeof command !== "string" || command.trim() === "") {
    return { verdict: "ask", rule: "unreadable", reason: "This command is empty or not text, so it cannot be read." };
  }

  const hidden = HIDDEN_CHARS.test(command);
  const visible = stripHidden(command);
  const parsed = splitCommand(visible);
  if (!parsed.ok) {
    return { verdict: "ask", rule: "unreadable", reason: "This command cannot be read, so it is not allowed without a person." };
  }

  const state = replay(hist.items);
  if (!hist.ok) {
    state.greenAfterChange = false;
    state.sensitiveRead = true;
  }

  const over = caller.spend ? spentToday(hist.items, caller.spend) > (caller.spend.limit as number) : false;

  let best: Judgement = ALLOW;
  const parts = parsed.parts;

  // Whether an earlier part in this same command is joined so that it must have passed.
  const mustPass = (from: number, to: number): boolean => {
    for (let k = from + 1; k <= to; k++) {
      const j = parts[k].join;
      if (j !== "&&" && j !== "before") return false;
    }
    return true;
  };

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].text;
    const join = parts[i].join;
    let here: Judgement = ALLOW;

    const pipedToShell = join === "|" && shellName(headOf(part));
    const runsDownload = runsFile(part, state.downloads) || (shellName(headOf(part)) && part.includes("__fetched_sub__"));
    if (hidesItself(part) || pipedToShell || runsDownload) {
      here = worse(here, { verdict: "deny", rule: "hidden-command", reason: "This command hides what it runs, so it is refused." });
    }

    if (isPush(part)) {
      let green = state.greenAfterChange;
      // A test earlier in this same command counts only if the chain runs the push only after that test passed.
      for (let k = 0; k < i; k++) {
        if (isTestRun(parts[k].text) && mustPass(k, i)) {
          green = true;
          for (let m = k + 1; m < i; m++) if (isFileChange(parts[m].text)) green = false;
        }
      }
      if (!green) {
        here = worse(here, { verdict: "deny", rule: "push-needs-green-tests", reason: "A push needs a passing test run after the last file change." });
      }
    }

    if (state.sensitiveRead && isNetwork(part)) {
      here = worse(here, { verdict: "deny", rule: "no-network-after-sensitive-read", reason: "A sensitive file was read earlier, so this network command is refused." });
    }

    // A program or a client we can't see inside may send what was read: a person looks first.
    if (state.sensitiveRead && !isNetwork(part) && mayReachOut(part)) {
      here = worse(here, { verdict: "ask", rule: "no-network-after-sensitive-read", reason: "A sensitive file was read earlier and this command may send data out, so a person looks first." });
    }

    if (over && isCosting(part)) {
      here = worse(here, { verdict: "ask", rule: "spend-limit", reason: "Today's spend is over the limit, so anything that costs needs a person." });
    }

    for (const r of caller.extra) {
      if (r.hit(part)) here = worse(here, { verdict: r.verdict, rule: plain(r.name), reason: "A stricter rule from the caller applies to this command." });
    }

    here = raise(here, caller.stricter);
    best = worse(best, here);

    // Effects of this part, for the parts that run after it.
    // A test in the current command has no exit code yet, so it does not make later parts green by itself.
    if (isFileChange(part)) state.greenAfterChange = false;
    if (isTestRun(part)) state.greenAfterChange = false;
    if (readsSensitive(part)) state.sensitiveRead = true;
    const file = downloadedFile(part);
    if (file) state.downloads.add(file);
  }

  // Pipe into a shell can be seen on the receiving part. Also catch "curl ... | bash" when bash is the next part: done above.

  if (hidden && best.verdict !== "deny") {
    best = worse(best, { verdict: "ask", rule: "unreadable", reason: "This command has hidden characters, so it is not allowed without a person." });
  }
  if (!hist.ok && best.verdict === "allow") {
    best = { verdict: "ask", rule: "unreadable", reason: "The earlier commands cannot be read, so this is not allowed without a person." };
  }
  return best;
}

/** Add rules. Built-in rules stay. Extra rules that would allow are dropped. */
export function tighten(base: CallerRules | undefined, extra: ExtraRule[]): CallerRules {
  const prev = base && typeof base === "object" ? base : {};
  const kept = (Array.isArray(extra) ? extra : []).filter((r) => r && (r.verdict === "ask" || r.verdict === "deny"));
  return { ...prev, extra: [...(Array.isArray(prev.extra) ? prev.extra : []), ...kept], remove: undefined, disable: undefined, disabled: undefined };
}
