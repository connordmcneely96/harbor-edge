// A clean copy of a GitHub event Harbor failed on, so the fault can be repeated at a desk (runway 164, part 2).
// Pure code: no network, no model, no clock (the caller passes the time). Imports nothing, so scripts/replay-event.mjs uses the same cleaner.
// Events that worked are never kept. Keeping a copy never throws: a failure here must not touch the real work.

export const MAX_COPIES = 20;
export const MAX_AGE_MS = 7 * 86_400_000;
export const MAX_BYTES = 100_000;
const REMOVED = "[removed]";
const MAX_DEPTH = 60;

const SENSITIVE_KEY = /(?:^|[_-])(api[_-]?key|access[_-]?key|private[_-]?key|secret|token|signature|sig|x-hub-signature(?:-256)?|password|passwd|authorization|auth|cookie|set-cookie|email|e-mail)(?:$|[_-])/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const VALUE_SECRET_RES = [
  /bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/gi,
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk|xai|rbk|crsr|xox[abeprs]|glpat|whsec)[_-][A-Za-z0-9_-]{8,}/gi,
  /AIza[A-Za-z0-9_-]{20,}/g,
  /(?:AKIA|ASIA)[A-Z0-9]{12,}/g,
  /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]+)?/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];

const isSensitive = (k: string): boolean => SENSITIVE_KEY.test(k.replace(/([a-z0-9])([A-Z])/g, "$1_$2")); // accessToken reads as access_Token

function scrubString(value: string): { value: string; removed: number } {
  let out = value, removed = 0;
  for (const re of VALUE_SECRET_RES) { re.lastIndex = 0; out = out.replace(re, () => { removed++; return REMOVED; }); }
  EMAIL_RE.lastIndex = 0;
  out = out.replace(EMAIL_RE, () => { removed++; return REMOVED; });
  return { value: out, removed };
}

/** Takes keys, tokens, signatures, email addresses and cookies out of an event, at any depth. Says how many. Does not change the input. */
export function scrub(event: unknown): { event: unknown; removed: number } {
  let removed = 0;
  const seen = new WeakSet<object>();
  const walk = (val: unknown, keyName: string, depth: number): unknown => {
    if (keyName && isSensitive(keyName)) { removed++; return REMOVED; }
    if (typeof val === "string") { const r = scrubString(val); removed += r.removed; return r.value; }
    if (val === null || typeof val !== "object") return val;
    if (depth > MAX_DEPTH) { removed++; return "[too deep]"; } // deeper than any real event: dropped, never passed through uncleaned
    if (seen.has(val)) return "[circular]";
    seen.add(val);
    if (Array.isArray(val)) return val.map((item) => walk(item, "", depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (isSensitive(k)) { removed++; out[k] = REMOVED; } else out[k] = walk(v, k, depth + 1);
    }
    return out;
  };
  return { event: walk(event, "", 0), removed };
}

const label = (v: unknown): string => {
  if (typeof v !== "string") return "not on record";
  const s = v.replace(/[^\w .:-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return s || "not on record";
};
/** What went wrong, cleaned of keys and addresses, on one line. */
export function cleanFault(e: unknown): string {
  let raw: string;
  try { raw = typeof e === "string" ? e : e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e ?? ""); } catch { raw = ""; }
  const s = scrubString(raw).value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  return s || "not on record";
}
/** A private repo, or one that can't be told: the body is never kept. */
const isPrivateRepo = (payload: unknown): boolean => (payload as { repository?: { private?: unknown } } | null)?.repository?.private !== false;
const fnv = (s: string, seed: number): string => { let h = seed >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, "0"); };
const bytes = (s: string): number => new TextEncoder().encode(s).length;

export interface EventSql { exec(q: string, ...b: unknown[]): { toArray(): Record<string, unknown>[] } }
export function ensureEventCopies(sql: EventSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS event_copies (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, fault TEXT NOT NULL, size INTEGER NOT NULL, body TEXT, note TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0, count INTEGER NOT NULL DEFAULT 1, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL)");
}

export type KeepResult = "kept" | "counted" | "not kept";
/**
 * Keep a cleaned copy of an event that failed. Same kind, fault and body is one copy with a count.
 * Never throws. Cleaning that fails, or a time that is not known, keeps nothing.
 */
export function keepEvent(sql: EventSql, input: { kind: unknown; payload: unknown; fault: unknown; now: number }): KeepResult {
  try {
    const { payload, now } = input;
    if (!Number.isFinite(now)) return "not kept";
    const kind = label(input.kind), fault = cleanFault(input.fault);
    const raw = JSON.stringify(payload);
    if (typeof raw !== "string") return "not kept";
    const size = bytes(raw);
    let body: string | null = null, note = "", removed = 0, fingerprint = `size:${size}`;
    if (isPrivateRepo(payload)) note = "private repo: body not kept";
    else if (size > MAX_BYTES) note = `too big to keep (${size} bytes)`;
    else {
      const r = scrub(payload);
      body = JSON.stringify(r.event);
      if (typeof body !== "string") return "not kept";
      removed = r.removed; fingerprint = body;
    }
    const key = `${fnv(kind + "\n" + fault + "\n" + fingerprint, 2166136261)}${fnv(fingerprint + "\n" + fault + "\n" + kind, 40503)}`;
    ensureEventCopies(sql);
    sql.exec("DELETE FROM event_copies WHERE last_at < ?", now - MAX_AGE_MS);
    const hit = sql.exec("UPDATE event_copies SET count = count + 1, last_at = ? WHERE key = ? RETURNING id", now, key).toArray();
    if (hit.length) return "counted";
    sql.exec("INSERT INTO event_copies (key, kind, fault, size, body, note, removed, count, first_at, last_at) VALUES (?,?,?,?,?,?,?,1,?,?)", key, kind, fault, size, body, note, removed, now, now);
    sql.exec("DELETE FROM event_copies WHERE id NOT IN (SELECT id FROM event_copies ORDER BY last_at DESC, id DESC LIMIT ?)", MAX_COPIES);
    return "kept";
  } catch { return "not kept"; }
}

/** How many copies are kept. `null` = could not read, which is not 0. */
export function countCopies(sql: EventSql, now: number): number | null {
  try { ensureEventCopies(sql); const n = Number(sql.exec("SELECT COUNT(*) AS n FROM event_copies WHERE last_at >= ?", now - MAX_AGE_MS).toArray()[0]?.n); return Number.isFinite(n) ? n : null; } catch { return null; }
}
const ago = (at: number, now: number): string => { const m = Math.round((now - at) / 60_000); return !Number.isFinite(m) || m < 0 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

/** The list for a person on MERGE_MEMBERS, in a private thread. "Could not read", "nothing kept" stay two answers. */
export function listCopies(sql: EventSql, now: number): string {
  let rows: Record<string, unknown>[];
  try { ensureEventCopies(sql); rows = sql.exec("SELECT id, kind, fault, size, note, count, last_at FROM event_copies WHERE last_at >= ? ORDER BY last_at DESC, id DESC LIMIT ?", now - MAX_AGE_MS, MAX_COPIES).toArray(); }
  catch { return "Could not read the failed events. That is not the same as none."; }
  if (!rows.length) return "No failed events are kept.";
  return ["Failed events (say `failed event <id>` to get one):", ...rows.map((r) => `#${Number(r.id)} · ${String(r.kind)} · ${Number(r.size)} bytes · ${ago(Number(r.last_at), now)}${Number(r.count) > 1 ? ` · ×${Number(r.count)}` : ""} · ${String(r.fault)}${r.note ? ` · ${String(r.note)}` : ""}`)].join("\n");
}
/** One copy with its body, for a person on MERGE_MEMBERS. Not on record, and could not read, are different answers. */
export function fetchCopy(sql: EventSql, id: number, now: number): string {
  let r: Record<string, unknown> | undefined;
  try { ensureEventCopies(sql); r = sql.exec("SELECT * FROM event_copies WHERE id = ? AND last_at >= ?", id, now - MAX_AGE_MS).toArray()[0]; }
  catch { return "Could not read the failed events. That is not the same as none."; }
  if (!r) return `#${id} is not on record.`;
  const head = `#${id} · ${String(r.kind)} · ${Number(r.size)} bytes · ${Number(r.count)} time${Number(r.count) === 1 ? "" : "s"} · ${String(r.fault)}`;
  return r.body ? `${head}\nKeys, tokens, signatures, emails and cookies removed (${Number(r.removed)}).\n\`\`\`json\n${String(r.body).replace(/```/g, "'''")}\n\`\`\`` : `${head}\n${String(r.note)}; no body.`;
}
/** In a team thread: only the count, and where to ask. */
export function countSay(sql: EventSql, now: number): string {
  const n = countCopies(sql, now);
  return n === null ? "Could not read the failed events. That is not the same as none." : `${n === 0 ? "No" : n} failed event${n === 1 ? " is" : "s are"} kept. To see them, ask in a private thread: \`@LLD Agent failed events\`.`;
}
