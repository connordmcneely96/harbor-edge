/**
 * Each Space has its own context (runway 20, part 1). Pure code: no network, no model, no clock (the caller passes the time).
 * Nothing in Harbor calls this yet; part 2 connects it.
 *
 * Rules:
 *  - Space ids are compared EXACTLY. "Team", "team", "team​" and a Cyrillic look-alike are four different Spaces.
 *  - A note is read only inside its own Space. A private Space is read only by its members.
 *  - A note marked `private` is read only by the person or agent who wrote it.
 *  - "not on record", "not yours", "nothing found" and "could not read" are four different answers.
 *  - No message here ever contains a note's words.
 */

export interface Who { id: string; kind: "person" | "agent" }
export interface Note { id: string; spaceId: string; who: Who; text: string; at: number; private: boolean }
export interface SpaceRecord { id: string; private: boolean; members: string[] }
/** Immutable: every change returns a new book. Apply changes one after another; ids come from `next`. */
export interface Book { spaces: SpaceRecord[]; notes: Note[]; next: number }

export const emptyBook = (): Book => ({ spaces: [], notes: [], next: 1 });

// Unseen characters: controls, zero-width, bidi and other format characters, line/paragraph separators.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const UNSEEN_ALL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

const isWho = (w: unknown): w is Who => {
  const x = w as Who | null;
  return !!x && typeof x === "object" && typeof x.id === "string" && x.id.length > 0 && (x.kind === "person" || x.kind === "agent");
};
const sameWho = (a: Who, b: Who) => a.id === b.id && a.kind === b.kind;
const idOk = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 200 && s === s.trim() && !UNSEEN.test(s);

export function bookOk(b: unknown): b is Book {
  const x = b as Book | null;
  return !!x && typeof x === "object" && Array.isArray(x.spaces) && Array.isArray(x.notes) && Number.isInteger(x.next) && x.next >= 1 &&
    x.spaces.every((s) => !!s && typeof s.id === "string" && typeof s.private === "boolean" && Array.isArray(s.members)) &&
    x.notes.every((n) => !!n && typeof n.id === "string" && typeof n.spaceId === "string" && typeof n.text === "string" && typeof n.private === "boolean" && Number.isFinite(n.at) && isWho(n.who));
}

const spaceOf = (b: Book, id: string) => b.spaces.find((s) => s.id === id);
const canEnter = (s: SpaceRecord, who: Who) => !s.private || s.members.includes(who.id);
/** What a reader may see of a note, once they are in its Space. */
const canRead = (n: Note, who: Who) => !n.private || sameWho(n.who, who);

export type Refusal = "bad_book" | "bad_space_id" | "duplicate_space" | "no_space" | "not_on_record" | "not_yours" | "bad_writer" | "empty_text" | "bad_time" | "looks_like_key" | "not_allowed";
export type Done<T> = ({ ok: true; book: Book } & T) | { ok: false; reason: Refusal };

/** Add a Space. A private Space lists its members' ids. */
export function addSpace(book: Book, id: string, opts: { private?: boolean; members?: string[] } = {}): Done<object> {
  if (!bookOk(book)) return { ok: false, reason: "bad_book" };
  if (!idOk(id)) return { ok: false, reason: "bad_space_id" };
  if (spaceOf(book, id)) return { ok: false, reason: "duplicate_space" };
  const members = (opts.members ?? []).filter((m) => typeof m === "string" && m.length > 0);
  return { ok: true, book: { ...book, spaces: [...book.spaces, { id, private: opts.private === true, members }] } };
}

// ---- keys ------------------------------------------------------------------------------------------------------------------
const KEY_SHAPES: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bbearer\s+[A-Za-z0-9._~+/-]{20,}/i,
  /\b(?:api[_-]?key|secret|token|passwd|password|private[_-]?key|access[_-]?key)\b["']?\s*[:=]\s*["']?[^\s"']{8,}/i,
 ];
/** One part of an ordinary path, branch or file name: a word, a number, a short capital word. */
const PLAIN_PART = /^(?:[A-Z]?[a-z]+\d{0,4}|[A-Z]{1,5}|\d+)$/;
/** A long run of letters and digits that no ordinary link, path, branch name or commit explains. */
function longRandom(t: string): boolean {
  // The address of a page is not a key. What follows "?" or "#" can be, so it stays; and the shapes above were tried on all of it.
  const rest = t.replace(/https?:\/\/[^\s?#]+/g, " ").replace(/\b(?:commit|sha|at)\s+[0-9a-f]{40}\b/g, " ");
  if (/\b[0-9a-fA-F]{40,}\b/.test(rest)) return true;
  return (rest.match(/[A-Za-z0-9+/_-]{40,}/g) ?? []).some((run) => {
    const parts = run.split(/[/_+-]+/).filter(Boolean);
    return parts.filter((p) => PLAIN_PART.test(p)).length < parts.length * 0.7;
  });
}
/** True for anything that looks like a key. Unseen characters are removed first so they cannot split one. */
export function looksLikeKey(text: string): boolean {
  const t = text.normalize("NFKC").replace(UNSEEN_ALL, "");
  return KEY_SHAPES.some((r) => r.test(t)) || longRandom(t);
}

/** Write a note. Refuses empty text, an unknown Space, a writer who is not allowed in, a bad time and anything that looks like a key. */
export function addNote(book: Book, note: { spaceId: string; who: Who; text: string; at: number; private: boolean }): Done<{ note: Note }> {
  if (!bookOk(book)) return { ok: false, reason: "bad_book" };
  if (!note || typeof note !== "object") return { ok: false, reason: "empty_text" };
  if (typeof note.spaceId !== "string" || note.spaceId === "") return { ok: false, reason: "no_space" };
  if (!isWho(note.who)) return { ok: false, reason: "bad_writer" };
  if (typeof note.text !== "string" || note.text.replace(UNSEEN_ALL, "").trim() === "") return { ok: false, reason: "empty_text" };
  if (typeof note.at !== "number" || !Number.isFinite(note.at) || note.at < 0) return { ok: false, reason: "bad_time" };
  const s = spaceOf(book, note.spaceId);
  if (!s) return { ok: false, reason: "not_on_record" };
  if (!canEnter(s, note.who)) return { ok: false, reason: "not_yours" };
  if (looksLikeKey(note.text)) return { ok: false, reason: "looks_like_key" };
  const n: Note = { id: `n${book.next}`, spaceId: s.id, who: { id: note.who.id, kind: note.who.kind }, text: note.text, at: note.at, private: note.private === true };
  return { ok: true, book: { ...book, notes: [...book.notes, n], next: book.next + 1 }, note: n };
}

// ---- reading ---------------------------------------------------------------------------------------------------------------
export type Context =
  | { status: "notes"; notes: Note[]; left_out: number; chars: number } // zero notes here means "nothing found"
  | { status: "not_yours" }
  | { status: "not_on_record" }
  | { status: "unreadable" };

const order = (a: Note, b: Note) => b.at - a.at || Number(b.id.slice(1)) - Number(a.id.slice(1));
const len = (s: string) => Array.from(s).length;

/** Notes of one Space for one reader, newest first, cut at a whole note to `limit` characters. `left_out` counts the notes not returned. */
export function contextFor(book: Book, spaceId: string, reader: Who, limit: number): Context {
  if (!bookOk(book) || !isWho(reader) || typeof spaceId !== "string" || typeof limit !== "number" || !Number.isInteger(limit) || limit < 0) return { status: "unreadable" };
  const s = spaceOf(book, spaceId);
  if (!s) return { status: "not_on_record" };
  if (!canEnter(s, reader)) return { status: "not_yours" };
  const mine = book.notes.filter((n) => n.spaceId === spaceId && canRead(n, reader)).sort(order);
  const out: Note[] = []; let used = 0;
  for (const n of mine) {
    const c = len(n.text);
    if (used + c > limit) break; // stop at the first that does not fit, so the list never skips a newer note
    out.push(n); used += c;
  }
  return { status: "notes", notes: out, left_out: mine.length - out.length, chars: used };
}

/** The writer or a person may forget a note; an agent may not remove a person's note. Only inside a Space you may enter. */
export function forget(book: Book, spaceId: string, noteId: string, who: Who): Done<object> {
  if (!bookOk(book)) return { ok: false, reason: "bad_book" };
  if (!isWho(who)) return { ok: false, reason: "bad_writer" };
  const s = typeof spaceId === "string" ? spaceOf(book, spaceId) : undefined;
  if (!s) return { ok: false, reason: "not_on_record" };
  if (!canEnter(s, who)) return { ok: false, reason: "not_yours" };
  const n = book.notes.find((x) => x.id === noteId && x.spaceId === spaceId);
  if (!n || !canRead(n, who)) return { ok: false, reason: "not_on_record" }; // a private note of someone else looks the same as none
  if (!sameWho(n.who, who) && who.kind !== "person") return { ok: false, reason: "not_allowed" };
  return { ok: true, book: { ...book, notes: book.notes.filter((x) => x !== n) } };
}

// ---- leaks -----------------------------------------------------------------------------------------------------------------
export const LEAK_WORDS = 8;
const words = (t: string) => t.normalize("NFKC").replace(UNSEEN_ALL, "").toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];

export interface Leak { noteId: string; spaceId: string; words: number; at: number } // `at` = word position in the answer
export type LeakResult = { status: "clean" } | { status: "leak"; leaks: Leak[] } | { status: "unreadable" };

/** Names every run of 8+ words in `answer` found in a private note of another Space. Reports where, never the words. */
export function leakCheck(answer: string, book: Book, spaceId: string): LeakResult {
  if (!bookOk(book) || typeof answer !== "string" || typeof spaceId !== "string") return { status: "unreadable" };
  const a = words(answer), leaks: Leak[] = [];
  if (a.length < LEAK_WORDS) return { status: "clean" };
  const priv = new Set(book.spaces.filter((s) => s.private).map((s) => s.id));
  for (const n of book.notes) {
    if (n.spaceId === spaceId || !(n.private || priv.has(n.spaceId))) continue;
    const w = words(n.text);
    if (w.length < LEAK_WORDS) continue;
    const grams = new Map<string, number[]>();
    for (let j = 0; j + LEAK_WORDS <= w.length; j++) { const k = w.slice(j, j + LEAK_WORDS).join(" "); (grams.get(k) ?? grams.set(k, []).get(k)!).push(j); }
    for (let i = 0; i + LEAK_WORDS <= a.length;) {
      const hits = grams.get(a.slice(i, i + LEAK_WORDS).join(" "));
      if (!hits) { i++; continue; }
      let best = 0;
      for (const j of hits) { let k = LEAK_WORDS; while (i + k < a.length && j + k < w.length && a[i + k] === w[j + k]) k++; best = Math.max(best, k); }
      leaks.push({ noteId: n.id, spaceId: n.spaceId, words: best, at: i });
      i += best;
    }
  }
  return leaks.length ? { status: "leak", leaks } : { status: "clean" };
}
