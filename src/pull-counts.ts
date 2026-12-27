// 638V correction (runway 29i): count every pull request in our build repos, card or not.
//
// `pulls` only stores pull requests tied to a Harbor card, and `updated_at` moves on late check results.
// This table holds only (repo, pr, state, merged_at) so standup and status count every PR once, use GitHub's
// merge time, skip drafts, and never let a repeated or late event reopen a merged PR.
// Pure SQL on the Durable Object's SQLite, so tests run it on node:sqlite.

export interface PullCountSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export type PullCountState = "open" | "draft" | "closed" | "merged";
export interface PullCountSnapshot { review: number; merged: number }
export interface PullReadGap { pullsFailed: string[]; mergesFailed: string[] }
export interface PullRecord { number?: number; state?: string; draft?: boolean; merged?: boolean; merged_at?: string | null }
export interface MainMergeRecord { pr: number; at: number }

const DAY_MS = 86_400_000;

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function validPr(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0;
}

export function ensurePullCounts(sql: PullCountSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS pull_counts (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    state TEXT NOT NULL,
    merged_at INTEGER,
    PRIMARY KEY (repo, pr)
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS pull_gaps (id INTEGER PRIMARY KEY CHECK (id = 1), gaps TEXT NOT NULL)`);
}

/**
 * Record one pull request's state for counting. Keyed by (repo, pr), so repeats count once.
 * A merged row never moves back to open, draft or closed, and keeps its first known merge time.
 */
export function recordPullCount(sql: PullCountSql, repo: string, pr: number, state: PullCountState, mergedAt: number | null = null): boolean {
  if (!repo || !validPr(pr)) return false;
  const at = state === "merged" && mergedAt !== null && Number.isFinite(mergedAt) && mergedAt > 0 ? mergedAt : null;
  try {
    sql.exec(
      `INSERT INTO pull_counts (repo, pr, state, merged_at) VALUES (?,?,?,?)
       ON CONFLICT(repo, pr) DO UPDATE SET
         state = CASE WHEN pull_counts.state = 'merged' THEN 'merged' ELSE excluded.state END,
         merged_at = CASE
           WHEN pull_counts.state = 'merged' THEN COALESCE(pull_counts.merged_at, excluded.merged_at)
           ELSE excluded.merged_at
         END`,
      repo, pr, state, at,
    );
    return true;
  } catch {
    return false;
  }
}

/** Update pull_counts from a GitHub `pull_request` webhook payload. Returns true when recorded. */
export function recordPullWebhook(sql: PullCountSql, repo: string, action: string | undefined, pr: PullRecord | undefined, now = Date.now()): boolean {
  if (!pr || !validPr(pr.number)) return false;
  if (action === "closed") {
    if (pr.merged || pr.merged_at) return recordPullCount(sql, repo, pr.number, "merged", parseMs(pr.merged_at) ?? now);
    return recordPullCount(sql, repo, pr.number, "closed", null);
  }
  if (action === "opened" || action === "reopened") return recordPullCount(sql, repo, pr.number, pr.draft ? "draft" : "open", null);
  if (action === "ready_for_review") return recordPullCount(sql, repo, pr.number, "open", null);
  if (action === "converted_to_draft") return recordPullCount(sql, repo, pr.number, "draft", null);
  return false;
}

/** Update pull_counts from a GitHub pulls list response already fetched by sync or stall sweep. */
export function recordPullList(sql: PullCountSql, repo: string, pulls: PullRecord[]): number {
  let n = 0;
  for (const pr of pulls) {
    if (!pr || !validPr(pr.number)) continue;
    if (pr.merged || pr.merged_at) {
      if (recordPullCount(sql, repo, pr.number, "merged", parseMs(pr.merged_at))) n++;
    } else if (pr.state === "open") {
      if (recordPullCount(sql, repo, pr.number, pr.draft ? "draft" : "open", null)) n++;
    } else if (pr.state === "closed") {
      if (recordPullCount(sql, repo, pr.number, "closed", null)) n++;
    }
  }
  return n;
}

/** Update pull_counts from merge commits parsed by mainMerges(). */
export function recordMainMerges(sql: PullCountSql, repo: string, merges: MainMergeRecord[]): number {
  let n = 0;
  for (const m of merges) {
    if (recordPullCount(sql, repo, m.pr, "merged", m.at > 0 && Number.isFinite(m.at) ? m.at : null)) n++;
  }
  return n;
}

/** What the last sync could not read. Kept in storage, so a restart never turns an unread count into a plain 0. */
export function readPullGaps(sql: PullCountSql): PullReadGap {
  try {
    const g = JSON.parse(String(sql.exec("SELECT gaps FROM pull_gaps WHERE id = 1").toArray()[0]?.gaps)) as PullReadGap;
    if (Array.isArray(g?.pullsFailed) && Array.isArray(g?.mergesFailed)) return g;
  } catch { /* nothing saved: no gap on record */ }
  return { pullsFailed: [], mergesFailed: [] };
}

/** Writes only when the answer changed: a sync can run from a Bridge read, and a read that finds nothing new writes nothing. */
export function savePullGaps(sql: PullCountSql, gaps: PullReadGap): void {
  const next = JSON.stringify({ pullsFailed: [...gaps.pullsFailed].sort(), mergesFailed: [...gaps.mergesFailed].sort() });
  if (next !== JSON.stringify(readPullGaps(sql))) sql.exec("INSERT OR REPLACE INTO pull_gaps (id, gaps) VALUES (1, ?)", next);
}

/** Non-draft open PRs waiting for review, and PRs merged in the last 24 hours by GitHub's merge time. */
export function readPullCounts(sql: PullCountSql, now = Date.now()): PullCountSnapshot {
  const n = (q: string, ...args: unknown[]) => Number(sql.exec(q, ...args).toArray()[0]?.n ?? 0);
  return {
    review: n("SELECT COUNT(*) AS n FROM pull_counts WHERE state = 'open'"),
    merged: n("SELECT COUNT(*) AS n FROM pull_counts WHERE state = 'merged' AND merged_at > ?", now - DAY_MS),
  };
}

/**
 * Format the standup line shared by `@LLD Agent status` and the morning digest.
 * Shows even with no dispatched card when there is something to count (or a GitHub read gap to warn about).
 * Never shows 0 as a fact for a count GitHub could not supply.
 */
export function renderStandup(
  counts: PullCountSnapshot,
  opts: { dispatched: number; queued: number; gaps?: PullReadGap },
): string {
  const pullsFailed = opts.gaps?.pullsFailed ?? [];
  const mergesFailed = opts.gaps?.mergesFailed ?? [];
  const failed = [...new Set([...pullsFailed, ...mergesFailed])];
  const incomplete = failed.length > 0;
  if (!opts.dispatched && !opts.queued && !counts.review && !counts.merged && !incomplete) return "";
  const openText = pullsFailed.length
    ? "open PRs unknown"
    : `${counts.review} PR${counts.review === 1 ? "" : "s"} waiting for review`;
  const mergedText = !counts.merged && incomplete
    ? "merged count unknown"
    : `${counts.merged} merged in the last day`;
  const queuedText = opts.queued ? ` · ${opts.queued} queued for a lane` : "";
  const gapText = incomplete
    ? ` (count may be incomplete: couldn't read GitHub for ${failed.map((r) => r.split("/")[1] || r).join(", ")})`
    : "";
  return `\n🧭 **Standup:** ${openText} · ${mergedText}${queuedText}${gapText}.`;
}
