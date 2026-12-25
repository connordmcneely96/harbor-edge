/**
 * T08 · One inbox for mentions, merges, timers and webhooks (runway 104).
 *
 * One table in the Durable Object's own SQLite. Each row has a stable key (kind + key), so a repeated
 * webhook adds nothing. A worker claims a row with a time limit (a lease); if it crashes, the lease runs
 * out and the next worker claims the row again. A row is finished only by `complete`, after the work is done.
 * First kind moved over: "train" (src/train.ts hand-off notes). Other kinds stay on their present path.
 * Pure SQL, no Workers imports, so tests run it on node:sqlite.
 */

/** The slice of `ctx.storage.sql` used here. */
export interface InboxSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }

export type InboxKind = "train" | "mention" | "merge" | "timer" | "webhook" | "room";
export interface InboxRow { id: number; kind: string; key: string; payload: string; attempts: number }

export const LEASE_MS = 120_000;
export const MAX_ATTEMPTS = 6;
/** Wait after a clean failure, doubling each time: 30 s, 1, 2, 4, 8 minutes. Long enough to ride out a deploy or a restart. */
export const RETRY_MS = 30_000;
const KEEP_DONE_MS = 7 * 86_400_000;

export function ensureInbox(sql: InboxSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    claimed_by TEXT, lease_until INTEGER, created_at INTEGER NOT NULL, done_at INTEGER,
    UNIQUE (kind, key))`);
}

/** Add an event. Returns false when the same kind + key is already there (pending, claimed or done). One that was given up on starts over. */
export function enqueue(sql: InboxSql, kind: InboxKind, key: string, payload: unknown, now = Date.now()): boolean {
  if (sql.exec("SELECT 1 AS x FROM inbox WHERE kind = ? AND key = ? AND state = 'failed'", kind, key).toArray().length) {
    sql.exec("UPDATE inbox SET state = 'pending', attempts = 0, lease_until = NULL, claimed_by = NULL, payload = ? WHERE kind = ? AND key = ?", JSON.stringify(payload ?? null), kind, key);
    return true;
  }
  const before = sql.exec("SELECT 1 AS x FROM inbox WHERE kind = ? AND key = ?", kind, key).toArray().length;
  if (before) return false;
  sql.exec("INSERT OR IGNORE INTO inbox (kind, key, payload, created_at) VALUES (?,?,?,?)", kind, key, JSON.stringify(payload ?? null), now);
  return true;
}

/** Claim one row of `kind`: a pending one, or one whose lease ran out. Null when there is nothing to do. */
export function claim(sql: InboxSql, kind: InboxKind, worker: string, now = Date.now(), leaseMs = LEASE_MS): InboxRow | null {
  const row = sql.exec(
    "SELECT id, kind, key, payload, attempts FROM inbox WHERE kind = ? AND attempts < ? AND state IN ('pending','claimed') AND (lease_until IS NULL OR lease_until <= ?) ORDER BY id LIMIT 1",
    kind, MAX_ATTEMPTS, now,
  ).toArray()[0];
  if (!row) return null;
  // Guarded update: only the worker that still sees it free wins.
  sql.exec("UPDATE inbox SET state = 'claimed', claimed_by = ?, lease_until = ?, attempts = attempts + 1 WHERE id = ? AND (lease_until IS NULL OR lease_until <= ?)", worker, now + leaseMs, row.id, now);
  const mine = sql.exec("SELECT attempts FROM inbox WHERE id = ? AND claimed_by = ? AND lease_until = ?", row.id, worker, now + leaseMs).toArray()[0];
  if (!mine) return null;
  return { id: Number(row.id), kind: String(row.kind), key: String(row.key), payload: String(row.payload), attempts: Number(mine.attempts) };
}

/** Finish a row. Only the worker holding the claim can. */
export function complete(sql: InboxSql, id: number, worker: string, now = Date.now()): boolean {
  const own = sql.exec("SELECT 1 AS x FROM inbox WHERE id = ? AND state = 'claimed' AND claimed_by = ?", id, worker).toArray().length;
  if (!own) return false;
  sql.exec("UPDATE inbox SET state = 'done', lease_until = NULL, done_at = ? WHERE id = ?", now, id);
  return true;
}

/** Give a row back after a clean failure. It waits before the next try; the last failure gives up. True when it gave up. */
export function release(sql: InboxSql, row: InboxRow, worker: string, now = Date.now()): boolean {
  const gaveUp = row.attempts >= MAX_ATTEMPTS;
  sql.exec("UPDATE inbox SET state = ?, lease_until = ?, claimed_by = NULL WHERE id = ? AND state = 'claimed' AND claimed_by = ?",
    gaveUp ? "failed" : "pending", gaveUp ? null : now + RETRY_MS * 2 ** (row.attempts - 1), row.id, worker);
  return gaveUp;
}

/** Rows whose last worker crashed on the last try: nobody will claim them again, so give up on them out loud. */
export function abandoned(sql: InboxSql, kind: InboxKind, now = Date.now()): InboxRow[] {
  const rows = sql.exec("SELECT id, kind, key, payload, attempts FROM inbox WHERE kind = ? AND state = 'claimed' AND attempts >= ? AND lease_until <= ?", kind, MAX_ATTEMPTS, now).toArray();
  for (const r of rows) sql.exec("UPDATE inbox SET state = 'failed', lease_until = NULL, claimed_by = NULL WHERE id = ?", r.id);
  return rows.map((r) => ({ id: Number(r.id), kind: String(r.kind), key: String(r.key), payload: String(r.payload), attempts: Number(r.attempts) }));
}

/** Rows still to do (pending, or claimed): the alarm uses it to know whether to come back. */
export function openCount(sql: InboxSql, kind: InboxKind, now = Date.now()): { open: number; nextAt: number | null } {
  const rows = sql.exec("SELECT state, lease_until FROM inbox WHERE kind = ? AND state IN ('pending','claimed')", kind).toArray();
  let nextAt: number | null = null;
  for (const r of rows) {
    const at = Math.max(Number(r.lease_until ?? 0), now);
    if (nextAt === null || at < nextAt) nextAt = at;
  }
  return { open: rows.length, nextAt };
}

export function prune(sql: InboxSql, now = Date.now()): void {
  sql.exec("DELETE FROM inbox WHERE state = 'done' AND done_at < ?", now - KEEP_DONE_MS);
}

/** Claim and run rows of one kind until none is due. A throw puts the row back to wait; a crash leaves it to the lease. `gaveUp` hears about each row that ran out of tries. */
export async function drain(sql: InboxSql, kind: InboxKind, worker: string, run: (row: InboxRow) => Promise<void>, now = () => Date.now(), gaveUp: (row: InboxRow, why: string) => Promise<void> = async () => {}): Promise<number> {
  let done = 0;
  for (const row of abandoned(sql, kind, now())) await gaveUp(row, "the worker stopped every time");
  for (let i = 0; i < 50; i++) {
    const row = claim(sql, kind, worker, now());
    if (!row) break;
    try { await run(row); complete(sql, row.id, worker, now()); done++; }
    catch (err) {
      const why = String(err).slice(0, 200);
      console.error(JSON.stringify({ msg: "inbox run failed", kind, key: row.key, attempt: row.attempts, error: why }));
      if (release(sql, row, worker, now())) await gaveUp(row, why);
    }
  }
  return done;
}
