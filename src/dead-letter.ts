// A failed send is tried again at sensible times, then kept aside with its reason (runway 192, part 1).
// Pure code: no network, no model, no clock and no dice. The caller passes the time and a random number from 0 up to 1.
// Outcome words are the outbox's own: "refused" did not happen, "unknown" may have happened. Nothing in Harbor calls this yet.
import { outcomeOf } from "./outbox";
import { scrub } from "./attempts";

export const FIRST_WAIT_MS = 30_000;
export const LONGEST_WAIT_MS = 6 * 3_600_000;
/** An answer may ask us to wait, but not for ever: longer than this and a person hears about it. */
export const LONGEST_ASKED_MS = 24 * 3_600_000;

export interface Failure { status?: number; retryAfterMs?: number; message?: string }
export interface Caps { maxTries: number; firstMs?: number; longestMs?: number }
export type Plan =
  | { do: "retry"; at: number; waitMs: number; why: string }
  | { do: "look first"; why: string }
  | { do: "park"; why: string };

const text = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : String((e as Failure | null)?.message ?? ""));
const statusOf = (e: unknown): number | null => {
  const s = (e as Failure | null)?.status; if (typeof s === "number" && Number.isInteger(s)) return s;
  const m = / → (\d{3})\b/.exec(text(e)); return m ? Number(m[1]) : null;
};
/** What the far side meant. 408 and 5xx may have happened, so they are "unknown", like the outbox says. */
export function kindOf(error: unknown): "busy" | "refused for good" | "unknown" {
  const s = statusOf(error);
  if (s === 429 || s === 425 || (s === 403 && /rate limit|secondary|abuse/i.test(text(error)))) return "busy";
  if (s === null) return "unknown";
  return outcomeOf(new Error(`x → ${s}`)) === "refused" ? "refused for good" : "unknown";
}

/** `attempts` is how many tries were made, this one included. */
export function plan(attempts: unknown, error: unknown, now: number, random: number, caps: Caps): Plan {
  if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 1) return { do: "park", why: "it is not known how often it was tried" };
  if (!caps || !Number.isInteger(caps.maxTries) || caps.maxTries < 1) return { do: "park", why: "no limit was set, so it is not tried again" };
  if (!Number.isFinite(now)) return { do: "park", why: "the time is not known" };
  const k = kindOf(error), s = statusOf(error);
  if (k === "unknown") return { do: "look first", why: `it was sent and no clear answer came back${s ? ` (${s})` : ""}: look by the same key before sending again` };
  if (k === "refused for good") return { do: "park", why: `it was refused (${s}) and trying again won't change that` };
  if (attempts >= caps.maxTries) return { do: "park", why: `tried ${attempts} times` };
  const asked = (error as Failure | null)?.retryAfterMs;
  if (typeof asked === "number" && Number.isFinite(asked) && asked >= 0) {
    if (asked > LONGEST_ASKED_MS) return { do: "park", why: "the other side asks to wait longer than a day" };
    return { do: "retry", at: now + asked, waitMs: asked, why: "the other side said when to come back" };
  }
  const first = good(caps.firstMs, FIRST_WAIT_MS), top = Math.max(first, good(caps.longestMs, LONGEST_WAIT_MS));
  const base = Math.min(top, first * 2 ** Math.min(attempts - 1, 40)), r = Number.isFinite(random) ? Math.min(Math.max(random, 0), 1) : 0.5;
  const waitMs = Math.round(base / 2 + (base / 2) * r); // between half and the whole of it, so many don't come back at once
  return { do: "retry", at: now + waitMs, waitMs, why: `try ${attempts + 1} of ${caps.maxTries}` };
}
const good = (v: unknown, or: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : or);
/** How long from `now` until it is due. Never below zero, and never longer than planned when the clock was moved back. */
export const waitLeft = (p: { at: number; waitMs: number }, now: number): number => (Number.isFinite(now) ? Math.min(Math.max(p.at - now, 0), p.waitMs) : p.waitMs);

export interface Item { key: string; meant: string; to: string; tries: number; error?: unknown; private?: boolean; isNotice?: boolean }
export interface Parked { key: string; meant: string; to: string; tries: number; reason: string; error: string; at: number; private: boolean; isNotice: boolean; state: "parked" | "replayed" }
const tidy = (v: unknown, n: number): string => scrub(v, n);
/** Keeps what a person needs to decide, with keys taken out. No key means it could be sent twice later, so that is refused. */
export function park(item: Item, reason: string, now: number): Parked | { error: string } {
  if (!item || typeof item.key !== "string" || !item.key.trim()) return { error: "it has no key, so a second copy could not be told apart" };
  if (!Number.isFinite(now)) return { error: "the time is not known" };
  return { key: item.key, meant: tidy(item.meant, 200) || "not on record", to: tidy(item.to, 100) || "not on record", tries: Number.isInteger(item.tries) && item.tries >= 0 ? item.tries : 0, reason: tidy(reason, 200) || "not on record", error: tidy(text(item.error) || (item.error ? "no words given" : ""), 300) || "not on record", at: now, private: item.private === true, isNotice: item.isNotice === true, state: "parked" };
}
/** Same key, so the far side or the outbox sees one effect. A second replay of the same item gives nothing to send. */
export function replay(p: Parked): { send: { key: string; lookFirst: true } | null; item: Parked } {
  return p.state === "parked" ? { send: { key: p.key, lookFirst: true }, item: { ...p, state: "replayed" } } : { send: null, item: p };
}
/** One message for all of them, or null. A notice that failed is never told by another notice: it only shows in the count. */
export function notice(items: unknown): string | null {
  if (!Array.isArray(items)) return "The list of set-aside sends could not be read.";
  const open = (items as Parked[]).filter((p) => p && p.state === "parked"), news = open.filter((p) => !p.isNotice), failedNotices = open.length - news.length;
  if (!news.length) return null;
  const by = new Map<string, number>(); for (const p of news) by.set(p.reason, (by.get(p.reason) ?? 0) + 1);
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `- ${n} × ${r}`), more = by.size - top.length;
  const one = news.length === 1 ? news[0]! : null;
  return [one ? `One send was set aside: ${one.private ? "a private item" : `${one.meant}, for ${one.to}`}` : `${news.length} sends were set aside`, ...top, ...(more > 0 ? [`- and ${more} other reason${more > 1 ? "s" : ""}`] : []), ...(failedNotices ? [`${failedNotices} earlier notice${failedNotices > 1 ? "s" : ""} also didn't arrive.`] : [])].join("\n");
}

// ── Part 2: the store, the retry round and the commands (runway 192, part 2) ──────────────────────────────────────────
// One row per alert and per place (ntfy, Telegram) or per post, keyed, so a retry never sends to a place that already got it.
// Only a place that failed gets a row. Nothing here calls out by itself: the caller passes `send` (and `look` where a look-up exists).
import { ntfyRequest, telegramRequest, type Alert, type NotifyEnv } from "./notify";

export type Place = "ntfy" | "Telegram" | "post";
export const TRIES = 5, STALE_SEND_MS = 120_000, DAY_MS = 86_400_000, KEEP_DONE_MS = 7 * DAY_MS, OLD_MS = 6 * 3_600_000, ROUND_MAX = 20;
const CAPS: Caps = { maxTries: TRIES };
export interface ResendSql { exec(q: string, ...b: unknown[]): { toArray(): Record<string, unknown>[] } }
export interface Row { id: number; key: string; place: Place; kind: "alert" | "post"; payload: string; meant: string; dest: string; private: boolean; isNotice: boolean; tries: number; state: string; look: boolean; madeAt: number; reason: string; dueAt: number; waitMs: number }

export function ensureResends(sql: ResendSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS resends (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, place TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, meant TEXT, dest TEXT, private INTEGER NOT NULL DEFAULT 0, is_notice INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, due_at INTEGER NOT NULL DEFAULT 0, wait_ms INTEGER NOT NULL DEFAULT 0, look INTEGER NOT NULL DEFAULT 0, made_at INTEGER NOT NULL, at INTEGER NOT NULL, reason TEXT, error TEXT, noticed INTEGER NOT NULL DEFAULT 0)");
  sql.exec("CREATE TABLE IF NOT EXISTS resend_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
}
const rowOf = (r: Record<string, unknown>): Row => ({ id: Number(r.id), key: String(r.key), place: String(r.place) as Place, kind: String(r.kind) as Row["kind"], payload: String(r.payload), meant: String(r.meant ?? ""), dest: String(r.dest ?? ""), private: Number(r.private) === 1, isNotice: Number(r.is_notice) === 1, tries: Number(r.tries), state: String(r.state), look: Number(r.look) === 1, madeAt: Number(r.made_at), reason: String(r.reason ?? ""), dueAt: Number(r.due_at), waitMs: Number(r.wait_ms) });
const parkedOf = (r: Row & { error?: string }, at: number): Parked => ({ key: r.key, meant: r.meant, to: r.dest, tries: r.tries, reason: r.reason, error: r.error ?? "", at, private: r.private, isNotice: r.isNotice, state: r.state === "parked" ? "parked" : "replayed" });

export interface NewItem { key: string; place: Place; kind: "alert" | "post"; payload: string; meant: string; dest: string; private?: boolean; isNotice?: boolean }
const NO_LOOK = "sent, no answer, and it can't be looked up there, so it is not sent again";
/** Where a plan puts a failed try: waiting (with a time), or set aside with its reason. */
function settleFields(p: Plan, canLook: boolean, now: number): { state: "waiting" | "parked"; due: number; wait: number; look: number; reason: string } {
  if (p.do === "retry") return { state: "waiting", due: p.at, wait: p.waitMs, look: 0, reason: p.why };
  if (p.do === "look first" && canLook) return { state: "waiting", due: now + FIRST_WAIT_MS, wait: FIRST_WAIT_MS, look: 1, reason: p.why };
  return { state: "parked", due: 0, wait: 0, look: 0, reason: p.do === "look first" ? NO_LOOK : p.why };
}
/** The first try failed. Same key twice is one row. Never throws on its own words; the caller still guards the database. */
export function keep(sql: ResendSql, it: NewItem, error: unknown, now: number, random: number, canLook = false): "kept" | "set aside" | "already kept" | { error: string } {
  const f = settleFields(plan(1, error, now, random, CAPS), canLook, now);
  const p = park({ key: it.key, meant: it.meant, to: it.dest, tries: 1, error, private: it.private, isNotice: it.isNotice }, f.reason, now);
  if (!("key" in p)) return p;
  const got = sql.exec("INSERT OR IGNORE INTO resends (key, place, kind, payload, meant, dest, private, is_notice, tries, state, due_at, wait_ms, look, made_at, at, reason, error) VALUES (?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?) RETURNING id", it.key, it.place, it.kind, it.payload, p.meant, p.to, p.private ? 1 : 0, p.isNotice ? 1 : 0, f.state, f.due, f.wait, f.look, now, now, p.reason, p.error).toArray();
  return got.length ? (f.state === "parked" ? "set aside" : "kept") : "already kept";
}

/** An alert older than six hours says when it happened. A clock moved back (negative age) never counts as old. */
export function lateAlert(a: Alert, madeAt: number, now: number): Alert {
  if (!Number.isFinite(madeAt) || !Number.isFinite(now) || now - madeAt <= OLD_MS) return a;
  const d = new Date(madeAt), when = `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
  return { ...a, title: `${a.title} (from ${when})`, body: `This happened at ${when} and was sent late.\n${a.body}` };
}

export interface Deps {
  /** Does the send. Throws with `status` (and `retryAfterMs`) when it fails. */
  send(row: Row, payload: string): Promise<void>;
  /** Only where a look-up exists: true = already there, false = not there; throws or null = can't tell. */
  look?(row: Row): Promise<boolean | null>;
}
const done = (sql: ResendSql, id: number, state: string, now: number) => void sql.exec("UPDATE resends SET state = ?, at = ? WHERE id = ?", state, now, id);
function failTry(sql: ResendSql, row: Row, err: unknown, now: number, random: number, canLook: boolean): void {
  const f = settleFields(plan(row.tries, err, now, random, CAPS), canLook, now);
  const p = park({ key: row.key, meant: row.meant, to: row.dest, tries: row.tries, error: err, private: row.private, isNotice: row.isNotice }, f.reason, now);
  const error = "key" in p ? p.error : "not on record";
  sql.exec("UPDATE resends SET state = ?, due_at = ?, wait_ms = ?, look = ?, reason = ?, error = ?, at = ? WHERE id = ?", f.state, f.due, f.wait, f.look, f.reason, error, now, row.id);
}
/**
 * One round: finish what a restart cut short, send what is due (once each), forget old finished rows.
 * A row marked "sending" before the call and not finished is "sent, no answer": looked up if it can be, else not sent again.
 */
export async function tick(sql: ResendSql, now: number, random: number, deps: Deps): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  for (const r of sql.exec("SELECT * FROM resends WHERE state = 'sending'").toArray()) {
    const row = rowOf(r);
    if (Math.abs(now - Number(r.at)) < STALE_SEND_MS) continue; // another round is still at it; a clock moved back is stale too
    const f = settleFields({ do: "look first", why: "the send stopped in the middle, so it may have gone out" }, !!deps.look, now);
    sql.exec("UPDATE resends SET state = ?, due_at = ?, wait_ms = ?, look = ?, reason = ?, at = ? WHERE id = ?", f.state, f.due, f.wait, f.look, f.look ? f.reason : "the send stopped in the middle: " + NO_LOOK, now, row.id);
  }
  // A clock moved back: a wait planned from a later time than now is planned again from now, or it would wait for ever.
  for (const r of sql.exec("SELECT id, due_at, wait_ms FROM resends WHERE state = 'waiting'").toArray()) if (Number(r.due_at) - Number(r.wait_ms) > now) sql.exec("UPDATE resends SET due_at = ? WHERE id = ?", now + Number(r.wait_ms), Number(r.id));
  const due = sql.exec("SELECT * FROM resends WHERE state = 'waiting' ORDER BY id LIMIT 200").toArray().map(rowOf).filter((r) => waitLeft({ at: r.dueAt, waitMs: r.waitMs }, now) === 0).slice(0, ROUND_MAX);
  for (const row of due) {
    try {
      // Marked before the call: a restart in the middle finds "sending" and never sends a second copy.
      if (!sql.exec("UPDATE resends SET state = 'sending', at = ?, tries = tries + 1 WHERE id = ? AND state = 'waiting' RETURNING id", now, row.id).toArray().length) continue;
      row.tries += 1;
      if (row.look && deps.look) {
        let there: boolean | null = null;
        try { there = await deps.look(row); } catch { there = null; }
        if (there === true) { done(sql, row.id, "sent", now); out.sent++; continue; }
        if (there === null) { sql.exec("UPDATE resends SET state = 'waiting', tries = tries - 1, due_at = ?, wait_ms = ?, reason = ? WHERE id = ?", now + FIRST_WAIT_MS, FIRST_WAIT_MS, "can't tell yet whether it was sent, so it is not sent again", row.id); continue; }
      }
      let payload = row.payload;
      if (row.kind === "alert") { try { payload = JSON.stringify(lateAlert(JSON.parse(row.payload) as Alert, row.madeAt, now)); } catch { sql.exec("UPDATE resends SET state = 'parked', reason = ?, at = ? WHERE id = ?", "its words could not be read", now, row.id); out.failed++; continue; } }
      try { await deps.send(row, payload); done(sql, row.id, "sent", now); out.sent++; }
      catch (err) { failTry(sql, row, err, now, random, !!deps.look); out.failed++; }
    } catch (err) { console.error(JSON.stringify({ msg: "resend row failed", error: String(err).slice(0, 120) })); }
  }
  sql.exec("DELETE FROM resends WHERE state IN ('sent','dropped') AND (at < ? OR at > ?)", now - KEEP_DONE_MS, now + KEEP_DONE_MS);
  return out;
}

/** "set aside" lists, "try again <n>" and "drop <n>". Only digits count as an id, so a card's tracker ID is never mistaken for one. */
export type DeadLetterCmd = { op: "list" } | { op: "again" | "drop"; id: number | null } | { op: "events" } | { op: "event"; id: number };
export function deadLetterCommand(body: string, selfName = ""): DeadLetterCmd | null {
  let t = body.replace(/^\s*\[@[^\]]+\]\(#member:[^)]+\)[ \t]*/, "");
  if (selfName && t.toLowerCase().startsWith(("@" + selfName).toLowerCase())) t = t.slice(selfName.length + 1);
  t = t.replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]$/, "");
  if (/^set aside$/i.test(t)) return { op: "list" };
  if (/^failed events$/i.test(t)) return { op: "events" }; // runway 164, part 2: cleaned copies of events Harbor failed on
  const fe = /^failed event #?(\d{1,6})$/i.exec(t);
  if (fe) return Number(fe[1]) < 100_000 ? { op: "event", id: Number(fe[1]) } : null;
  const m = /^(try again|drop) #?(\d{1,6})$/i.exec(t);
  if (m) return Number(m[2]) < 100_000 ? { op: m[1]!.toLowerCase() === "drop" ? "drop" : "again", id: Number(m[2]) } : null; // six digits might be a card's ID
  return null;
}
const whenOf = (at: number, now: number): string => { const m = Math.round((now - at) / 60_000); return !Number.isFinite(m) || m < 0 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
/** `words`: only in a person's own Space may an alert's title show; an alert can be about private work and the list may be asked anywhere. Never words from a private item or a post. "Could not read", "nothing set aside" and "not on record" stay three answers. */
export function listSetAside(sql: ResendSql, now: number, words = false): string {
  let rows: Record<string, unknown>[], waiting: number;
  try {
    rows = sql.exec("SELECT * FROM resends WHERE state = 'parked' ORDER BY id DESC LIMIT 20").toArray();
    waiting = Number(sql.exec("SELECT COUNT(*) AS n FROM resends WHERE state IN ('waiting','sending')").toArray()[0]?.n);
  } catch { return "Could not read the set-aside list. That is not the same as nothing set aside."; }
  if (!Number.isFinite(waiting)) return "Could not read how many are waiting. That is not the same as none.";
  const tail = waiting ? [`${waiting} more ${waiting === 1 ? "is" : "are"} waiting to be tried again.`] : [];
  if (!rows.length) return ["Nothing is set aside.", ...tail].join("\n");
  const lines = rows.map((r) => { const x = rowOf(r); return `#${x.id} · ${x.private ? `a private item (${x.place})` : words ? `${x.meant} → ${x.dest}` : `an ${x.kind} → ${x.dest}`} · ${scrub(x.reason, 120)} · ${whenOf(Number(r.at), now)}`; });
  return ["Set aside (say `try again <id>` or `drop <id>`):", ...lines, ...tail].join("\n");
}
export function tryAgain(sql: ResendSql, id: number, now: number): string {
  let r: Record<string, unknown> | undefined;
  try { r = sql.exec("SELECT * FROM resends WHERE id = ?", id).toArray()[0]; } catch { return "Could not read the list, so nothing was changed."; }
  if (!r || ["sent", "dropped"].includes(String(r.state))) return `#${id} is not on the set-aside list.`;
  const row = rowOf(r), rep = replay(parkedOf({ ...row, error: "" }, now));
  if (!rep.send) return `#${id} is already waiting to be sent again.`;
  const got = sql.exec("UPDATE resends SET state = 'waiting', tries = 0, due_at = ?, wait_ms = 0, look = 0, reason = ?, at = ? WHERE id = ? AND state = 'parked' RETURNING id", now, "a person asked to try again", now, id).toArray();
  return got.length ? `#${id} will be sent again within five minutes.` : `#${id} is already waiting to be sent again.`;
}
export function dropOne(sql: ResendSql, id: number, now: number): string {
  try {
    const got = sql.exec("UPDATE resends SET state = 'dropped', at = ? WHERE id = ? AND state IN ('parked','waiting') RETURNING id", now, id).toArray();
    if (got.length) return `#${id} is cleared. It will not be sent.`;
    return sql.exec("SELECT 1 FROM resends WHERE id = ?", id).toArray().length ? `#${id} was already cleared or sent.` : `#${id} is not on the set-aside list.`;
  } catch { return "Could not read the list, so nothing was changed."; }
}

/** One notice for everything newly set aside, at most once a day. A clock moved back never holds it for ever. Marked before it is sent. */
export async function noticeTick(sql: ResendSql, now: number, send: (text: string) => Promise<void>): Promise<"sent" | "none" | "not yet"> {
  const last = Number(sql.exec("SELECT v FROM resend_meta WHERE k = 'notice'").toArray()[0]?.v ?? 0);
  if (last <= now && now - last < DAY_MS) return "not yet";
  const open = sql.exec("SELECT * FROM resends WHERE state = 'parked' AND noticed = 0").toArray(), text = notice(open.map((r) => parkedOf({ ...rowOf(r), error: String(r.error ?? "") }, now)));
  if (!text) return "none";
  sql.exec("INSERT INTO resend_meta (k, v) VALUES ('notice', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", now);
  for (const r of open) sql.exec("UPDATE resends SET noticed = 1 WHERE id = ?", Number(r.id));
  await send(text);
  return "sent";
}

// ── the real send, with the answer kept (ntfy, Telegram) ──────────────────────────────────────────────────────────────
export class SendFailure extends Error {
  status?: number; retryAfterMs?: number;
  constructor(message: string, status?: number, retryAfterMs?: number) { super(message); this.status = status; this.retryAfterMs = retryAfterMs; }
}
export interface Seen { place: string; status?: number; retryAfterMs?: number; error?: string }
const placeOf = (url: string): string => { try { const h = new URL(url).hostname; return h === "api.telegram.org" ? "Telegram" : h === "api.pushover.net" ? "Pushover" : "ntfy"; } catch { return "ntfy"; } };
/** "Retry-After": seconds or a date. Anything else, or a negative, is no answer. */
export function askedMs(v: string | null | undefined, now = Date.now()): number | undefined {
  if (!v || !v.trim()) return undefined;
  const n = Number(v), ms = /^\d+(\.\d+)?$/.test(v.trim()) ? n * 1000 : Date.parse(v) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : undefined;
}
async function telegramAsked(res: Response): Promise<number | undefined> {
  try { const s = ((await res.clone().json()) as { parameters?: { retry_after?: unknown } }).parameters?.retry_after; return typeof s === "number" && s >= 0 ? s * 1000 : undefined; } catch { return undefined; }
}
/** A `send` for notify() that writes down what each place answered. Never changes the answer. */
export function watchSend(seen: Seen[], send: (r: Request) => Promise<Response> = (r) => fetch(r)): (r: Request) => Promise<Response> {
  return async (r) => {
    const place = placeOf(r.url);
    try {
      const res = await send(r);
      seen.push({ place, status: res.status, ...(res.ok ? {} : { retryAfterMs: askedMs(res.headers.get("retry-after")) ?? (place === "Telegram" ? await telegramAsked(res) : undefined) }) });
      return res;
    } catch (e) { seen.push({ place, error: String(e).slice(0, 120) }); throw e; }
  };
}
/** Keeps a row for each place that did not take it. `ok` places leave nothing. */
export function keepFailed(sql: ResendSql, id: string, a: Alert, seen: Seen[], now: number, random: number, opts: { private?: boolean; isNotice?: boolean } = {}): string[] {
  const out: string[] = [], reached = seen.some((s) => s.status !== undefined && s.status >= 200 && s.status < 300);
  for (const s of seen) {
    if ((s.place !== "ntfy" && s.place !== "Telegram") || (s.status !== undefined && s.status >= 200 && s.status < 300)) continue;
    const err = s.status !== undefined ? new SendFailure(`${s.place} answered ${s.status}`, s.status, s.retryAfterMs) : new SendFailure(`${s.place}: no answer (${s.error ?? "unknown"})`);
    const r = keep(sql, { key: `alert:${id}:${s.place}`, place: s.place, kind: "alert", payload: JSON.stringify(a), meant: `alert "${a.title}"`, dest: s.place, ...opts }, err, now, random);
    if (reached) sql.exec("UPDATE resends SET noticed = 1 WHERE key = ?", `alert:${id}:${s.place}`); // it did reach the person elsewhere: listed, but no notice about it
    out.push(`${s.place}: ${typeof r === "string" ? r : r.error}`);
  }
  return out;
}
/** Sends one alert to one place only. 2xx is done; anything else throws what the far side said, with its wait. */
export async function sendOne(env: NotifyEnv, place: Place, a: Alert, send: (r: Request) => Promise<Response> = (r) => fetch(r)): Promise<void> {
  const req = place === "ntfy" ? ntfyRequest(env, a) : place === "Telegram" ? telegramRequest(env, a) : null;
  if (!req) throw new SendFailure(`${place} is not set up now`, 400);
  const res = await send(req);
  if (res.ok) return;
  throw new SendFailure(`${place} answered ${res.status}`, res.status, askedMs(res.headers.get("retry-after")) ?? (place === "Telegram" ? await telegramAsked(res) : undefined));
}
