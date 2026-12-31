// Change receipt for every run (runway 152, part 1, #343). Pure code: no network, no storage, no model, no clock.
// Part 2 wires it in.
import { evidenceLine, rankEvidence, type EvidenceRecord } from "./evidence";

export const NOT_GIVEN = "not given";
export const RISK_TIERS = [
  "words only",
  "app or docs",
  "behaviour",
  "sign-in, secrets, money, .github/, gates or data",
] as const;
export type RiskTier = (typeof RISK_TIERS)[number];
export const LINE_CHARS = 280;
const ITEMS_SHOWN = 3;

export interface ChangedFile {
  filename?: string;
  path?: string;
  previous_filename?: string;
}
export interface Verification {
  claim: string;
  command?: string;
  result?: string | number | boolean;
}
export interface ReceiptInput {
  objective?: string;
  changed?: string | string[];
  files?: (string | ChangedFile)[] | string;
  verified?: (Verification | string)[] | Verification | string;
  notVerified?: string | string[];
  risks?: string | string[];
  needsPerson?: string | string[];
}
export interface Verified {
  claim: string;
  command: string;
  result: string;
}
export interface Receipt {
  objective: string;
  changed: string[];
  files: string[] | typeof NOT_GIVEN;
  verified: Verified[] | typeof NOT_GIVEN;
  notVerified: string[];
  riskTier: RiskTier | typeof NOT_GIVEN;
  risks: string[];
  needsPerson: string[];
}

/** Only letters, numbers and simple punctuation remain: no mentions, links, markup or hidden characters. */
export function plainWords(v: unknown): string {
  let s: string;
  if (typeof v === "string") s = v;
  else if (typeof v === "number" && Number.isFinite(v)) s = String(v);
  else if (typeof v === "boolean") s = String(v);
  else return "";
  const clean = (t: string) => t
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Cs}]/gu, "")
    .replace(/[^\p{L}\p{M}\p{N} .,:/'()+\-=?!]/gu, " ")
    .replace(/:\/+/g, " ")
    .replace(/www\./gi, "www ")
    .replace(/member:/gi, "member ")
    .replace(/\s+/g, " ")
    .trim();
  s = clean(s);
  // Removing characters can leave text that changes again under normalization.
  for (let i = 0; i < 3; i++) {
    const next = clean(s);
    if (next === s) break;
    s = next;
  }
  return s;
}

const isObject = (v: unknown): v is object => typeof v === "object" && v !== null && !Array.isArray(v);

function get(v: unknown, key: string): unknown {
  if (!isObject(v) || !Object.prototype.hasOwnProperty.call(v, key)) return undefined;
  return (v as Record<string, unknown>)[key];
}

function list(v: unknown): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return [v];
  const out: unknown[] = [];
  for (let i = 0; i < v.length; i++) if (i in v) out.push(v[i]);
  return out;
}

const supplied = (v: unknown): string => {
  const s = plainWords(v);
  return s.toLowerCase() === NOT_GIVEN ? "" : s;
};

function words(v: unknown): string[] {
  const out = list(v).map((x) => plainWords(x)).filter(Boolean);
  return out.length ? out : [NOT_GIVEN];
}

const SENSITIVE: Set<string> = new Set([
  // sign-in
  "auth", "webauthn", "authn", "authz", "authentication", "authorization", "oauth", "login", "logins", "logout", "signin", "signup",
  "sso", "password", "passwords", "passkey", "passkeys", "session", "sessions", "door", "tenant", "tenants",
  "permission", "permissions",
  // secrets
  "secret", "secrets", "credential", "credentials", "key", "keys", "token", "tokens", "env", "pem", "vault",
  // money
  "money", "payment", "payments", "pay", "billing", "spend", "spending", "purchase", "purchases", "invoice", "invoices",
  "budget", "budgets", "stripe", "checkout",
  // gates
  "gate", "gates", "guard", "guards", "merge", "merges", "admission", "approval", "approvals", "approve", "codeowners",
  // data
  "data", "database", "databases", "db", "dbs", "migration", "migrations", "backup", "backups", "sql", "sqlite",
  "schema", "schemas", "store", "storage",
]);

const PROTECTED = new Set([
  "setup.sh", "deploy-web.sh", "import-x-api-collection.sh", "wrangler.toml", "wrangler.json", "wrangler.jsonc",
  "harbor.config.env", "package.json", "package-lock.json", "tsconfig.json", "agents.md", "claude.md",
]);
const PROTECTED_PATHS = new Set([
  "scripts/check-embeds.mjs", "scripts/dispatch.mjs", "scripts/risk-label.mjs",
  "src/spec.ts", "src/provider-rules.ts", "src/loop-guard.ts", "src/contract.ts", "src/worker.ts",
]);

/** The risk tier of one repository path. Anything not recognised is behaviour. */
export function tierOf(path: unknown): RiskTier {
  if (typeof path !== "string" || !path.trim()) return RISK_TIERS[2];
  const raw = path.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\\/g, "/").trim();
  const lower = raw.toLowerCase();
  const parts = lower.split("/").filter((p) => p && p !== ".");
  const name = parts[parts.length - 1] ?? "";
  const normalized = parts.join("/");

  const tokens = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  if (
    parts.includes(".github") ||
    PROTECTED.has(name) ||
    PROTECTED_PATHS.has(normalized) ||
    name === ".env" || name.startsWith(".env.") ||
    (parts.includes(".claude") && (name.startsWith("settings") || parts.includes("hooks"))) ||
    tokens.some((t) => SENSITIVE.has(t)) ||
    tokens.some((t, i) => (t === "sign" || t === "log") && (tokens[i + 1] === "in" || tokens[i + 1] === "on"))
  ) return RISK_TIERS[3];

  if (
    raw.startsWith("/") || raw.startsWith("~") || /^[a-z]:/.test(lower) ||
    parts.includes("..") || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(raw)
  ) return RISK_TIERS[2];

  const text = /\.(md|markdown|txt)$/.test(lower);
  const asset = /\.(css|html|js|mjs|ts|tsx|jsx|json|svg|png|jpe?g|webp|ico|woff2?|webmanifest)$/.test(lower);

  if (parts.length > 1) {
    const top = parts[0];
    if ((top === "harbor-app" || top === "web-theme") && (text || asset)) return RISK_TIERS[1];
    if (top === "docs" && (text || /\.(png|jpe?g|webp|svg)$/.test(lower))) return RISK_TIERS[1];
    if (top === "skills" && text) return RISK_TIERS[1];
    if (/^src\/css\/.+\.css$/.test(normalized)) return RISK_TIERS[1];
    if ((top === "knowledge" || top === "sprints") && text) return RISK_TIERS[0];
  } else if (text) {
    return RISK_TIERS[0];
  }
  return RISK_TIERS[2];
}

/** Paths, including the old path of a renamed file. */
function pathsOf(v: unknown): unknown[] {
  const out: unknown[] = [];
  for (const f of list(v)) {
    if (isObject(f)) {
      const current = get(f, "filename") ?? get(f, "path");
      out.push(current);
      const before = get(f, "previous_filename");
      if (before !== undefined && before !== null && before !== "") out.push(before);
    } else if (!(typeof f === "string" && !f.trim())) {
      out.push(f);
    }
  }
  return out;
}

function highest(paths: unknown[]): RiskTier | typeof NOT_GIVEN {
  if (!paths.length) return NOT_GIVEN;
  let top = 0;
  for (const p of paths) top = Math.max(top, RISK_TIERS.indexOf(tierOf(p)));
  return RISK_TIERS[top]!;
}

/** Cleaning a path may change how it reads; never lower a tier already recorded on a receipt. */
function retainedTier(input: unknown, paths: unknown[]): RiskTier | typeof NOT_GIVEN {
  const cleaned = paths.map((p) => (typeof p === "string" && plainWords(p)) || NOT_GIVEN);
  const original = highest(paths);
  const shown = highest(cleaned);
  const now = (RISK_TIERS as readonly unknown[]).indexOf(shown) > (RISK_TIERS as readonly unknown[]).indexOf(original) ? shown : original;
  const recorded = get(input, "riskTier");
  const at = (RISK_TIERS as readonly unknown[]).indexOf(recorded);
  const current = (RISK_TIERS as readonly unknown[]).indexOf(now);
  return paths.length && at > current ? RISK_TIERS[at]! : now;
}

function empty(): Receipt {
  return {
    objective: NOT_GIVEN,
    changed: [NOT_GIVEN],
    files: NOT_GIVEN,
    verified: NOT_GIVEN,
    notVerified: [NOT_GIVEN],
    riskTier: NOT_GIVEN,
    risks: [NOT_GIVEN],
    needsPerson: [NOT_GIVEN],
  };
}

/** Only what was given is written down. The risk tier alone is worked out, from the files changed. */
export function receipt(input?: unknown): Receipt {
  try {
    if (!isObject(input)) return empty();
    const givenFiles = get(input, "files");
    const paths = givenFiles === NOT_GIVEN ? [] : pathsOf(givenFiles);
    const files = paths.map((p) => (typeof p === "string" && plainWords(p)) || NOT_GIVEN);

    const verified: Verified[] = [];
    const moved: string[] = [];
    const givenVerified = get(input, "verified");
    for (const v of givenVerified === NOT_GIVEN ? [] : list(givenVerified)) {
      if (isObject(v)) {
        const claim = plainWords(get(v, "claim"));
        const command = supplied(get(v, "command"));
        const rawResult = get(v, "result");
        const result = supplied(rawResult);
        if (!claim && !command && !result) continue;
        // A check that reports failure, or that it did not run, has not verified anything.
        const failed = rawResult === false || isFailed(result);
        if (claim && claim.toLowerCase() !== NOT_GIVEN && (typeof get(v, "command") === "string") && command && result && !failed) {
          verified.push({ claim, command, result });
        } else {
          const details: string[] = [];
          if (!command || typeof get(v, "command") !== "string") details.push("command not given");
          else details.push(command);
          details.push(result ? "result: " + result : "result not given");
          moved.push((claim || NOT_GIVEN) + " (" + details.join(", ") + ")");
        }
      } else {
        const claim = plainWords(v);
        if (claim) moved.push(claim + " (command not given)");
      }
    }

    const stated = list(get(input, "notVerified")).map((x) => plainWords(x)).filter(Boolean);
    const notVerified = moved.length
      ? [...stated.filter((x) => x.toLowerCase() !== NOT_GIVEN), ...moved]
      : stated;

    return {
      objective: plainWords(get(input, "objective")) || NOT_GIVEN,
      changed: words(get(input, "changed")),
      files: files.length ? files : NOT_GIVEN,
      verified: verified.length ? verified : NOT_GIVEN,
      notVerified: notVerified.length ? notVerified : [NOT_GIVEN],
      riskTier: retainedTier(input, paths),
      risks: words(get(input, "risks")),
      needsPerson: words(get(input, "needsPerson")),
    };
  } catch {
    return empty();
  }
}

function isFailed(result: string): boolean {
  const s = result.toLowerCase();
  if (/^(fail|failed|failure|failing|error|skipped|skip|pending|cancelled|canceled|timed out|timeout|not run|not tested|not checked|unchecked|false)\b/.test(s)) return true;
  // "0 failed" and "0 of 12 failed" are not failures.
  for (const m of s.matchAll(/\b(\d+)\s+(?:(?:tests?|checks?)\s+)?(fail|fails|failed|failing|failures?|errors?)\b/g)) {
    if (Number(m[1]) > 0) {
      const before = s.slice(0, m.index);
      if (!/\b0\s+(?:of|\/)\s*$/.test(before)) return true;
    }
  }
  // Runners also print the word first: "pass 10, fail 2", "failed: 3".
  if (/\b(?:fail|failed|failures?|errors?)\s*[:=]?\s*[1-9]\d*\b(?!\s*(?:pass|ok))/.test(s)) return true;
  return /\bexit(?:ed)?(?:\s+code)?\s*[:=]?\s*[1-9]\d*\b/.test(s);
}

function cut(s: string, max: number): string {
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return chars.slice(0, Math.max(0, max - 3)).join("").trimEnd() + "...";
}

function line(label: string, items: string[]): string {
  const list = items.length ? items : [NOT_GIVEN];
  const shown = list.slice(0, ITEMS_SHOWN).map((x) => x || NOT_GIVEN);
  const more = list.length > ITEMS_SHOWN ? " (+" + (list.length - ITEMS_SHOWN) + " more)" : "";
  const whole = label + ": " + shown.join("; ") + more;
  if (Array.from(whole).length <= LINE_CHARS) return whole;

  // Give short entries what they need and share the rest among the long ones.
  let room = LINE_CHARS - label.length - 2 - more.length - 2 * (shown.length - 1);
  const sizes = new Array<number>(shown.length).fill(0);
  const order = shown.map((_, i) => i).sort((a, b) => Array.from(shown[a]!).length - Array.from(shown[b]!).length);
  order.forEach((idx, n) => {
    const share = Math.floor(room / (order.length - n));
    sizes[idx] = Math.min(Array.from(shown[idx]!).length, share);
    room -= sizes[idx]!;
  });
  return label + ": " + shown.map((x, i) => cut(x, sizes[i]!)).join("; ") + more;
}

/** A verification keeps its command and result visible even when its claim is long. */
function verifiedLine(verified: Verified[]): string {
  if (!verified.length) return line("Verified", [NOT_GIVEN]);
  const shown = verified.slice(0, ITEMS_SHOWN);
  const more = verified.length > ITEMS_SHOWN ? " (+" + (verified.length - ITEMS_SHOWN) + " more)" : "";
  const available = Math.floor((LINE_CHARS - "Verified: ".length - more.length - 2 * (shown.length - 1)) / shown.length);
  const entries = shown.map((v) => {
    const whole = v.claim + " (" + v.command + ": " + v.result + ")";
    if (Array.from(whole).length <= available) return whole;
    const room = available - 5;
    const command = cut(v.command, Math.max(12, Math.floor(room * 0.34)));
    const result = cut(v.result, Math.max(12, Math.floor(room * 0.34)));
    const claimRoom = available - Array.from(command).length - Array.from(result).length - 5;
    return cut(v.claim, claimRoom) + " (" + command + ": " + result + ")";
  });
  return "Verified: " + entries.join("; ") + more;
}

/**
 * The receipt as text for a phone: nine lines, never more than 14.
 * Pass what receipt() returned, or the same input; everything is cleaned again here.
 */
export function receiptText(input?: unknown): string {
  let r: Receipt;
  try {
    r = receipt(input);
  } catch {
    r = empty();
  }
  return [
    "Change receipt",
    line("Objective", [r.objective]),
    line("Changed", r.changed),
    line("Files", Array.isArray(r.files) ? r.files : [NOT_GIVEN]),
    verifiedLine(Array.isArray(r.verified) ? r.verified : []),
    line("Not verified", r.notVerified),
    line("Risk tier", [r.riskTier]),
    line("Risks", r.risks),
    line("Needs a person", r.needsPerson),
  ].join("\n");
}

// ---- Part 2 (#436): a receipt for a pull request, filled from what GitHub says ----
// Still pure: the caller reads GitHub and hands the answers in. Nothing here stores, calls out or reads a clock.
export const RECEIPT_EVERY_MS = 3_600_000;
const SECTION_ITEMS = 10;

/** The lines under a heading or bold label named `name` (Changed, Passed, Remains). null = there is no such part. */
export function bodySection(body: unknown, name: string): string[] | null {
  if (typeof body !== "string") return null;
  const names = "changed|passed|remains|next action";
  const head = new RegExp("^\\s*(?:#{1,6}\\s*|\\*\\*|__)?\\s*(" + names + ")\\b[^\\n:*_]{0,40}(?:\\*\\*|__)?\\s*:?\\s*(?:\\*\\*|__)?\\s*(.*)$", "i");
  let inside = false, found = false;
  const out: string[] = [];
  for (const raw of body.split(/\r\n|[\n\r\u2028\u2029]/)) {
    const m = head.exec(raw);
    const bare = /^\s*#{1,6}\s/.test(raw);
    if (m && (bare || /^\s*(?:\*\*|__)/.test(raw) || /^\s*[A-Za-z ]+:/.test(raw))) {
      inside = m[1]!.toLowerCase() === name.toLowerCase();
      if (inside) { found = true; if (m[2]!.trim()) out.push(m[2]!.trim()); }
      continue;
    }
    if (bare) { inside = false; continue; }
    if (inside) {
      const t = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/, "").trim();
      if (t) out.push(t);
    }
  }
  return found ? out.slice(0, SECTION_ITEMS) : null;
}

export interface GhCheckRun {
  name?: unknown; status?: unknown; conclusion?: unknown; head_sha?: unknown;
  started_at?: unknown; completed_at?: unknown; html_url?: unknown;
}
export interface PullFacts {
  sha: string;
  title?: unknown;
  body?: unknown;
  /** null = GitHub could not be read. [] = it was read and nothing changed. */
  files: ChangedFile[] | null;
  filesTruncated?: boolean;
  /** null = could not be read. [] = read, none on record. */
  runs: GhCheckRun[] | null;
  runsTruncated?: boolean;
}

const IGNORED = new Set(["neutral", "skipped"]);

/** The check runs of this exact commit. Others are dropped. Returns what is on record and how many have not finished. */
export function runRecords(runs: GhCheckRun[], sha: string): { records: EvidenceRecord[]; open: number; checks: Verified[]; failed: string[] } {
  const records: EvidenceRecord[] = [], checks: Verified[] = [], failed: string[] = [];
  let open = 0;
  runs.forEach((r) => {
    if (!r || typeof r !== "object" || typeof r.head_sha !== "string" || r.head_sha.toLowerCase() !== sha.toLowerCase()) return;
    const name = plainWords(r.name) || "a check";
    if (r.status !== "completed" || typeof r.conclusion !== "string") { open++; return; }
    if (IGNORED.has(r.conclusion)) return;
    const status = r.conclusion === "success" ? "pass" : "fail";
    // Anything but "success" is not a pass, including an answer we do not know.
    const t = Date.parse(String(r.completed_at ?? "")), s = Date.parse(String(r.started_at ?? ""));
    const check = /type|tsc/i.test(name) ? "types" : /test/i.test(name) ? "test" : "other"; // the time is only for ordering; a bad one sorts first
    records.push({ kind: "run", name, check, status, at: Number.isFinite(t) ? t : Number.isFinite(s) ? s : 0, ref: typeof r.html_url === "string" ? r.html_url : undefined });
    if (status === "pass") checks.push({ claim: name, command: "check run on this commit", result: "passed" });
    else failed.push(name + " (" + plainWords(r.conclusion) + ")");
  });
  return { records, open, checks, failed };
}

/** One evidence line from the check runs of the exact commit. Unread, unfinished and none on record are different answers. */
export function pullEvidenceLine(runs: GhCheckRun[] | null, sha: string, truncated = false): string {
  if (!runs) return "Evidence: could not read the checks.";
  const { records, open } = runRecords(runs, sha);
  const red = records.some((r) => r.kind === "run" && r.status === "fail");
  if (!red && truncated) return "Evidence: could not read all the checks.";
  if (!red && open) return "Evidence: none (0/4), checks still running.";
  if (!red && records.length && records.every((r) => r.kind === "run" && r.status === "pass")) records.push({ kind: "log", errors: 0 });
  return evidenceLine(rankEvidence(records));
}

/** The receipt and its evidence line as one message. What GitHub does not say is "not given", never a guess. */
export function pullReceiptText(f: PullFacts): string {
  const sha = typeof f?.sha === "string" ? f.sha : "";
  const runs = Array.isArray(f?.runs) ? f.runs : null;
  const { checks, failed } = runs ? runRecords(runs, sha) : { checks: [] as Verified[], failed: [] as string[] };
  const claimed = bodySection(f?.body, "Passed") ?? [];
  const risks: string[] = [];
  if (!Array.isArray(f?.files)) risks.push("the files could not be read");
  else if (f.filesTruncated) risks.push("only the first files were read");
  if (!runs) risks.push("the checks could not be read");
  const remains = bodySection(f?.body, "Remains");
  const text = receiptText({
    objective: f?.title,
    changed: bodySection(f?.body, "Changed") ?? undefined,
    files: Array.isArray(f?.files) ? f.files : undefined,
    verified: checks,
    notVerified: [...failed.map((x) => "failed: " + x), ...claimed.map((c) => "body says: " + c)],
    risks,
    needsPerson: remains ?? undefined,
  });
  return text + "\n" + pullEvidenceLine(runs, sha, !!f?.runsTruncated);
}

/** One receipt per commit, and a new commit gets one at most once an hour. A bad record never blocks the first one. */
export function receiptDue(prev: unknown, sha: string, now: number): boolean {
  if (!sha || !Number.isFinite(now)) return false;
  const p = prev as { sha?: unknown; at?: unknown } | null | undefined;
  if (!p || typeof p !== "object" || typeof p.sha !== "string" || typeof p.at !== "number" || !Number.isFinite(p.at)) return true;
  if (p.sha.toLowerCase() === sha.toLowerCase()) return false;
  return now - p.at >= RECEIPT_EVERY_MS || now < p.at - RECEIPT_EVERY_MS; // a clock set far back is not a reason to stay silent
}
