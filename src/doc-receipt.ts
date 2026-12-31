// A change to a kept page keeps a receipt and a way back (runway 194, part 2).
// The rules of scripts/doc-edit.mjs, carried over for a place with no files: the text before and the SHA-256 before and after are kept,
// and the old text goes back only while the page still matches the "after" fingerprint. The script itself is not touched.
// No network, no model. The caller passes the clock, the SQL and the read and write of the page.
// "Could not read", "not on record" and "nothing found" are three answers here and stay three.

export const MAX_BEFORE_BYTES = 100 * 1024;
export const KEEP_MS = 30 * 86_400_000;
export const LIST_MAX = 10;

export interface DocSql { exec(q: string, ...b: unknown[]): { toArray(): Record<string, unknown>[]; rowsWritten?: number } }
export interface Change {
  page: string;
  /** The Space a private page belongs to. Null = the team's own page. */
  spaceId: string | null;
  private: boolean;
  by: string;
  approvedBy: string;
  /** null = the page did not exist before: there is nothing to put back. */
  before: string | null;
  after: string;
}
export type Recorded = { ok: true; id: number } | { ok: false; reason: string };

const enc = new TextEncoder();
const bytes = (s: string): number => enc.encode(s).length;
const kb = (n: number): string => `${Math.ceil(n / 1024)} KB`;
const plain = (s: string): string => String(s).replace(/[\r\n\t`]+/g, " ").replace(/@/g, "@​").slice(0, 160);
const fine = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function ensureDocReceipts(sql: DocSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS doc_receipts (id INTEGER PRIMARY KEY AUTOINCREMENT, page TEXT NOT NULL, space_id TEXT, private INTEGER NOT NULL DEFAULT 0, by_who TEXT NOT NULL, approved_by TEXT NOT NULL, at INTEGER NOT NULL, before_sha TEXT, after_sha TEXT NOT NULL, before_text TEXT, undone_by INTEGER, undo_of INTEGER)");
}

/** Says before the change whether a way back can be kept. A page with no text before has nothing to keep. */
export function canKeep(before: string | null): { ok: true } | { ok: false; reason: string } {
  if (before === null) return { ok: true };
  const n = bytes(before);
  return n > MAX_BEFORE_BYTES ? { ok: false, reason: `The page is ${kb(n)}; a way back is kept only up to ${kb(MAX_BEFORE_BYTES)}. Nothing was changed.` } : { ok: true };
}

/** Writes the receipt. Call it BEFORE the page changes and make no change when it says no. */
export async function recordChange(sql: DocSql, c: Change, now: number): Promise<Recorded> {
  try {
    if (!fine(now)) return { ok: false, reason: "No clock to date the receipt. Nothing was changed." };
    if (typeof c.page !== "string" || !c.page.trim() || typeof c.after !== "string") return { ok: false, reason: "The receipt needs a page and its new text. Nothing was changed." };
    const kept = canKeep(c.before);
    if (!kept.ok) return kept;
    const beforeSha = c.before === null ? null : await sha256(c.before), afterSha = await sha256(c.after);
    sql.exec("DELETE FROM doc_receipts WHERE at <= ?", now - KEEP_MS);
    const r = sql.exec("INSERT INTO doc_receipts (page, space_id, private, by_who, approved_by, at, before_sha, after_sha, before_text) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id", c.page, c.spaceId, c.private ? 1 : 0, c.by.trim() || "not on record", c.approvedBy.trim() || "not on record", now, beforeSha, afterSha, c.before).toArray();
    const id = Number(r[0]?.id);
    return Number.isInteger(id) && id > 0 ? { ok: true, id } : { ok: false, reason: "The receipt could not be kept. Nothing was changed." };
  } catch {
    return { ok: false, reason: "The receipt could not be kept. Nothing was changed." };
  }
}
/** The change did not happen after all: its receipt goes too. Never throws. */
export function dropReceipt(sql: DocSql, id: number): void {
  try { sql.exec("DELETE FROM doc_receipts WHERE id = ? AND undone_by IS NULL", id); } catch { /* the page's own answer matters more */ }
}

interface Row { id: number; page: string; spaceId: string | null; private: boolean; by: string; approvedBy: string; at: number; beforeSha: string | null; afterSha: string; before: string | null; undoneBy: number | null; undoOf: number | null }
const rowOf = (r: Record<string, unknown>): Row => ({ id: Number(r.id), page: String(r.page), spaceId: r.space_id == null ? null : String(r.space_id), private: Number(r.private) === 1, by: String(r.by_who), approvedBy: String(r.approved_by), at: Number(r.at), beforeSha: r.before_sha == null ? null : String(r.before_sha), afterSha: String(r.after_sha), before: r.before_text == null ? null : String(r.before_text), undoneBy: r.undone_by == null ? null : Number(r.undone_by), undoOf: r.undo_of == null ? null : Number(r.undo_of) });
/** A private page's receipt is told only in its own Space; anywhere else it does not exist. */
const visible = (r: Row, spaceId: string): boolean => !r.private || (!!spaceId && r.spaceId === spaceId);
const fresh = (r: Row, now: number): boolean => now - r.at < KEEP_MS; // exactly 30 days old is gone

const when = (at: number, now: number): string => { const m = Math.round((now - at) / 60_000); return !Number.isFinite(m) || m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

/** The last ten, newest first. */
export function listReceipts(sql: DocSql, spaceId: string, now: number): string {
  const FAIL = "Could not read the receipts. That is not the same as none on record.";
  if (!fine(now)) return FAIL;
  let rows: Row[];
  try { rows = sql.exec("SELECT * FROM doc_receipts ORDER BY id DESC LIMIT 200").toArray().map(rowOf); } catch { return FAIL; }
  const mine = rows.filter((r) => fresh(r, now) && visible(r, spaceId)).slice(0, LIST_MAX);
  if (!mine.length) return "No receipts on record (they are kept 30 days).";
  return ["Last changes to pages, newest first:", ...mine.map((r) => `#${r.id} · \`${plain(r.page)}\` · ${when(r.at, now)} · asked by ${plain(r.by)} · approved by ${plain(r.approvedBy)} · ${r.undoOf ? `undo of #${r.undoOf}` : r.before === null ? "new page, nothing to put back" : r.undoneBy ? `undone by #${r.undoneBy}` : `undo with \`undo ${r.id}\``}`)].join("\n");
}

export interface UndoCtx {
  who: string;
  /** Only a person can undo. */
  person: boolean;
  spaceId: string;
  now: number;
  /** The page's text now. null = nothing found there. Throws = could not read. */
  read(page: string): Promise<string | null>;
  /** Puts the text on the page. Throws when it did not. */
  write(page: string, text: string): Promise<void>;
}

/** Puts the old text back, only while the page still matches the "after" fingerprint. Every refusal changes nothing. */
export async function undo(sql: DocSql, id: number | null, x: UndoCtx): Promise<string> {
  if (!x.person) return "Only a person can undo a change.";
  if (id === null || !Number.isInteger(id) || id < 1) return "Say which one: `undo <number>`. `receipts` lists them.";
  if (!fine(x.now)) return "Could not read the clock. Nothing was changed.";
  let row: Row | undefined;
  try { const r = sql.exec("SELECT * FROM doc_receipts WHERE id = ?", id).toArray()[0]; row = r ? rowOf(r) : undefined; } catch { return "Could not read the receipts. Nothing was changed."; }
  if (!row || !fresh(row, x.now) || !visible(row, x.spaceId)) return `Receipt #${id} is not on record (they are kept 30 days). Nothing was changed.`;
  if (row.undoneBy !== null) return `Receipt #${id} was already undone${row.undoneBy > 0 ? ` (by #${row.undoneBy})` : " or is being undone now"}. Nothing was changed.`;
  if (row.before === null || row.beforeSha === null) return `Receipt #${id} made a new page, so there is no old text to put back. Nothing was changed.`;
  let now: string | null;
  try { now = await x.read(row.page); } catch { return `Could not read \`${plain(row.page)}\`. Nothing was changed.`; }
  if (now === null) return `Nothing found at \`${plain(row.page)}\`. Nothing was changed.`;
  if ((await sha256(now)) !== row.afterSha) return `\`${plain(row.page)}\` was changed again after receipt #${id}. Undo would wipe that, so nothing was changed.`;
  const kept = canKeep(now);
  if (!kept.ok) return kept.reason;
  // Two undos at once: one claims it, the other is told plainly.
  let claimed = false;
  try { claimed = (sql.exec("UPDATE doc_receipts SET undone_by = -1 WHERE id = ? AND undone_by IS NULL", id).rowsWritten ?? 0) === 1; } catch { return "Could not read the receipts. Nothing was changed."; }
  if (!claimed) return `Receipt #${id} was already undone or is being undone now. Nothing was changed.`;
  const release = (): void => { try { sql.exec("UPDATE doc_receipts SET undone_by = NULL WHERE id = ?", id); } catch { /* it stays marked: refused, never doubled */ } };
  const mine = await recordChange(sql, { page: row.page, spaceId: row.spaceId, private: row.private, by: x.who, approvedBy: x.who, before: now, after: row.before }, x.now);
  if (!mine.ok) { release(); return mine.reason; }
  try { sql.exec("UPDATE doc_receipts SET undo_of = ? WHERE id = ?", id, mine.id); } catch { /* the list still shows the page and the time */ }
  try { await x.write(row.page, row.before); } catch {
    release(); dropReceipt(sql, mine.id);
    return `Could not confirm \`${plain(row.page)}\` was put back. It may or may not have changed; look at it. Receipt #${id} is not marked undone.`;
  }
  try { sql.exec("UPDATE doc_receipts SET undone_by = ? WHERE id = ?", mine.id, id); } catch { /* the page matches the old text now, so a second undo is refused by the fingerprint */ }
  return `Put \`${plain(row.page)}\` back as it was before receipt #${id}. The undo is receipt #${mine.id}.`;
}

/** `@agent receipts` / `undo <n>`. Only a message that is just the command. */
export function receiptsCommand(body: string, selfName = ""): { op: "list" } | { op: "undo"; id: number | null } | null {
  let t = body.replace(/^\s*\[@[^\]]+\]\(#member:[^)]+\)[ \t]*/, "");
  if (selfName && t.toLowerCase().startsWith(("@" + selfName).toLowerCase())) t = t.slice(selfName.length + 1);
  t = t.replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]$/, "");
  if (/^receipts$/i.test(t)) return { op: "list" };
  if (/^undo$/i.test(t)) return { op: "undo", id: null };
  const m = /^undo #?(\d{1,9})$/i.exec(t);
  return m ? { op: "undo", id: Number(m[1]) } : null;
}
