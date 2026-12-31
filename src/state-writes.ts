// Two agents never wipe out each other's save (runway 165, part 1).
// Pure code: no network, no model, no SQL, no clock. The caller passes the store and the time in, and gets a new store back.
// The log line is written first and the record second. A crash between the two is settled by `read`, from the log.
// The caller must still store the result in one step that checks the version (a Durable Object, or "WHERE version = ?").

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
/** One field. `gone` marks a field that wasn't there, which is not the same as a field holding null. */
export interface FieldChange { field: string; old: Json | null; new: Json | null; oldGone?: true; newGone?: true }
export interface LogLine { version: number; id: string; who: string; at: number; source: string; fields: FieldChange[] }
export interface Store { version: number; data: Record<string, Json>; log: LogLine[] }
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
  if (s.log.some((l, i) => !isObj(l) || l.version !== i + 1 || !Array.isArray(l.fields))) return BAD_STORE;
  if (s.log.length === s.version) return { ok: true, store: s, settled: false };
  if (s.log.length !== s.version + 1) return BAD_STORE;
  return { ok: true, store: apply(s, s.log[s.version]!), settled: true };
}
function apply(s: Store, l: LogLine): Store {
  const data = copy(s.data);
  for (const f of l.fields) { if (f.newGone) delete data[f.field]; else put(data, f.field, copy(f.new)); }
  return { version: l.version, data, log: s.log };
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
  if (c.version < s.version) return { ok: false, refused: "divergent_update", now: s.version, since: copy(s.log.slice(c.version)), do: "read again and redo" };
  const line: LogLine = { version: s.version + 1, id: c.id, who: c.who, at: c.at, source: c.source, fields };
  return { ok: true, store: { version: s.version, data: s.data, log: [...s.log, line] }, repeated: false };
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
  if (!Number.isInteger(version) || version < 0 || version > r.store.version) return { ok: false, why: "no such version" };
  const data = copy(r.store.data);
  for (let v = r.store.version; v > version; v--) for (const f of [...r.store.log[v - 1]!.fields].reverse()) { if (f.oldGone) delete data[f.field]; else put(data, f.field, copy(f.old)); }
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
