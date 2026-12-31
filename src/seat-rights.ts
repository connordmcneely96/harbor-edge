/**
 * Seat rights (runway 107): what an agent's key may do through the gateway in front of Rowboat.
 *
 * Three rights, in order: `read` < `draft` < `post`. An agent with no record, or whose record names no known right, has `read`.
 * Pure functions: no clock, network or storage. An agent call is classified from its method, path and body, then compared with
 * the agent's right. A path that is new or unknown is refused for an agent. Merge, deploy, delete, members and settings are
 * refused at every level: no right covers them. People are never passed through here.
 */
import { SEATED_RECORDS, answersTo, type AgentRecord } from "./agent-records";

export type Right = "read" | "draft" | "post";
export const RIGHTS: Right[] = ["read", "draft", "post"];
const rank = (r: Right): number => RIGHTS.indexOf(r);

/** What a call needs: a right, or it is never allowed for an agent, or it is not a path we know. */
export type Need = { kind: "right"; right: Right } | { kind: "never"; what: string } | { kind: "unknown" };

export type Verdict =
  | { ok: true; right: Right }
  | { ok: false; reason: string; lacks?: Right; keep?: string };

/** The highest known right a list names; anything unknown counts as `read`. */
export function bestRight(list: unknown): Right {
  let best: Right = "read";
  for (const r of Array.isArray(list) ? list : []) if (typeof r === "string" && (RIGHTS as string[]).includes(r) && rank(r as Right) > rank(best)) best = r as Right;
  return best;
}

/** The right of the agent a display name answers to. No record, or no name: `read`. Two records: the lower right wins. */
export function rightOf(displayName: unknown, records: AgentRecord[] = SEATED_RECORDS): Right {
  if (typeof displayName !== "string" || !displayName.trim()) return "read";
  const hits = records.filter((r) => { try { return answersTo(r, displayName); } catch { return false; } });
  if (!hits.length) return "read";
  return hits.map((r) => bestRight(r.rights)).reduce((a, b) => (rank(b) < rank(a) ? b : a));
}

/** Lowercase, no query, `//` collapsed, no trailing slash. Null when the path hides something (dot segments, encoded slashes, bad escapes). */
export function normalizePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.split(/[?#]/)[0]!;
  if (/%(?:2f|5c|2e|00)/i.test(p) || p.includes("\\") || p.includes("\0")) return null;
  try { p = decodeURIComponent(p); } catch { return null; }
  p = p.toLowerCase().replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  if (!p.startsWith("/") || p.split("/").some((s) => s === "." || s === "..")) return null;
  return p;
}

const NEVER = /(?:^|\/)(merge|merges|deploy|deploys|delete|settings|members|member|invites|orgs)(?:\/|$)/;
const ID = "[^/]+";
const GET_PATHS = [
  /^\/v1\/spaces$/, new RegExp(`^/v1/spaces/${ID}$`), new RegExp(`^/v1/spaces/${ID}/(?:messages|stream|threads|assets)(?:/${ID})?$`),
  /^\/v1\/me$/, /^\/v1\/members$/, /^\/api\/v1\/briefing$/, /^\/v1\/agent\/(?:invocations|capabilities)$/, new RegExp(`^/v1/agent/invocations/${ID}$`),
];
const BOOKKEEPING = [/^\/v1\/agent\/capabilities$/, new RegExp(`^/v1/agent/invocations/${ID}/(?:ack|update)$`)];
const READ_TOOL = /^(?:get|list|read|search)_[a-z0-9_]+$/;

function parse(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try { return JSON.parse(body); } catch { return undefined; }
}
const isDraft = (o: unknown): boolean => !!o && typeof o === "object" && String((o as { actingMode?: unknown }).actingMode ?? "").toLowerCase() === "draft";

function mcpNeed(body: unknown): Need {
  const parsed = parse(body);
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  if (!calls.length || parsed === undefined) return { kind: "unknown" };
  let top: Right = "read";
  for (const c of calls) {
    const m = c as { method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null;
    if (!m || typeof m !== "object" || typeof m.method !== "string") return { kind: "unknown" };
    let need: Right;
    if (m.method === "initialize" || m.method === "ping" || m.method === "tools/list" || m.method.startsWith("notifications/")) need = "read";
    else if (m.method === "tools/call") {
      const name = typeof m.params?.name === "string" ? m.params.name.toLowerCase() : "";
      if (name === "post_message") need = isDraft(m.params?.arguments) ? "draft" : "post";
      else if (READ_TOOL.test(name)) need = "read";
      else return { kind: "unknown" };
    } else return { kind: "unknown" };
    if (rank(need) > rank(top)) top = need;
  }
  return { kind: "right", right: top };
}

/** What a call needs. `body` is the raw text or the parsed JSON. */
export function classify(method: unknown, path: unknown, body?: unknown): Need {
  const m = typeof method === "string" ? method.toUpperCase() : "";
  const p = normalizePath(path);
  if (!m || p === null) return { kind: "unknown" };
  if (["DELETE", "PUT", "PATCH"].includes(m)) return { kind: "never", what: `${m} calls` };
  const hit = p.match(NEVER);
  if (hit && !(m === "GET" && hit[1] === "members" && /^\/v1\/members$/.test(p))) return { kind: "never", what: hit[1]! };
  if (m === "GET" || m === "HEAD") return GET_PATHS.some((r) => r.test(p)) ? { kind: "right", right: "read" } : { kind: "unknown" };
  if (m !== "POST") return { kind: "unknown" };
  if (BOOKKEEPING.some((r) => r.test(p))) return { kind: "right", right: "read" };
  if (p === "/mcp") return mcpNeed(body);
  if (new RegExp(`^/v1/spaces/${ID}/messages$`).test(p)) {
    const parsed = parse(body);
    if (parsed === undefined || typeof parsed !== "object" || parsed === null) return { kind: "unknown" };
    return { kind: "right", right: isDraft(parsed) ? "draft" : "post" };
  }
  if (new RegExp(`^/v1/spaces/${ID}/(?:assets|messages/${ID}/poll/votes)$`).test(p)) return { kind: "right", right: "post" };
  return { kind: "unknown" };
}

/** The words a refused post would have said, kept as a draft for a person. */
export function textOf(body: unknown): string {
  const t = (o: unknown): string => (o && typeof o === "object" && typeof (o as { body?: unknown }).body === "string" ? (o as { body: string }).body : "");
  const parsed = parse(body);
  for (const c of Array.isArray(parsed) ? parsed : [parsed]) {
    const direct = t(c);
    if (direct) return direct;
    const viaTool = t((c as { params?: { arguments?: unknown } } | null)?.params?.arguments);
    if (viaTool) return viaTool;
  }
  return "";
}

/** One decision for one call by one agent. A person's call never comes here. */
export function check(i: { who: unknown; method: unknown; path: unknown; body?: unknown; records?: AgentRecord[] }): Verdict {
  const have = rightOf(i.who, i.records);
  const need = classify(i.method, i.path, i.body);
  if (need.kind === "never") return { ok: false, reason: `No agent right covers ${need.what}; it is refused at every level.` };
  if (need.kind === "unknown") return { ok: false, reason: "This path is new or unknown, so it is refused for agents." };
  if (rank(have) >= rank(need.right)) return { ok: true, right: have };
  const keep = need.right === "post" && have === "draft" ? textOf(i.body).slice(0, 4000) : "";
  return { ok: false, lacks: need.right, reason: `This seat lacks the "${need.right}" right (it has "${have}").`, ...(keep ? { keep } : {}) };
}

// ── Watching before enforcing (runway 107, part 2) ─────────────────────────────────────────────────────────────────────────
// The gateway asks about every agent call, writes what it WOULD refuse, and passes the call on unchanged. Turning enforcement
// on is a person's change to this one constant, in a later pull request. There is no setting for it.
export const SEAT_GATE: "watch" | "enforce" = "watch";
/** A body over this is not read for the check (and not held back from Rowboat): it is counted as "not checked". */
export const MAX_WATCH_BODY = 64 * 1024;
/** Read a copy of a body up to `max` bytes, then stop. Null when it is longer: not checked. */
export async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<string | null> {
  const reader = body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; } // over the limit: not checked; the real call has its own copy
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
const HOUR = 3_600_000, WINDOW_HOURS = 7 * 24;

/** The slice of Durable Object storage the watch uses. */
export interface WatchStore {
  list<T = unknown>(o: { prefix: string; limit?: number }): Promise<Map<string, T>>;
  delete(keys: string[]): Promise<unknown>;
  transaction<R>(fn: (tx: { get<T = unknown>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> }) => Promise<R>): Promise<R>;
}
export interface WatchCall { agent: boolean; who: string; method: string; path: string; body?: string; skipped?: boolean }
interface Row { who: string; label: string; n: number; known?: boolean }

const pad = (h: number): string => String(h).padStart(9, "0");
function hourOf(now: number): number {
  if (!Number.isFinite(now) || now < 0) throw new Error("the clock gave no usable time");
  return Math.floor(now / HOUR);
}
/** Plain words for a person's eyes: letters, digits and a few marks only. No @, backticks, brackets or line breaks. */
const clean = (s: unknown, max: number): string => String(s ?? "").normalize("NFKC").replace(/[^\p{L}\p{N} ._\-]/gu, "").trim().slice(0, max);

/** "POST /v1/spaces/*\/messages": ids and anything odd become `*`, so one path is one line and the log cannot grow without end. */
export function watchLabel(method: unknown, path: unknown): string {
  const m = (typeof method === "string" ? method.toUpperCase().replace(/[^A-Z]/g, "") : "").slice(0, 8) || "?";
  const p = normalizePath(path);
  if (p === null) return `${m} (path not readable)`;
  const segs = p.split("/").slice(1, 8).map((s) => (/^(?:[a-z][a-z_-]{0,19}|v\d{1,2})$/.test(s) ? s : "*"));
  return `${m} /${segs.join("/")}`;
}

async function bump(store: WatchStore, kind: "w" | "s" | "e", now: number, who: string, label: string, known?: boolean): Promise<void> {
  const key = `seatw:${kind}:${pad(hourOf(now))}:${encodeURIComponent(who).slice(0, 120)}:${encodeURIComponent(label).slice(0, 160)}`;
  // A transaction, so two calls at once add up instead of one overwriting the other.
  await store.transaction(async (tx) => {
    const cur = await tx.get<Row>(key);
    await tx.put(key, { who, label, n: (typeof cur?.n === "number" ? cur.n : 0) + 1, ...(known === undefined ? {} : { known }) });
  });
}

async function prune(store: WatchStore, now: number): Promise<void> {
  const oldest = hourOf(now) - WINDOW_HOURS - 24;
  for (const kind of ["w", "s", "e"]) {
    const all = await store.list({ prefix: `seatw:${kind}:`, limit: 2000 });
    const old = [...all.keys()].filter((k) => Number(k.split(":")[2]) < oldest).slice(0, 200);
    if (old.length) await store.delete(old);
  }
}

/** Write down what the seat gate would refuse. Never throws and never refuses: a failure is counted, then forgotten. */
export async function watchCall(store: WatchStore, call: WatchCall, now: number = Date.now(), records?: AgentRecord[]): Promise<void> {
  if (!call?.agent) return; // a person is never checked
  try {
    const who = clean(call.who, 80) || "unnamed", label = watchLabel(call.method, call.path);
    if (call.skipped) { await bump(store, "s", now, "", label); return; }
    const v = check({ who: call.who, method: call.method, path: call.path, body: call.body, ...(records ? { records } : {}) });
    if (v.ok) return;
    const set = records ?? SEATED_RECORDS;
    await bump(store, "w", now, who, label, typeof call.who === "string" && set.some((r) => { try { return answersTo(r, call.who); } catch { return false; } }));
    await prune(store, now).catch(() => {});
  } catch {
    try { await bump(store, "e", Number.isFinite(now) && now >= 0 ? now : Date.now(), "", ""); } catch { /* the call goes on regardless */ }
  }
}

/** "@LLD Agent status": what would have been refused in the last 7 days. Three answers kept apart: could not read, none, and a list. */
export async function watchLine(store: WatchStore, now: number = Date.now()): Promise<string> {
  const head = "Seat watch (7 days, watching only, nothing refused):";
  let rows: [string, Row][];
  try {
    const min = hourOf(now) - WINDOW_HOURS; // the hour holding the cutoff counts whole, so a count is never short
    rows = [...(await store.list<Row>({ prefix: "seatw:", limit: 5000 })).entries()].filter(([k]) => Number(k.split(":")[2]) >= min);
  } catch { return `${head} could not read the log.`; }
  const sum = (kind: string) => rows.filter(([k]) => k.startsWith(`seatw:${kind}:`)).reduce((a, [, r]) => a + (typeof r?.n === "number" ? r.n : 0), 0);
  const would = new Map<string, number>();
  for (const [k, r] of rows) if (k.startsWith("seatw:w:") && typeof r?.n === "number") {
    const name = `${clean(r.who, 40) || "unnamed"}${r.known === false ? " (no record)" : ""}`, line = `${name} ${String(r.label ?? "").replace(/[^A-Za-z0-9 /*_().?-]/g, "").slice(0, 90)}`;
    would.set(line, (would.get(line) ?? 0) + r.n);
  }
  const skipped = sum("s"), errors = sum("e");
  const top = [...would.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const total = top.reduce((a, [, n]) => a + n, 0);
  const parts = [top.length ? `${total} call${total === 1 ? "" : "s"} would have been refused: ${top.slice(0, 6).map(([l, n]) => `${l} ×${n}`).join("; ")}${top.length > 6 ? `; +${top.length - 6} more` : ""}` : "none would have been refused"];
  if (skipped) parts.push(`${skipped} not checked (body over 64 KB)`);
  if (errors) parts.push(`${errors} could not be checked (the gate failed)`);
  return `${head} ${parts.join(" · ")}.`;
}
