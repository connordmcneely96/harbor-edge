// Check back later (runway 105, #287): a dated follow-up in the same thread.
//
// "@LLD Agent check back <when>: <note>" stores one follow-up for that thread. At its time, one message goes back into
// the same thread: the note, who asked, and when. It is marked before it is posted, so a restart never posts it twice.
// Times are Central (America/Chicago), 08:00 when no time is given. Nothing is guessed: an unknown <when> is answered
// with the forms it knows. Names and links in a note are broken so the message mentions and wakes nobody.
// Pure rules plus SQL on the Durable Object's SQLite, so tests run it on node:sqlite. No model.

import type { AttemptSql } from "./attempts";

export const TZ = "America/Chicago";
export const DEFAULT_HOUR = 8;
export const OPEN_MAX = 20;
export const AHEAD_MAX_MS = 90 * 86_400_000;
export const TRIES_MAX = 5;
export const NOTE_MAX = 500;
const MIN = 60_000, DAY = 86_400_000;

export const FORMS = 'I know: "in 3 hours", "in 2 days", "tomorrow", a weekday name, or "2027-01-08", each with an optional "at 9:30" (Central time, 08:00 when no time is given).';

export function ensureFollowups(sql: AttemptSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS followups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    is_agent INTEGER NOT NULL DEFAULT 0,
    private INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open',
    tries INTEGER NOT NULL DEFAULT 0,
    alerted INTEGER NOT NULL DEFAULT 0,
    late INTEGER NOT NULL DEFAULT 0
  )`);
}

// ── Central time ────────────────────────────────────────────────────────────

interface Local { y: number; m: number; d: number; hh: number; mm: number; wd: number }
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function central(ms: number): Local {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: Number(p.hour) % 24, mm: Number(p.minute), wd: WD.indexOf(String(p.weekday)) };
}

/** The instant of a Central wall-clock time. A time the spring change skips moves forward by the gap; a repeated fall time takes the first. */
export function fromCentral(y: number, m: number, d: number, hh: number, mm: number): number {
  const want = Date.UTC(y, m - 1, d, hh, mm);
  let t = want + 6 * 3_600_000;
  for (let i = 0; i < 3; i++) {
    const c = central(t);
    const got = Date.UTC(c.y, c.m - 1, c.d, c.hh, c.mm);
    if (got === want) break;
    t += want - got;
  }
  const c = central(t);
  if (Date.UTC(c.y, c.m - 1, c.d, c.hh, c.mm) !== want) {
    // Skipped hour: step forward to the first real minute at or after it.
    for (let k = 1; k <= 120; k++) { const u = t + k * MIN; const q = central(u); if (Date.UTC(q.y, q.m - 1, q.d, q.hh, q.mm) >= want) return u; }
  }
  // Fall back: the same wall time an hour earlier is the first occurrence.
  const earlier = central(t - 3_600_000);
  if (Date.UTC(earlier.y, earlier.m - 1, earlier.d, earlier.hh, earlier.mm) === want) return t - 3_600_000;
  return t;
}

const addDays = (y: number, m: number, d: number, n: number) => { const t = new Date(Date.UTC(y, m - 1, d + n)); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };

export function centralText(ms: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms)) + " CT";
}

// ── <when> ──────────────────────────────────────────────────────────────────

const DAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

/** Parse <when>. Returns the due instant, or null when it is not one of the known forms. */
export function parseWhen(input: unknown, now: number): number | null {
  let s = String(input ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!s) return null;
  let hh = DEFAULT_HOUR, mm = 0, timed = false;
  const at = s.match(/ at (\d{1,2})(?::(\d{2}))? ?(am|pm)?$/);
  if (at) {
    hh = Number(at[1]); mm = Number(at[2] ?? 0);
    if (at[3]) { if (hh < 1 || hh > 12) return null; hh = (hh % 12) + (at[3] === "pm" ? 12 : 0); }
    if (at[2] === undefined && !at[3] && hh > 23) return null;
    if (hh > 23 || mm > 59) return null;
    timed = true;
    s = s.slice(0, at.index).trim();
  }
  const c = central(now);
  let rel = s.match(/^in (\d{1,4}) (minute|minutes|hour|hours|day|days)$/);
  if (rel) {
    if (timed) return null; // "in 3 hours at 9:30" is not a form
    const n = Number(rel[1]);
    if (n <= 0) return null;
    const unit = rel[2]!.startsWith("minute") ? MIN : rel[2]!.startsWith("hour") ? 3_600_000 : DAY;
    if (unit === DAY) { const t = addDays(c.y, c.m, c.d, n); return fromCentral(t.y, t.m, t.d, hh, mm); }
    return now + n * unit;
  }
  let day: { y: number; m: number; d: number } | null = null;
  if (s === "tomorrow") day = addDays(c.y, c.m, c.d, 1);
  else if (s in DAYS) {
    let ahead = (DAYS[s]! - c.wd + 7) % 7;
    if (ahead === 0) ahead = 7; // a weekday named today means next week
    day = addDays(c.y, c.m, c.d, ahead);
  } else {
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!iso) return null;
    const y = Number(iso[1]), m = Number(iso[2]), d = Number(iso[3]);
    const chk = new Date(Date.UTC(y, m - 1, d));
    if (chk.getUTCFullYear() !== y || chk.getUTCMonth() + 1 !== m || chk.getUTCDate() !== d) return null;
    day = { y, m, d };
  }
  return fromCentral(day.y, day.m, day.d, hh, mm);
}

// ── notes as plain words ────────────────────────────────────────────────────

/** Plain words: no mention reaches anyone, links stay readable but wake nobody, no markup or line breaks. */
export function plainNote(s: unknown): string {
  return String(s ?? "")
    .replace(/\[@([^\]]+)\]\(#member:[^)]+\)/g, "$1")
    .replace(/\[([^\]]*)\]\((https?:[^)]+)\)/g, "$1 $2")
    .replace(/@/g, "@​")
    .replace(/https?:\/\//gi, (x) => x.replace("://", ":​//"))
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NOTE_MAX);
}

const plainName = (s: unknown) => plainNote(s).slice(0, 60) || "someone";

// ── commands ────────────────────────────────────────────────────────────────

export interface Who { id: string; name: string; agent: boolean; admin: boolean }
export interface FollowHost {
  sql: AttemptSql;
  paused(): Promise<unknown>;
  /** Is this exact message in the thread already? Must throw when the thread can't be read: "can't look" is not "not there". */
  seen(spaceId: string, rootId: string, body: string): Promise<boolean>;
  /** Post into a thread. Must throw when the post fails. */
  post(spaceId: string, rootId: string, body: string): Promise<void>;
  alert(a: { level: "high"; title: string; body: string }): Promise<unknown>;
  isPrivate(spaceId: string): Promise<boolean>;
}

const rows = (sql: AttemptSql, q: string, ...b: unknown[]) => sql.exec(q, ...b).toArray();

export async function followupCommand(host: FollowHost, kind: "check" | "list" | "cancel", text: string, spaceId: string, rootId: string, who: Who, now = Date.now()): Promise<string> {
  const sql = host.sql;
  ensureFollowups(sql);
  if (!spaceId || !rootId) return "A follow-up belongs to a thread. Say it in the thread it is about.";
  if (kind === "list") {
    const list = rows(sql, "SELECT id, note, due_at, owner_name, is_agent, state, tries FROM followups WHERE space_id = ? AND root_id = ? AND state IN ('open','sending') ORDER BY due_at, id", spaceId, rootId);
    if (!list.length) return "No open follow-ups in this thread.";
    return ["Open follow-ups in this thread:", ...list.map((r, i) => `${i + 1}. ${centralText(Number(r.due_at))} · ${plainName(r.owner_name)}${Number(r.is_agent) ? " (agent)" : ""}: ${String(r.note)}${Number(r.tries) ? ` (tried ${Number(r.tries)} times)` : ""}`)].join("\n");
  }
  if (kind === "cancel") {
    const n = Number(String(text ?? "").trim());
    const list = rows(sql, "SELECT id, owner_id, note FROM followups WHERE space_id = ? AND root_id = ? AND state IN ('open','sending') ORDER BY due_at, id", spaceId, rootId);
    if (!Number.isInteger(n) || n < 1 || n > list.length) return `No follow-up ${plainNote(text)} in this thread. Say "follow-ups" to see the numbers.`;
    const r = list[n - 1]!;
    if (String(r.owner_id) !== who.id && !who.admin) return "Only the person or agent who set this follow-up, or an admin, can cancel it.";
    sql.exec("UPDATE followups SET state = 'cancelled' WHERE id = ? AND state IN ('open','sending')", r.id);
    return `Cancelled follow-up ${n}: ${String(r.note)}`;
  }
  // The colon inside "at 9:30" belongs to the time, so a time is taken whole before the note's own colon is looked for.
  const m = String(text ?? "").match(/^\s*(.+?(?:\s+at\s+\d{1,2}:\d{2}(?:\s*[ap]m)?)?)\s*:\s*([\s\S]+)$/i);
  if (!m) return `Say "check back <when>: <note>". ${FORMS}`;
  const due = parseWhen(m[1], now);
  if (due === null) return `I don't know the time "${plainNote(m[1]).slice(0, 60)}". ${FORMS}`;
  const note = plainNote(m[2]);
  if (!note) return `Say "check back <when>: <note>". ${FORMS}`;
  if (due <= now) return `That time has passed (${centralText(due)}). ${FORMS}`;
  if (due > now + AHEAD_MAX_MS) return `That is more than 90 days ahead (${centralText(due)}). Follow-ups go at most 90 days ahead.`;
  const open = Number(rows(sql, "SELECT COUNT(*) AS n FROM followups WHERE owner_id = ? AND state IN ('open','sending')", who.id)[0]?.n ?? 0);
  if (open >= OPEN_MAX) return `You already have ${OPEN_MAX} open follow-ups. Cancel one before adding another.`;
  const priv = await host.isPrivate(spaceId).catch(() => true);
  sql.exec("INSERT INTO followups (space_id, root_id, owner_id, owner_name, is_agent, private, note, due_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)", spaceId, rootId, who.id, plainName(who.name), who.agent ? 1 : 0, priv ? 1 : 0, note, due, now);
  return `⏰ I'll check back here ${centralText(due)}: ${note}`;
}

/** For `status`: how many wait and when the next one goes. A count only, so nothing from a private Space shows. */
export function followupLine(sql: AttemptSql): string {
  try {
    const r = rows(sql, "SELECT COUNT(*) AS n FROM followups WHERE state IN ('open','sending')")[0];
    return Number(r?.n) ? `Follow-ups waiting: ${Number(r!.n)}.` : "";
  } catch { return ""; }
}

export function followupMessage(r: Record<string, unknown>): string {
  const who = plainName(r.owner_name) + (Number(r.is_agent) ? " (agent)" : "");
  return [`⏰ Check back: ${String(r.note)}`, `Set by ${who} for ${centralText(Number(r.due_at))}.${Number(r.late) ? " Sent late." : ""}`].join("\n");
}

/**
 * Send every follow-up whose time has come. Marked 'sending' before the post. One still marked when this starts was cut off
 * by a restart, or its answer was lost: the thread is read before it goes again, so it is neither posted twice nor dropped.
 * While paused nothing is sent; afterwards it goes out marked late. Five failed tries, then one alert.
 */
export async function deliverFollowups(host: FollowHost, now = Date.now()): Promise<void> {
  if (busy.has(host.sql)) return; // one run at a time, or a post under way would look like one that was cut off
  busy.add(host.sql);
  try { await deliver(host, now); } finally { busy.delete(host.sql); }
}
const busy = new WeakSet<object>();

async function deliver(host: FollowHost, now: number): Promise<void> {
  const sql = host.sql;
  try { ensureFollowups(sql); } catch { return; }
  if (await host.paused()) {
    try { sql.exec("UPDATE followups SET late = 1 WHERE state = 'open' AND due_at <= ?", now); } catch { /* none */ }
    return;
  }
  try {
    for (const r of rows(sql, "SELECT * FROM followups WHERE state = 'sending' LIMIT 50")) {
      const there = await host.seen(String(r.space_id), String(r.root_id), followupMessage(r)).catch(() => null);
      if (there !== null) sql.exec("UPDATE followups SET state = ? WHERE id = ?", there ? "sent" : "open", Number(r.id));
    }
  } catch { return; }
  let due: Array<Record<string, unknown>> = [];
  try { due = rows(sql, "SELECT * FROM followups WHERE state = 'open' AND due_at <= ? ORDER BY due_at, id LIMIT 50", now); } catch { return; }
  for (const r of due) {
    const id = Number(r.id);
    sql.exec("UPDATE followups SET state = 'sending', tries = tries + 1 WHERE id = ? AND state = 'open'", id);
    const cur = rows(sql, "SELECT state, tries FROM followups WHERE id = ?", id)[0];
    if (!cur || cur.state !== "sending") continue;
    try {
      await host.post(String(r.space_id), String(r.root_id), followupMessage(r));
      sql.exec("UPDATE followups SET state = 'sent' WHERE id = ?", id);
    } catch {
      const tries = Number(cur.tries);
      if (tries >= TRIES_MAX) {
        sql.exec("UPDATE followups SET state = 'failed' WHERE id = ?", id);
        if (!Number(rows(sql, "SELECT alerted FROM followups WHERE id = ?", id)[0]?.alerted)) {
          sql.exec("UPDATE followups SET alerted = 1 WHERE id = ?", id);
          const body = Number(r.private) ? "A follow-up in a private Space could not be posted after 5 tries." : `Follow-up ${id} could not be posted after 5 tries.`;
          await host.alert({ level: "high", title: "A follow-up could not be posted", body }).catch(() => null);
        }
      } // else it stays 'sending': the next tick reads the thread first, because a lost answer can hide a post that worked
    }
  }
}
