/**
 * A save counts only when it reads back the same (runway 176).
 *
 * `saveAndCheck` writes, reads, and compares. It answers `saved`, `not saved` or `could not check`. It never repeats a write
 * by itself: a second write is a decision for the caller (and, when a person's answer was lost, for the person).
 * Compare meaning, not text: key order and number format don't matter; a missing field does.
 */

export type SaveResult<T> =
  | { state: "saved" }
  /** `theirs`: what is there now is another person's newer value, not ours and not what was there before. It is left alone. */
  | { state: "not saved"; why: "dropped" | "theirs" | "write failed"; found?: T }
  | { state: "could not check"; why: string };

const READ_MS = 5000;

/** Same meaning? Key order and number format are ignored; a missing field or an extra one is not. */
export function sameMeaning(a: unknown, b: unknown, depth = 0): boolean {
  if (depth > 40) return false;
  if (typeof a === "number" && typeof b === "number") return a === b || (Number.isNaN(a) && Number.isNaN(b));
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameMeaning(x, b[i], depth + 1));
  const stored = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined).sort(); // undefined can't be stored: it is a missing field
  const ka = stored(a), kb = stored(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameMeaning((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth + 1));
}

function timed<R>(p: Promise<R>, ms: number): Promise<R> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, no) => { t = setTimeout(() => no(new Error("the read took too long")), ms); });
  return Promise.race([p, limit]).finally(() => clearTimeout(t));
}

/**
 * `same(found)` says whether what was read is what was meant to be saved. `opts.before` is what was there before the write, if
 * the caller has it: a different value that is not `before` is someone else's newer one, reported as theirs.
 */
export async function saveAndCheck<T>(
  write: () => unknown | Promise<unknown>,
  read: () => T | null | undefined | Promise<T | null | undefined>,
  same: (found: T) => boolean,
  opts: { before?: T; readMs?: number } = {},
): Promise<SaveResult<T>> {
  try { await write(); } catch { return { state: "not saved", why: "write failed" }; }
  let found: T | null | undefined;
  try { found = await timed(Promise.resolve().then(read), opts.readMs ?? READ_MS); } catch (e) { return { state: "could not check", why: String((e as Error)?.message ?? e).slice(0, 120) }; }
  if (found === null || found === undefined) return { state: "not saved", why: "dropped" };
  let ok: boolean;
  try { ok = same(found); } catch (e) { return { state: "could not check", why: String((e as Error)?.message ?? e).slice(0, 120) }; }
  if (ok) return { state: "saved" };
  const theirs = opts.before !== undefined && !sameMeaning(found, opts.before);
  return { state: "not saved", why: theirs ? "theirs" : "dropped", found };
}

/** What the person is told. Nothing that depends on the save goes on unless `saved`. */
export function sayResult(r: SaveResult<unknown>, what: string): { status: number; ok: boolean; text: string } | null {
  if (r.state === "saved") return null;
  if (r.state === "could not check") return { status: 502, ok: false, text: `I couldn't check that ${what} was saved. Look at it before you rely on it, and try again in a minute if it is wrong.` };
  if (r.why === "theirs") return { status: 409, ok: false, text: `Someone else changed ${what} just now, so I left their change. Reload the page, look at it, then decide again.` };
  return { status: 500, ok: false, text: `${what[0]!.toUpperCase()}${what.slice(1)} was not saved. Nothing else was done. Try again; if it fails twice, tell Connor.` };
}
