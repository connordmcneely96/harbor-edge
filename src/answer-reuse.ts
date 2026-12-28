/**
 * Answer reuse: the same public source is paid for once (runway 262, issue #238).
 *
 * Only one job is reused: `intake.read` when the item's data class is `public` and the route says
 * `data: "public"`. Everything else (scoring, planning, specs, thread answers, team items, private-Space
 * saves, secret links) always calls the model. An unknown class counts as private.
 *
 * The rule is one pure function, `mayReuse`, asked before both reading from and saving to the store.
 * A private item never looks in the store and never writes to it.
 *
 * The key is a SHA-256 over the provider, model, ROUTER_VERSION, the full prompt or parts, the schema and
 * the token limit. Nothing is cut before hashing. The store keeps only the key, the answer and the time:
 * no prompt, no note, no name, no Space.
 *
 * Only a good answer is saved: finished, non-empty, not cut off, not a fallback, and it passed the check
 * the caller already does. Kept 7 days, at most 500 answers, oldest removed first; an answer over 100 KB
 * is not kept. Two requests at once for the same key make one call; if it fails, both see the failure.
 * A broken store never stops a read: the model is called as before.
 */

export const REUSE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REUSE_MAX_ENTRIES = 500;
export const REUSE_MAX_BYTES = 100 * 1024;

/** What the pure rule looks at. Unknown or missing values mean "not reusable". */
export type ReuseAsk = {
  task: string | undefined;
  /** The item's data class from `dataClass()`. Anything but "public" (including unknown) is private. */
  dataClass: string | undefined;
  /** The route's `data` field. */
  routeData: string | undefined;
  /** True when the read prompt carries a person's note. */
  hasNote?: boolean;
};

/** The one rule: may this call be read from, or saved to, the reuse store? */
export function mayReuse(a: ReuseAsk): boolean {
  return a.task === "intake.read" && a.dataClass === "public" && a.routeData === "public" && a.hasNote !== true;
}

/** Does the prompt (or parts) carry this person's note? An empty note is no note. */
export function promptHasNote(promptOrParts: unknown, note: string | undefined): boolean {
  const n = (note ?? "").trim();
  if (!n) return false;
  const text = typeof promptOrParts === "string" ? promptOrParts : JSON.stringify(promptOrParts ?? null);
  return text.includes(n);
}

export type KeyInput = {
  provider: string;
  model: string;
  routerVersion: string;
  /** The full prompt string, or the full parts array. Never cut. */
  prompt: unknown;
  schema: unknown;
  maxTokens: number;
};

/** Stable JSON: object keys sorted, so the same content always hashes the same. Nothing is shortened. */
function stable(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
}

/** SHA-256 (hex) over provider, model, ROUTER_VERSION, the full prompt or parts, the schema and the token limit. */
export async function reuseKey(k: KeyInput): Promise<string> {
  const text = stable([k.provider, k.model, k.routerVersion, k.prompt, k.schema ?? null, k.maxTokens]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The store the reuse keeps answers in. Errors from it are caught: a broken store never stops a read. */
export interface ReuseStore {
  get(key: string): { answer: string; savedAt: number } | null;
  /** Save (replacing the same key), drop answers older than `oldest` and keep at most `max` (oldest first out). */
  put(key: string, answer: string, savedAt: number, oldest: number, max: number): void;
  delete(key: string): void;
}

type SqlLike = { exec(query: string, ...args: unknown[]): { toArray(): Record<string, unknown>[] } };

/** A store in the Durable Object's SQLite. The table is made on first use. */
export function sqlReuseStore(sql: SqlLike): ReuseStore {
  let ready = false;
  const ensure = () => {
    if (ready) return;
    sql.exec("CREATE TABLE IF NOT EXISTS answer_reuse (key TEXT PRIMARY KEY, answer TEXT NOT NULL, saved_at INTEGER NOT NULL)");
    ready = true;
  };
  return {
    get(key) {
      ensure();
      const row = sql.exec("SELECT answer, saved_at FROM answer_reuse WHERE key = ?", key).toArray()[0];
      return row ? { answer: String(row.answer), savedAt: Number(row.saved_at) } : null;
    },
    put(key, answer, savedAt, oldest, max) {
      ensure();
      sql.exec("INSERT OR REPLACE INTO answer_reuse (key, answer, saved_at) VALUES (?, ?, ?)", key, answer, savedAt);
      sql.exec("DELETE FROM answer_reuse WHERE saved_at <= ?", oldest);
      sql.exec(
        "DELETE FROM answer_reuse WHERE key IN (SELECT key FROM answer_reuse ORDER BY saved_at DESC, rowid DESC LIMIT -1 OFFSET ?)",
        max,
      );
    },
    delete(key) {
      ensure();
      sql.exec("DELETE FROM answer_reuse WHERE key = ?", key);
    },
  };
}

/** What one model call gave back, and whether it may be kept. */
export type Fresh<T> = {
  value: T;
  /** The answer as text, to keep and to measure. */
  text: string;
  /** False for an error, an empty answer, a cut-off answer, a fallback, or one that failed the caller's check. */
  good: boolean;
};

export type ReuseOptions<T> = {
  ask: ReuseAsk;
  store: () => ReuseStore;
  key: () => Promise<string>;
  call: () => Promise<Fresh<T>>;
  /** Turn a kept answer back into the value. Throws when it cannot be read; then the model is called. */
  revive: (text: string) => T;
  now?: () => number;
  log?: (line: string) => void;
};

/** Calls in flight, per store, so two requests at once for the same key share one call. */
const inflight = new WeakMap<ReuseStore, Map<string, Promise<unknown>>>();

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * Read through the reuse store. Returns the value and whether it was reused (a kept answer, or the
 * answer of a call already in flight). A reused answer made no model call of its own.
 */
export async function withReuse<T>(o: ReuseOptions<T>): Promise<{ value: T; reused: boolean }> {
  // Asked before reading: a private item never looks in the store.
  if (!mayReuse(o.ask)) return { value: (await o.call()).value, reused: false };
  const now = o.now ?? Date.now;
  const log = o.log ?? ((line: string) => console.log(line));

  let store: ReuseStore;
  let key: string;
  try {
    store = o.store();
    key = await o.key();
  } catch {
    return { value: (await o.call()).value, reused: false };
  }

  let flying = inflight.get(store);
  if (!flying) inflight.set(store, (flying = new Map()));
  const pending = flying.get(key);
  if (pending) {
    // Joins the call already out. If it fails, this request sees the same failure.
    const value = (await pending) as T;
    log("intake.read: answer reused (same call already running), no model call");
    return { value, reused: true };
  }

  try {
    const hit = store.get(key);
    if (hit) {
      if (now() - hit.savedAt < REUSE_TTL_MS && now() >= hit.savedAt) {
        const value = o.revive(hit.answer);
        log("intake.read: answer reused from the store, no model call");
        return { value, reused: true };
      }
      try { store.delete(key); } catch { /* a broken store never stops a read */ }
    }
  } catch {
    /* a broken store never stops a read */
  }

  const run = (async () => {
    const fresh = await o.call();
    // Asked again before saving: only a good answer, and only when the rule allows it.
    if (fresh.good && mayReuse(o.ask) && bytes(fresh.text) <= REUSE_MAX_BYTES) {
      try {
        const t = now();
        store.put(key, fresh.text, t, t - REUSE_TTL_MS, REUSE_MAX_ENTRIES);
      } catch {
        /* a broken store never stops a read */
      }
    }
    return fresh.value;
  })();
  flying.set(key, run);
  try {
    return { value: await run, reused: false };
  } finally {
    flying.delete(key);
  }
}
