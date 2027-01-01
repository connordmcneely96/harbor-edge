/**
 * The effect outbox (runway 39 / 633I, with 92 and 101): one record for every write Harbor makes on GitHub.
 *
 * An effect that must happen once (filing a build issue) has a name. It goes planned → submitted → confirmed, refused or
 * unknown. "Unknown" means the answer was lost: Harbor asks GitHub whether it happened before it ever sends it again, and if
 * it can't ask, it waits. Every other write is logged with its outcome. No text, title or key is stored, only what was
 * written where, when, and for whom.
 */

export interface OutboxSql { exec(q: string, ...a: unknown[]): { toArray(): Record<string, unknown>[] } }
export type EffectState = "submitted" | "confirmed" | "refused" | "unknown";
export interface Effect { key: string; kind: string; target: string; who?: string }
export const KEEP_MS = 90 * 86_400_000;
/** GitHub's lists can lag a minute behind, so "not there" is only believed after this long. */
export const SETTLE_MS = 3 * 60_000;
export const TRIES_MAX = 5;

export function ensureOutbox(sql: OutboxSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS effects (key TEXT PRIMARY KEY, kind TEXT, target TEXT, who TEXT, state TEXT, ref TEXT, tries INTEGER DEFAULT 0, at INTEGER, told INTEGER DEFAULT 0)");
  sql.exec("CREATE INDEX IF NOT EXISTS effects_at ON effects(at)");
}
/** GitHub said no (it did not happen), or the answer was lost (it may have). Harbor's own errors read "GitHub POST /x → 422 …". */
export function outcomeOf(err: unknown): "refused" | "unknown" {
  const code = Number(/ → (\d{3})\b/.exec(String(err))?.[1]);
  return code >= 400 && code < 500 && code !== 408 ? "refused" : "unknown";
}
/**
 * GitHub said the key may not do this (403), and it is not a limit that passes by itself. On a pull request that nearly always
 * means the key can read pull requests but not write on them, so a label, a comment or a note sent back never arrives.
 */
export const keyRefused = (err: unknown): boolean => / → 403\b/.test(String(err)) && !/rate limit|abuse|secondary/i.test(String(err));
export const KEY_FIX = "On GitHub: Settings, Developer settings, Fine-grained tokens, open Harbor's token, set Pull requests to Read and write, then Update. No deploy is needed.";
export class EffectUnknown extends Error { readonly key: string; constructor(message: string, key = "") { super(message); this.key = key; } }
/** A confirmed act this old is over: the same words again are a new wish, not a second tap. */
export const SAME_ACT_MS = 10 * 60_000;
/**
 * The key for an act a person may want again later ("please fix the conflicts", twice in a week; a file switched on, off and on).
 * While the last one is open, or was confirmed less than `sameFor` ago, it is that one. After that it gets the next number.
 */
export function actKey(sql: OutboxSql, base: string, sameFor = SAME_ACT_MS, now = Date.now()): string {
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : `${base}~${n}`;
    const r = sql.exec("SELECT state, at FROM effects WHERE key = ?", key).toArray()[0];
    if (!r || String(r.state) !== "confirmed" || now - Number(r.at) < sameFor) return key;
  }
}
/** What the person reads the first time Harbor can't look, and after that. */
export const LOOK_FIRST = "GitHub did not answer; I will look before I try again.";
export const LOOK_AGAIN = "Harbor is still waiting for GitHub. Nothing is sent until it can look.";
/** True the first time it is asked for this effect since the last try, false after: "told once". */
export function tellOnce(sql: OutboxSql, key: string): boolean {
  const r = sql.exec("SELECT told FROM effects WHERE key = ?", key).toArray()[0];
  if (!r || Number(r.told)) return false;
  sql.exec("UPDATE effects SET told = 1 WHERE key = ?", key);
  return true;
}
/** Same act, same key: a stable hash of any text, so odd characters and length never reach a key or a mark. */
export function hashText(s: string): string {
  let a = 5381, b = 52711;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = ((a * 33) ^ c) >>> 0; b = ((b * 31) + c + (b >>> 13)) >>> 0; }
  return a.toString(36) + b.toString(36) + s.length.toString(36);
}
/** The hidden mark a comment carries so it can be found again. */
export const markOf = (key: string): string => `<!-- harbor-once:${hashText(key)} -->`;
/** A comment is Harbor's own only when Harbor's account wrote it: a stranger can copy the mark, and it doesn't count. */
export function findOwnMarked<T extends { body?: string | null; user?: { login?: string | null } | null }>(list: T[], mark: string, me: string): T | null {
  const who = me.trim().toLowerCase();
  if (!who) throw new Error("Harbor's own account name could not be read");
  return list.find((c) => String(c.user?.login ?? "").toLowerCase() === who && (c.body ?? "").includes(mark)) ?? null;
}

/**
 * Do something once. `send` does it; `find` asks whether it is already there and answers null when it isn't, or throws when it
 * can't tell. Returns what `send` or `find` gave. Throws EffectUnknown while nobody knows, so the caller tries again later.
 */
export async function once<T>(sql: OutboxSql, e: Effect, send: () => Promise<T>, find: () => Promise<T | null>, refOf: (t: T) => string, now: () => number = Date.now): Promise<{ value: T; repeated: boolean }> {
  const row = sql.exec("SELECT state, tries, at, ref FROM effects WHERE key = ?", e.key).toArray()[0];
  const set = (state: EffectState, ref = "") => sql.exec("UPDATE effects SET state = ?, ref = CASE WHEN ? = '' THEN ref ELSE ? END WHERE key = ?", state, ref, ref, e.key);
  if (row && row.state !== "refused") {
    let there: T | null;
    try { there = await find(); } catch (err) { throw new EffectUnknown(`${e.kind} on ${e.target}: can't tell yet whether it was done, so it is not sent again (${String(err).slice(0, 80)})`, e.key); }
    if (there) { set("confirmed", refOf(there)); return { value: there, repeated: true }; }
    if (row.state === "confirmed") throw new EffectUnknown(`${e.kind} on ${e.target}: it was made${row.ref ? ` (${row.ref})` : ""} but GitHub doesn't list it, so it is not made again`);
    if (now() - Number(row.at) < SETTLE_MS) throw new EffectUnknown(`${e.kind} on ${e.target}: the last try has no answer yet; Harbor looks again in a few minutes`, e.key);
    if (Number(row.tries) >= TRIES_MAX) throw new EffectUnknown(`${e.kind} on ${e.target}: tried ${row.tries} times without an answer. A person needs to look`, e.key);
  }
  // Written before it is sent: if Harbor stops here, the next run asks first.
  sql.exec("INSERT INTO effects (key, kind, target, who, state, ref, tries, at) VALUES (?, ?, ?, ?, 'submitted', '', 1, ?) ON CONFLICT(key) DO UPDATE SET state = 'submitted', tries = tries + 1, at = excluded.at, told = 0", e.key, e.kind, e.target, (e.who ?? "").slice(0, 60), now());
  try {
    const value = await send();
    set("confirmed", refOf(value));
    return { value, repeated: false };
  } catch (err) {
    if (outcomeOf(err) === "refused") { set("refused"); throw err; }
    const there = await find().catch(() => null); // often it did happen and only the answer was lost
    if (there) { set("confirmed", refOf(there)); return { value: there, repeated: true }; }
    set("unknown");
    throw new EffectUnknown(`${e.kind} on ${e.target}: GitHub's answer was lost; Harbor asks before it tries again`, e.key);
  }
}

/** "/repos/o/r/issues/12/comments" → "o/r issues/comments": what kind of thing, never which words. */
export function writeKind(method: string, path: string): { kind: string; target: string } {
  const m = /^\/repos\/([^/]+\/[^/]+)\/([^?]*)/.exec(path), rest = m?.[2] ?? path.split("?")[0]!.slice(1);
  const num = /(?:issues|pulls|runs)\/(\d+)/.exec(rest)?.[1];
  const kind = rest.startsWith("contents/") ? "file" : rest.replace(/\/\d+/g, "").slice(0, 40);
  return { kind: `${method} ${kind}`, target: `${m?.[1] ?? "github"}${num ? `#${num}` : ""}` };
}
/** One plain write, after the fact. It never blocks the work it describes. */
export function logWrite(sql: OutboxSql, method: string, path: string, state: EffectState, now = Date.now()): void {
  try {
    const { kind, target } = writeKind(method, path);
    sql.exec("INSERT INTO effects (key, kind, target, who, state, ref, tries, at) VALUES (?, ?, ?, '', ?, '', 1, ?)", `w:${now}:${Math.random().toString(36).slice(2, 10)}`, kind, target, state, now);
    if (Math.random() < 0.02) sql.exec("DELETE FROM effects WHERE at < ?", now - KEEP_MS);
  } catch { /* the log is not the work */ }
}
/** Named effects nobody has settled, old enough to matter and not yet told. */
export function unsettled(sql: OutboxSql, now = Date.now()): { key: string; kind: string; target: string; at: number; told: boolean }[] {
  return sql.exec("SELECT key, kind, target, at, told FROM effects WHERE state IN ('submitted','unknown') AND key NOT LIKE 'w:%' AND at < ? ORDER BY at", now - SETTLE_MS).toArray().map((r) => ({ key: String(r.key), kind: String(r.kind), target: String(r.target), at: Number(r.at), told: !!Number(r.told) }));
}
/** The line in `status`: writes in the last day, and anything nobody can vouch for. */
export function outboxLine(sql: OutboxSql, now = Date.now()): string {
  const n = (q: string, ...a: unknown[]) => Number(sql.exec(q, ...a).toArray()[0]?.n ?? 0), day = now - 86_400_000;
  const all = n("SELECT COUNT(*) AS n FROM effects WHERE at > ?", day), no = n("SELECT COUNT(*) AS n FROM effects WHERE at > ? AND state = 'refused'", day), lost = n("SELECT COUNT(*) AS n FROM effects WHERE at > ? AND state = 'unknown'", day);
  return `Writes to GitHub: ${all} in a day, ${no} refused, ${lost} with no answer.${no ? ` Refused: ${sql.exec("SELECT kind, target, COUNT(*) AS n FROM effects WHERE at > ? AND state = 'refused' GROUP BY kind, target ORDER BY n DESC, target LIMIT 3", day).toArray().map((r) => `${r.kind} on ${r.target}${Number(r.n) > 1 ? ` (${r.n} times)` : ""}`).join(", ")}.` : ""}${unsettled(sql, now).length ? ` ⚠ Not settled: ${unsettled(sql, now).slice(0, 3).map((u) => `${u.kind} on ${u.target}`).join(", ")}.` : ""}`;
}
