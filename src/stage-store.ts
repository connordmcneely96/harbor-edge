/**
 * Stage store for pull requests (runway 90, part 2).
 *
 * Persists one `Stage` per (repo, pr) in SQLite and moves it strictly through
 * `checkResult`, `block`, `unblock`, and `markMerged` from `src/stage-ladder.ts`.
 * Pure synchronous SQL on the Durable Object's SQLite (no network I/O, no awaits),
 * so concurrent webhook/sync calls cannot interleave a read-modify-write.
 */
import { CLEAN_CHECKS_NEEDED, START, block, checkResult, markMerged, stageLabel, unblock, type Stage } from "./stage-ladder";

export const MIN_WATCH_GAP_MS = 10 * 60_000;
export const QUESTION_MAX = 200;
export const NO_QUESTION = "No question written";
export const STAGE_UNKNOWN = "stage unknown";
export const PRIVATE_BLOCKED_LABEL = "Blocked (open its Space)";

const MAX_SEEN_RUNS = 200;
const MAX_ID_LEN = 120;

export interface StageSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export interface BoardStage {
  kind: Stage["kind"] | "unknown";
  label: string;
  question?: string | null;
  mergedBy?: string;
  private?: true;
}

export interface StageCheckInput {
  repo: string;
  pr: number;
  headSha: string;
  runId?: string | number | null;
  conclusion: string | null | undefined;
  now?: number;
  source?: "run" | "reread";
}

export type StageMoveReason =
  | "ok"
  | "invalid"
  | "no_head"
  | "duplicate_run"
  | "duplicate_commit"
  | "too_soon"
  | "blocked"
  | "terminal"
  | "already_done"
  | "invalid_merger"
  | "unchanged"
  | "corrupt"
  | "reset_commit"
  | "unblocked";

export interface StageMoveResult {
  stage: Stage | null;
  changed: boolean;
  reason: StageMoveReason;
}

export type StageRowResult =
  | { status: "missing" }
  | { status: "unknown" }
  | { status: "ok"; stage: Stage; headSha: string; seenRuns: string[]; lastCleanAt: number | null; updatedAt: number };

export function ensureStageTable(sql: StageSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS pr_stages (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    head_sha TEXT NOT NULL DEFAULT '',
    stage_json TEXT NOT NULL,
    seen_runs TEXT NOT NULL DEFAULT '[]',
    last_clean_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (repo, pr)
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS stage_alerts (
    item_id TEXT NOT NULL,
    qkey TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (item_id, qkey)
  )`);
}

function normRepo(repo: string): string {
  return typeof repo === "string" ? repo.trim().toLowerCase() : "";
}

function isValidPr(pr: unknown): pr is number {
  return typeof pr === "number" && Number.isInteger(pr) && pr > 0;
}

function cleanSha(sha: unknown): string {
  return typeof sha === "string" ? sha.trim().toLowerCase().slice(0, MAX_ID_LEN) : "";
}

function safeNow(now: unknown): number {
  return typeof now === "number" && Number.isFinite(now) ? now : Date.now();
}

function parseSeenRuns(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function capRuns(runs: string[]): string[] {
  return runs.length > MAX_SEEN_RUNS ? runs.slice(runs.length - MAX_SEEN_RUNS) : runs;
}

function parseStageObj(v: unknown, allowBlocked: boolean): Stage | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  switch (o.kind) {
    case "working":
      return { kind: "working" };
    case "watching":
      if (typeof o.clean === "number" && Number.isInteger(o.clean) && o.clean >= 1 && o.clean < CLEAN_CHECKS_NEEDED) {
        return { kind: "watching", clean: o.clean };
      }
      return null;
    case "ready":
      return { kind: "ready" };
    case "blocked": {
      if (!allowBlocked) return null;
      const q = typeof o.question === "string" ? o.question.trim() : "";
      if (!q) return null;
      const from = parseStageObj(o.from, false);
      if (!from || from.kind === "blocked" || from.kind === "done") return null;
      return { kind: "blocked", question: q, from };
    }
    case "done": {
      const who = typeof o.mergedBy === "string" ? o.mergedBy.trim() : "";
      if (!who || /\[bot\]$/i.test(who)) return null;
      return { kind: "done", mergedBy: who };
    }
    default:
      return null;
  }
}

/** Validate a stored stage JSON string or object; returns null if invalid. */
export function parseStage(raw: unknown): Stage | null {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parseStageObj(parsed, true);
  } catch {
    return null;
  }
}

function sameStage(a: Stage, b: Stage): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "watching" && b.kind === "watching") return a.clean === b.clean;
  if (a.kind === "blocked" && b.kind === "blocked") return a.question === b.question;
  if (a.kind === "done" && b.kind === "done") return a.mergedBy === b.mergedBy;
  return true;
}

/** Clean and cut a builder's question to `max` characters without splitting surrogate pairs. */
export function clipQuestion(text: unknown, max = QUESTION_MAX): string {
  if (typeof text !== "string") return "";
  const cleaned = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned || max <= 0) return "";
  let out = "";
  for (const ch of cleaned) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trimEnd();
}

/** Deterministic 64-bit FNV-1a hex fingerprint for alert deduplication (no plaintext stored for private cards). */
export function questionKey(question: string): string {
  const norm = clipQuestion(question).toLowerCase();
  if (!norm) return "none";
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + 0x9e37), 0x01000193) >>> 0;
  }
  return `q:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function cleanQuestionLine(raw: string): string {
  return raw
    .trim()
    .replace(/^[-*]\s+/, "")
    .replace(/^#{1,4}\s+/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1")
    .trim();
}

/**
 * Pull the builder's own question from its latest status comment (or the comment matching `at`).
 * Returns "" when no question was written so the board shows "No question written".
 */
export function extractBlockedQuestion(
  comments: readonly { user?: { login?: string } | null; body?: string | null; created_at?: string }[],
  at?: string,
): string {
  if (!Array.isArray(comments) || !comments.length) return "";
  const bot = comments.filter((c) => /claude/i.test(c?.user?.login ?? "") && /^\*\*Claude/.test(c?.body ?? ""));
  if (!bot.length) return "";
  const chosen = (at ? bot.find((c) => String(c.created_at ?? "") === at) : undefined)
    ?? [...bot].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))).pop();
  if (!chosen?.body) return "";

  const lines = String(chosen.body).split(/\r?\n/);
  let inFence = false;
  let waitNextLine = false;
  let firstQuestion = "";

  for (const raw of lines) {
    const line = raw.trim();
    if (/^```/.test(line)) { inFence = !inFence; waitNextLine = false; continue; }
    if (inFence || !line || /^---+$/.test(line) || /^\*\*Claude (finished|encountered|Code is working)/.test(line)) continue;

    if (waitNextLine) {
      const next = cleanQuestionLine(line);
      if (next && !/^(none|n\/a|-)$/i.test(next)) return clipQuestion(next);
      waitNextLine = false;
    }

    const labeled =
      line.match(/^(?:[-*]\s*)?(?:#{1,4}\s*)?(?:\*\*|__)?(?:question|blocked on|needs answer)(?:(?:\*\*|__)?\s*[:：]|\s*[:：]\s*(?:\*\*|__)?)\s*(.*)$/i)
      ?? line.match(/^(?:[-*]\s*)?(?:#{1,4}\s+)(?:\*\*|__)?(?:question|blocked on|needs answer)(?:\*\*|__)?\s*$/i);
    if (labeled) {
      const val = cleanQuestionLine(labeled[1] ?? "").replace(/^(?:\*\*|__)/, "").replace(/(?:\*\*|__)$/, "").trim();
      if (!val) { waitNextLine = true; continue; }
      if (!/^(none|n\/a|-)$/i.test(val)) return clipQuestion(val);
      continue;
    }

    if (!firstQuestion) {
      const noUrls = line.replace(/https?:\/\/\S+/gi, "");
      if (/[?]["')\]*_]*$/.test(noUrls.trim())) {
        const candidate = cleanQuestionLine(line);
        if (candidate) firstQuestion = clipQuestion(candidate);
      }
    }
  }

  return firstQuestion;
}

/** Claim a one-time alert slot for (itemId, qKey). Synchronous so concurrent callers only ping once. */
export function claimBlockedAlert(sql: StageSql, itemId: string, qKey: string, now = Date.now()): boolean {
  const id = typeof itemId === "string" ? itemId.trim() : "";
  const key = typeof qKey === "string" ? qKey.trim() : "";
  if (!id || !key) return false;
  try {
    ensureStageTable(sql);
    if (sql.exec("SELECT 1 FROM stage_alerts WHERE item_id = ? AND qkey = ?", id, key).toArray().length) return false;
    sql.exec("INSERT INTO stage_alerts (item_id, qkey, at) VALUES (?, ?, ?)", id, key, safeNow(now));
    return true;
  } catch {
    return false;
  }
}

/** Read-only lookup of a PR's stored stage. Never writes; distinguishes missing vs unreadable/corrupt. */
export function readStageRow(sql: StageSql, repo: string, pr: number): StageRowResult {
  const r = normRepo(repo);
  if (!r || !isValidPr(pr)) return { status: "missing" };
  try {
    const row = sql.exec(
      "SELECT head_sha, stage_json, seen_runs, last_clean_at, updated_at FROM pr_stages WHERE repo = ? AND pr = ?",
      r, pr,
    ).toArray()[0];
    if (!row) return { status: "missing" };
    const stage = parseStage(row.stage_json);
    if (!stage) return { status: "unknown" };
    const lastClean = row.last_clean_at == null ? null : Number(row.last_clean_at);
    return {
      status: "ok",
      stage,
      headSha: typeof row.head_sha === "string" ? row.head_sha : "",
      seenRuns: parseSeenRuns(row.seen_runs),
      lastCleanAt: lastClean != null && Number.isFinite(lastClean) ? lastClean : null,
      updatedAt: Number.isFinite(Number(row.updated_at)) ? Number(row.updated_at) : 0,
    };
  } catch (err) {
    if (/no such table/i.test(String(err))) return { status: "missing" };
    return { status: "unknown" };
  }
}

/** Shape shown on the Builds board. Missing -> null (keep today's board); broken -> "stage unknown". */
export function readBoardStage(sql: StageSql, repo: string, pr: number, isPrivate = false): BoardStage | null {
  const row = readStageRow(sql, repo, pr);
  if (row.status === "missing") return null;
  if (row.status === "unknown") return { kind: "unknown", label: STAGE_UNKNOWN };
  const s = row.stage;
  if (s.kind === "blocked") {
    if (isPrivate) return { kind: "blocked", label: stageLabel(s), private: true, question: null };
    const q = clipQuestion(s.question);
    return { kind: "blocked", label: stageLabel(s), question: q && q !== NO_QUESTION ? q : null };
  }
  if (s.kind === "done") return { kind: "done", label: stageLabel(s), mergedBy: s.mergedBy };
  return { kind: s.kind, label: stageLabel(s) };
}

function saveRow(sql: StageSql, repo: string, pr: number, headSha: string, stage: Stage, seenRuns: string[], lastCleanAt: number | null, now: number): void {
  sql.exec(
    "INSERT OR REPLACE INTO pr_stages (repo, pr, head_sha, stage_json, seen_runs, last_clean_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    repo, pr, headSha, JSON.stringify(stage), JSON.stringify(capRuns(seenRuns)), lastCleanAt, now,
  );
}

/**
 * Record one finished check run (or a GitHub re-read) on a PR's head commit.
 * - Same run ID or same commit (when no run ID is given) counts once.
 * - A re-read clean result counts only if at least MIN_WATCH_GAP_MS after the last clean result.
 * - A new head commit resets to Working via `checkResult(..., false)` before applying this result.
 * - Blocked and Done ignore checks via `checkResult`.
 */
export function recordStageCheck(sql: StageSql, input: StageCheckInput): StageMoveResult {
  const repo = normRepo(input?.repo);
  if (!repo || !isValidPr(input?.pr)) return { stage: null, changed: false, reason: "invalid" };
  const sha = cleanSha(input.headSha);
  if (!sha) return { stage: null, changed: false, reason: "no_head" };
  const now = safeNow(input.now);
  const passed = input.conclusion === "success";
  const hasRunId = input.runId != null && String(input.runId).trim() !== "";
  const runKey = hasRunId ? `run:${String(input.runId).trim().slice(0, MAX_ID_LEN)}` : null;
  const isReread = input.source === "reread";

  try {
    ensureStageTable(sql);
    const existing = readStageRow(sql, repo, input.pr);
    if (existing.status === "unknown") return { stage: null, changed: false, reason: "corrupt" };

    let prevStage: Stage = existing.status === "ok" ? existing.stage : START;
    let current: Stage = prevStage;
    let seenRuns: string[] = existing.status === "ok" ? [...existing.seenRuns] : [];
    let lastCleanAt: number | null = existing.status === "ok" ? existing.lastCleanAt : null;
    let resetForCommit = false;

    if (current.kind === "done") return { stage: current, changed: false, reason: "terminal" };
    if (current.kind === "blocked") return { stage: current, changed: false, reason: "blocked" };

    if (existing.status === "ok" && existing.headSha && existing.headSha !== sha) {
      current = checkResult(current, false);
      seenRuns = [];
      lastCleanAt = null;
      resetForCommit = true;
    }

    const dedupKey = runKey ?? (isReread ? null : `sha:${sha}:${passed ? "pass" : "fail"}`);
    if (dedupKey && seenRuns.includes(dedupKey)) {
      return { stage: current, changed: false, reason: runKey ? "duplicate_run" : "duplicate_commit" };
    }
    if (passed && isReread && lastCleanAt != null && now - lastCleanAt < MIN_WATCH_GAP_MS) {
      return { stage: current, changed: false, reason: "too_soon" };
    }

    const next = checkResult(current, passed);
    if (dedupKey) seenRuns.push(dedupKey);
    const nextCleanAt = passed ? now : null;
    saveRow(sql, repo, input.pr, sha, next, seenRuns, nextCleanAt, now);

    const changed = existing.status === "missing" || resetForCommit || !sameStage(prevStage, next);
    return { stage: next, changed, reason: resetForCommit ? "reset_commit" : changed ? "ok" : "unchanged" };
  } catch {
    return { stage: null, changed: false, reason: "corrupt" };
  }
}

/** Block a PR with the builder's question (or "No question written" when empty). */
export function recordStageBlock(sql: StageSql, repo: string, pr: number, question: string, now = Date.now()): StageMoveResult {
  const r = normRepo(repo);
  if (!r || !isValidPr(pr)) return { stage: null, changed: false, reason: "invalid" };
  const q = clipQuestion(question) || NO_QUESTION;
  const at = safeNow(now);
  try {
    ensureStageTable(sql);
    const existing = readStageRow(sql, r, pr);
    if (existing.status === "unknown") return { stage: null, changed: false, reason: "corrupt" };
    const current = existing.status === "ok" ? existing.stage : START;
    if (current.kind === "done") return { stage: current, changed: false, reason: "terminal" };
    const next = block(current, q);
    const headSha = existing.status === "ok" ? existing.headSha : "";
    const seenRuns = existing.status === "ok" ? existing.seenRuns : [];
    const lastCleanAt = existing.status === "ok" ? existing.lastCleanAt : null;
    saveRow(sql, r, pr, headSha, next, seenRuns, lastCleanAt, at);
    const changed = existing.status === "missing" || !sameStage(current, next);
    return { stage: next, changed, reason: changed ? "blocked" : "unchanged" };
  } catch {
    return { stage: null, changed: false, reason: "corrupt" };
  }
}

/** Clear a blocked PR back to Working, restarting checks from scratch. */
export function recordStageUnblock(sql: StageSql, repo: string, pr: number, now = Date.now()): StageMoveResult {
  const r = normRepo(repo);
  if (!r || !isValidPr(pr)) return { stage: null, changed: false, reason: "invalid" };
  const at = safeNow(now);
  try {
    ensureStageTable(sql);
    const existing = readStageRow(sql, r, pr);
    if (existing.status === "unknown") return { stage: null, changed: false, reason: "corrupt" };
    if (existing.status === "missing" || existing.stage.kind !== "blocked") {
      return { stage: existing.status === "ok" ? existing.stage : null, changed: false, reason: "unchanged" };
    }
    const next = unblock(existing.stage);
    saveRow(sql, r, pr, existing.headSha, next, [], null, at);
    return { stage: next, changed: true, reason: "unblocked" };
  } catch {
    return { stage: null, changed: false, reason: "corrupt" };
  }
}

/** Move a PR to Done using the human GitHub login that merged it (bots and blank names refused by markMerged). */
export function recordStageMerged(sql: StageSql, repo: string, pr: number, mergedBy: string, now = Date.now()): StageMoveResult {
  const r = normRepo(repo);
  if (!r || !isValidPr(pr)) return { stage: null, changed: false, reason: "invalid" };
  const at = safeNow(now);
  try {
    ensureStageTable(sql);
    const existing = readStageRow(sql, r, pr);
    const current = existing.status === "ok" ? existing.stage : START;
    const headSha = existing.status === "ok" ? existing.headSha : "";
    const seenRuns = existing.status === "ok" ? existing.seenRuns : [];
    const lastCleanAt = existing.status === "ok" ? existing.lastCleanAt : null;
    let next: Stage;
    try {
      next = markMerged(current, mergedBy);
    } catch {
      return { stage: existing.status === "ok" ? current : null, changed: false, reason: "invalid_merger" };
    }
    if (existing.status === "ok" && current.kind === "done") {
      return { stage: current, changed: false, reason: "already_done" };
    }
    saveRow(sql, r, pr, headSha, next, seenRuns, lastCleanAt, at);
    return { stage: next, changed: true, reason: "ok" };
  } catch {
    return { stage: null, changed: false, reason: "corrupt" };
  }
}
