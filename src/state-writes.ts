// Two agents never wipe out each other's save (runway 165, part 1).
// Pure code: no network, no model, no SQL, no clock. The caller passes the store and the time in, and gets a new store back.
// The log line is written first and the record second. A crash between the two is settled by `read`, from the log.
// The caller must still store the result in one step that checks the version (a Durable Object, or "WHERE version = ?").

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
/** One field. `gone` marks a field that wasn't there, which is not the same as a field holding null. */
export interface FieldChange { field: string; old: Json | null; new: Json | null; oldGone?: true; newGone?: true }
export interface LogLine { version: number; id: string; who: string; at: number; source: string; fields: FieldChange[] }
/** `dropped`: how many of the oldest log lines were cut to keep the log short (`trim`). Their versions are gone; the record is not. */
export interface Store { version: number; data: Record<string, Json>; log: LogLine[]; dropped?: number }
/** `set` fields and `remove` fields land together or not at all. `id` makes a repeat of the same save harmless. */
export interface Change { id: string; version: number; who: string; at: number; source: string; set?: Record<string, Json>; remove?: string[] }

export type Refused =
  | { ok: false; refused: "divergent_update"; now: number; since: LogLine[]; do: string }
  | { ok: false; refused: "bad_change" | "bad_store" | "not_the_writer"; why: string; do: string };
export type Saved = { ok: true; store: Store; repeated: boolean };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const copy = <T>(v: T): T => structuredClone(v);
const put = (o: Record<string, Json>, k: string, v: Json) => Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
const BAD_STORE: Refused = { ok: false, refused: "bad_store", why: "the record and its log do not fit together", do: "stop and let a person look" };

/** Only plain data that survives being stored. NaN, dates, functions and loops don't. */
function plain(v: unknown, depth = 0): v is Json {
  if (depth > 50) return false;
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => plain(x, depth + 1));
  const proto = isObj(v) ? Object.getPrototypeOf(v) : undefined;
  return (proto === Object.prototype || (isObj(v) && proto === null)) && Object.values(v as object).every((x) => plain(x, depth + 1));
}
const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b);
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export const empty = (): Store => ({ version: 0, data: {}, log: [] });

/** The current record. When the last log line is one ahead of the record, a save was cut off in between: it is finished here. */
export function read(store: unknown): { ok: true; store: Store; settled: boolean } | Refused {
  const s = store as Store;
  if (!isObj(s) || !Number.isInteger(s.version) || s.version < 0 || !isObj(s.data) || !Array.isArray(s.log)) return BAD_STORE;
  const d = s.dropped ?? 0, n = s.version - d;
  if (!Number.isInteger(d) || d < 0 || n < 0) return BAD_STORE;
  if (s.log.some((l, i) => !isObj(l) || l.version !== d + i + 1 || !Array.isArray(l.fields))) return BAD_STORE;
  if (s.log.length === n) return { ok: true, store: s, settled: false };
  if (s.log.length !== n + 1) return BAD_STORE;
  return { ok: true, store: apply(s, s.log[n]!), settled: true };
}
function apply(s: Store, l: LogLine): Store {
  const data = copy(s.data);
  for (const f of l.fields) { if (f.newGone) delete data[f.field]; else put(data, f.field, copy(f.new)); }
  return { version: l.version, data, log: s.log, ...(s.dropped ? { dropped: s.dropped } : {}) };
}

/** Step one: only the log line. Store it, then store `save`'s result. Step two is `read`. */
export function logLine(store: unknown, c: Change): Saved | Refused {
  const r = read(store); if (!r.ok) return r;
  const s = r.store, bad = (why: string): Refused => ({ ok: false, refused: "bad_change", why, do: "fix the change and send it again" });
  if (!isObj(c)) return bad("no change given");
  if (!text(c.id) || !text(c.who) || !text(c.source)) return bad("it must say its id, who made it and from what source");
  if (typeof c.at !== "number" || !Number.isFinite(c.at)) return bad("it has no time");
  if (!Number.isInteger(c.version) || c.version < 0) return bad("it doesn't say which version it was built on");
  if (c.version > s.version) return bad(`version ${c.version} does not exist yet, the newest is ${s.version}`);
  if (c.set !== undefined && !isObj(c.set) || c.remove !== undefined && !(Array.isArray(c.remove) && c.remove.every(text))) return bad("its fields can't be read");
  const set = Object.entries(c.set ?? {}), remove = [...new Set(c.remove ?? [])];
  if (!set.length && !remove.length) return bad("it changes nothing");
  if (set.some(([k]) => !text(k))) return bad("a field has no name");
  const odd = set.find(([, v]) => !plain(v)); if (odd) return bad(`the value of "${odd[0].slice(0, 60)}" can't be stored`);
  if (remove.some((k) => Object.hasOwn(c.set ?? {}, k))) return bad("one field is both set and removed");
  const fields: FieldChange[] = [...set.map(([k, v]) => [k, v, false] as const), ...remove.map((k) => [k, null, true] as const)].map(([field, v, gone]) => {
    const had = Object.hasOwn(s.data, field);
    return { field, old: had ? copy(s.data[field]!) : null, new: copy(v as Json), ...(had ? {} : { oldGone: true as const }), ...(gone ? { newGone: true as const } : {}) };
  });
  const before = s.log.find((l) => l.id === c.id);
  if (before) {
    // The same save sent twice (no answer came the first time) is one save. The same id with other content is a mistake.
    const shape = (l: FieldChange[]) => l.map((f) => [f.field, f.newGone ?? false, f.new]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
    return before.who === c.who && before.version === c.version + 1 && same(shape(before.fields), shape(fields)) ? { ok: true, store: s, repeated: true } : bad("its id was used before for another change");
  }
  if (c.version < s.version) return { ok: false, refused: "divergent_update", now: s.version, since: copy(s.log.slice(Math.max(0, c.version - (s.dropped ?? 0)))), do: "read again and redo" };
  const line: LogLine = { version: s.version + 1, id: c.id, who: c.who, at: c.at, source: c.source, fields };
  return { ok: true, store: { version: s.version, data: s.data, log: [...s.log, line], ...(s.dropped ? { dropped: s.dropped } : {}) }, repeated: false };
}

/** Both steps. An older version is refused even when the fields differ: a false alarm costs less than a lost fact. */
export function save(store: unknown, change: Change): Saved | Refused {
  const l = logLine(store, change); if (!l.ok || l.repeated) return l;
  const r = read(l.store);
  return r.ok ? { ok: true, store: r.store, repeated: false } : r;
}

/** The record as it was at an old version, worked out backwards from the log. */
export function asOf(store: unknown, version: number): { ok: true; data: Record<string, Json> } | { ok: false; why: "could not read" | "no such version" } {
  const r = read(store); if (!r.ok) return { ok: false, why: "could not read" };
  if (!Number.isInteger(version) || version < (r.store.dropped ?? 0) || version > r.store.version) return { ok: false, why: "no such version" }; // below `dropped` the lines to walk back through are gone
  const data = copy(r.store.data);
  for (let v = r.store.version; v > version; v--) for (const f of [...r.store.log[v - 1 - (r.store.dropped ?? 0)]!.fields].reverse()) { if (f.oldGone) delete data[f.field]; else put(data, f.field, copy(f.old)); }
  return { ok: true, data };
}

export interface Suggestion { suggested: true; change: Change }
/** Anyone may suggest. It changes nothing. */
export const suggest = (change: Change): Suggestion => ({ suggested: true, change: copy(change) });
/** One writer applies, and the log names who suggested it. The caller must have proved who `by` is: a name alone proves nothing. */
export function applySuggestion(store: unknown, s: Suggestion, by: string, writer: string): Saved | Refused {
  if (!text(by) || !text(writer) || by !== writer) return { ok: false, refused: "not_the_writer", why: "only the named writer applies a suggestion", do: "leave it as a suggestion" };
  if (!isObj(s) || s.suggested !== true || !isObj(s.change)) return { ok: false, refused: "bad_change", why: "that is not a suggestion", do: "suggest it again" };
  const c = s.change;
  return save(store, { ...c, who: by, source: c.who === by ? c.source : `${c.source} (suggested by ${c.who})` });
}

// ---- The three sprint maps (runway 165, part 2) -------------------------------------------------------------------------
// `sprints:approved`, `sprints:confirmed` and `sprints:broken` used to be read whole, changed and put back whole. Now each lives
// in a Store under `sprints:<map>:log`. The old key is left as it is (a rollback still finds what it knew) and read once, as version 1.

export const SPRINT_MAPS = ["approved", "confirmed", "broken"] as const;
export type SprintMap = (typeof SPRINT_MAPS)[number];
export const KEEP_LINES = 500;
export const MAX_TRIES = 3;
const storeKey = (m: SprintMap) => `sprints:${m}:log`, oldKey = (m: SprintMap) => `sprints:${m}`;

/** The slice of Durable Object storage used here. `transaction` must make its get and put one step. */
export interface Tx { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void> }
export interface Kv extends Tx { transaction?<T>(fn: (tx: Tx) => Promise<T>): Promise<T> } // Durable Object storage always has it; a stand-in without it runs the step as it is, not atomic

/** The newest `keep` lines; the number cut is kept in `dropped`. Only a settled store is cut (a cut-off save keeps its last line). */
export function trim(store: Store, keep = KEEP_LINES): Store {
  const r = read(store); if (!r.ok || r.settled || r.store.log.length <= keep) return store;
  const cut = r.store.log.length - keep;
  return { version: store.version, data: store.data, log: store.log.slice(cut), dropped: (store.dropped ?? 0) + cut };
}

/** What a stored value can be after a trip through old code: dates become text, undefined and NaN fields vanish, the rest is kept. */
function tidy(v: unknown, depth = 0): Json | undefined {
  if (depth > 20 || v === undefined || typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") return undefined;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString();
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.map((x) => tidy(x, depth + 1) ?? null);
  if (isObj(v)) { const o: Record<string, Json> = {}; for (const [k, x] of Object.entries(v)) { const t = tidy(x, depth + 1); if (t !== undefined) put(o, k, t); } return o; }
  return undefined;
}

/** The old map as version 1. A value that is not a map at all is unreadable, never "empty". An entry that is not an object is skipped and counted in the line's source. */
function fromOld(old: unknown): { ok: true; store: Store } | { ok: false } {
  if (!isObj(old) || old instanceof Map) return { ok: false };
  const set: Record<string, Json> = {}; let skipped = 0;
  for (const [k, v] of Object.entries(old)) { const t = tidy(v); if (k.trim() !== "" && isObj(t)) put(set, k, t); else skipped++; }
  if (!Object.keys(set).length && !skipped) return { ok: true, store: empty() };
  if (!Object.keys(set).length) return { ok: false }; // nothing in it could be read: never turn that into an empty map
  const r = save(empty(), { id: "moved-from-v1", version: 0, who: "harbor", at: 0, source: `moved from the version 1 map${skipped ? ` (${skipped} odd entr${skipped === 1 ? "y" : "ies"} left out)` : ""}`, set });
  return r.ok ? { ok: true, store: r.store } : { ok: false };
}

async function load(tx: Tx, m: SprintMap): Promise<{ ok: true; store: Store; data: Record<string, Json> } | { ok: false }> {
  const raw = await tx.get(storeKey(m));
  if (raw !== undefined) { const r = read(raw); return r.ok ? { ok: true, store: r.store, data: r.store.data } : { ok: false }; }
  const old = await tx.get(oldKey(m));
  if (old === undefined || old === null) return { ok: true, store: empty(), data: {} };
  const o = fromOld(old);
  return o.ok ? { ok: true, store: o.store, data: o.store.data } : { ok: false };
}

/** The map as it is now. `ok: false` means it could not be read; an empty map is `ok: true` with no keys. Never writes. */
export async function readMap(kv: Tx, m: SprintMap): Promise<{ ok: true; data: Record<string, Json>; store: Store } | { ok: false; why: "could not read" }> {
  try { const l = await load(kv, m); return l.ok ? l : { ok: false, why: "could not read" }; } catch { return { ok: false, why: "could not read" }; }
}

export type MapSaved = { state: "saved"; data: Record<string, Json> } | { state: "not saved"; why: "write failed" | "dropped"; detail?: "could not read" | "refused" | "busy" } | { state: "could not check"; why: string };
/** One field (or a few) of one map. The read, the plan and the write are one step (`transaction`), so two at once both land. A try that is refused or throws
 * reads again and redoes the one field on what is there, at most three times, then says "not saved". One id serves every try: a try that did land is not done twice. */
export async function changeMap(kv: Kv, m: SprintMap, plan: (data: Record<string, Json>) => { set?: Record<string, Json>; remove?: string[] } | null, who: string, source: string, now = Date.now()): Promise<MapSaved> {
  const id = `${m}-${now}-${Math.random().toString(36).slice(2, 10)}`; // one id for every try: a repeat is one save
  let lastWhy: "busy" | "write failed" = "write failed";
  for (let i = 0; i < MAX_TRIES; i++) {
    let got: Saved | Refused | "unreadable" | { nothing: Record<string, Json> };
    try {
      got = await (kv.transaction ? kv.transaction.bind(kv) : <T>(fn: (tx: Tx) => Promise<T>) => fn(kv))(async (tx) => {
        const l = await load(tx, m); if (!l.ok) return "unreadable" as const;
        if (l.store.log.some((x) => x.id === id)) return { ok: true as const, store: l.store, repeated: true }; // an earlier try landed and only its answer was lost
        const p = plan(copy(l.data)); if (!p || (!Object.keys(p.set ?? {}).length && !(p.remove ?? []).length)) return { nothing: l.data };
        const s = save(l.store, { id, version: l.store.version, who, at: now, source, ...(p.set ? { set: p.set } : {}), ...(p.remove ? { remove: p.remove } : {}) });
        if (s.ok && !s.repeated) await tx.put(storeKey(m), trim(s.store));
        return s;
      });
    } catch { lastWhy = "write failed"; continue; }
    if (got === "unreadable") return { state: "not saved", why: "write failed", detail: "could not read" }; // never written over: a retry would read the same
    if ("nothing" in got) return { state: "saved", data: got.nothing };
    if (!got.ok) { if (got.refused === "divergent_update") { lastWhy = "busy"; continue; } return { state: "not saved", why: "write failed", detail: "refused" }; }
    try {
      const back = await readMap(kv, m);
      if (!back.ok) return { state: "could not check", why: "could not read it back" };
      if (!back.store.log.some((l) => l.id === id)) return { state: "not saved", why: "dropped" };
      return { state: "saved", data: back.data };
    } catch (e) { return { state: "could not check", why: String((e as Error)?.message ?? e).slice(0, 120) }; }
  }
  return { state: "not saved", why: "write failed", detail: lastWhy === "busy" ? "busy" : undefined };
}

const clean = (v: unknown, n = 60) => String(v).replace(/[\u0000-\u001f\u007f`]/g, " ").replace(/@/g, "@" + String.fromCharCode(8203)).replace(/\s+/g, " ").trim().slice(0, n);
const show = (v: Json | null, gone?: boolean): string => gone ? "not there" : isObj(v) && typeof v.by === "string" ? `by ${clean(v.by, 40)}${typeof v.at === "string" ? ` on ${clean(v.at, 24)}` : ""}` : clean(JSON.stringify(v), 60);
const when = (at: number) => { if (!at) return "before the log"; const d = new Date(at); return Number.isNaN(d.getTime()) ? "unknown time" : d.toISOString().slice(0, 16).replace("T", " ") + " UTC"; };

/** "@LLD Agent history of <sprint>": who changed it, when, old and new, newest first, at most ten lines. "could not read", "no history yet" and "nothing found" are three answers. */
export async function sprintHistory(kv: Tx, sprint: string): Promise<string> {
  const id = sprint.trim(); if (!id) return "Say which sprint: history of <sprint>.";
  const same = (f: string) => f.toLowerCase() === id.toLowerCase(); // a phone writes "29C" for "29c"
  const rows: { at: number; v: number; m: string; l: LogLine; f: FieldChange }[] = [], unread: string[] = [], cut: string[] = []; let any = false;
  for (const m of SPRINT_MAPS) {
    const r = await readMap(kv, m);
    if (!r.ok) { unread.push(m); continue; }
    if (r.store.version > 0) any = true;
    if (r.store.dropped) cut.push(`${m}: ${r.store.dropped} older line${r.store.dropped === 1 ? "" : "s"} dropped, the last ${KEEP_LINES} are kept`);
    for (const l of r.store.log) for (const f of l.fields) if (same(f.field)) rows.push({ at: l.at, v: l.version, m, l, f });
  }
  rows.sort((a, b) => b.at - a.at || SPRINT_MAPS.indexOf(b.m as SprintMap) - SPRINT_MAPS.indexOf(a.m as SprintMap) || b.v - a.v);
  const lines = rows.slice(0, 10).map(({ m, l, f }) => `• ${when(l.at)} · ${m} · ${clean(l.who, 40)}: ${show(f.old, f.oldGone)} → ${show(f.new, f.newGone)}`);
  const out: string[] = [];
  if (lines.length) out.push(`History of ${clean(id)} (newest first):`, ...lines, ...(rows.length > 10 ? [`${rows.length - 10} older not shown.`] : []));
  else if (!unread.length) out.push(any ? `Nothing found for ${clean(id)}: its maps have history, but none for this sprint.` : "No history is on record yet: nothing has been approved, confirmed or broken since the log began.");
  if (cut.length) out.push(`Older lines were dropped (${cut.join("; ")}).`);
  if (unread.length) out.push(`Could not read the ${unread.join(", ")} history${lines.length ? ", so this may be incomplete" : ". That is not the same as nothing found"}.`);
  return out.join("\n");
}
