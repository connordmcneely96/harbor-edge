/**
 * Each Space has its own context (runway 20, part 1).
 *
 * Pure code: no network, no model, no clock (the caller passes the time in). Nothing in Harbor calls it yet.
 * The book is plain JSON, so a restart in the middle loses nothing: every function returns a new book and
 * never changes the one it was given.
 *
 * Space ids are compared exactly, character for character. "Team", "team" and "team" with a zero-width
 * character inside are three different Spaces and never share a note.
 *
 * Three answers are never mixed: `unreadable` (the input could not be read), `not_on_record` (no such
 * Space or note), `not_yours` (it exists, the reader may not see it). A Space with no notes is `ok` with an empty list.
 */

export type WhoKind = "person" | "agent";
export interface Who { id: string; kind: WhoKind }
export interface SpaceInfo { id: string; private: boolean; members: string[] }
export interface Note { id: string; spaceId: string; who: Who; text: string; at: number; private: boolean; seq: number }
export interface Book { spaces: SpaceInfo[]; notes: Note[]; next: number }

export const MIN_LEAK_WORDS = 8;
const MAX_ID = 200;
const MAX_TEXT = 20_000;

export const newBook = (): Book => ({ spaces: [], notes: [], next: 1 });

/** Characters nobody can see: controls, format marks (zero-width, bidi), all separators, and the blank Hangul fillers. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Z}ᅟᅠㅤﾠ]/gu;
const hasUnseen = (s: string): boolean => /[\p{Cc}\p{Cf}\p{Z}ᅟᅠㅤﾠ]/u.test(s);

const KEY_SHAPES: RegExp[] = [
  /\b(?:gh[pousr]_|github_pat_|sk-|xai-|AIza|xox[abprs]-|rbk_|AKIA)[A-Za-z0-9_-]{8,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\b(?:api[_ -]?key|secret|token|passw(?:or)?d|passwd)\b\s*[:=]\s*\S{6,}/i,
  /\b[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_-])/,
];
/** True when the text looks like a key, also when unseen characters are hidden inside it. */
export const looksLikeKey = (text: string): boolean => {
  const plain = text.normalize("NFKC");
  const joined = plain.replace(/[\p{Cf}\u115F\u1160\u3164\uFFA0]/gu, "");
  return KEY_SHAPES.some((r) => r.test(plain) || r.test(joined));
};

const isWho = (w: unknown): w is Who => {
  const x = w as Who;
  return !!x && typeof x === "object" && typeof x.id === "string" && x.id.length > 0 && x.id.length <= MAX_ID &&
    !hasUnseen(x.id) && (x.kind === "person" || x.kind === "agent");
};
const goodId = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= MAX_ID && !hasUnseen(s);
const sameWho = (a: Who, b: Who): boolean => a.id === b.id && a.kind === b.kind;
const findSpace = (book: Book, id: string): SpaceInfo | undefined => book.spaces.find((s) => s.id === id);
const mayRead = (sp: SpaceInfo, who: Who): boolean => !sp.private || sp.members.some((m) => m === who.id);
const isBook = (b: unknown): b is Book => {
  const x = b as Book;
  return !!x && typeof x === "object" && Array.isArray(x.spaces) && Array.isArray(x.notes) && Number.isInteger(x.next) && x.next >= 1;
};

export type Refused = { ok: false; status: "unreadable" | "not_on_record" | "not_yours"; reason: string };
const no = (status: Refused["status"], reason: string): Refused => ({ ok: false, status, reason });

/** Put a Space on record. A private Space is read only by its members. An id with unseen characters is refused. */
export function addSpace(book: Book, space: { id: string; private: boolean; members?: string[] }): { ok: true; book: Book } | Refused {
  if (!isBook(book)) return no("unreadable", "the book could not be read");
  if (!goodId(space?.id)) return no("unreadable", "the Space id is empty, too long or has unseen characters");
  if (typeof space.private !== "boolean") return no("unreadable", "private must be true or false");
  const members = space.members ?? [];
  if (!Array.isArray(members) || !members.every(goodId)) return no("unreadable", "members must be ids");
  if (findSpace(book, space.id)) return no("unreadable", "that Space is already on record");
  return { ok: true, book: { ...book, spaces: [...book.spaces, { id: space.id, private: space.private, members: [...new Set(members)] }] } };
}

export interface NoteIn { spaceId: string; who: Who; text: string; at: number; private: boolean }

/** Add a note. Refuses empty text, no Space, an unknown Space, a non-member of a private Space, and anything that looks like a key. */
export function addNote(book: Book, note: NoteIn): { ok: true; book: Book; note: Note } | Refused {
  if (!isBook(book)) return no("unreadable", "the book could not be read");
  if (!note || typeof note !== "object") return no("unreadable", "no note given");
  if (typeof note.spaceId !== "string" || note.spaceId.length === 0) return no("unreadable", "no Space");
  if (!isWho(note.who)) return no("unreadable", "no writer");
  if (typeof note.text !== "string") return no("unreadable", "the text could not be read");
  if (typeof note.private !== "boolean") return no("unreadable", "private must be true or false");
  if (typeof note.at !== "number" || !Number.isFinite(note.at) || note.at < 0) return no("unreadable", "the time could not be read");
  if (note.text.replace(UNSEEN, "").length === 0) return no("unreadable", "the text is empty");
  if (note.text.length > MAX_TEXT) return no("unreadable", "the text is too long");
  const sp = findSpace(book, note.spaceId);
  if (!sp) return no("not_on_record", "no such Space");
  if (!mayRead(sp, note.who)) return no("not_yours", "not a member of this private Space");
  if (looksLikeKey(note.text)) return no("unreadable", "looks like a key or password; not kept");
  const seq = book.next;
  const kept: Note = { id: "n" + seq, spaceId: sp.id, who: { id: note.who.id, kind: note.who.kind }, text: note.text.trim(), at: note.at, private: note.private, seq };
  return { ok: true, book: { ...book, notes: [...book.notes, kept], next: seq + 1 }, note: kept };
}

export type ContextOut =
  | { status: "ok"; notes: Note[]; leftOut: number; chars: number }
  | { status: "unreadable" | "not_on_record" | "not_yours"; reason: string };

const size = (t: string): number => Array.from(t).length;

/**
 * The notes of one Space for one reader, newest first, cut to `limit` characters at a whole note.
 * A note that does not fit stops the list (older, shorter notes do not jump the queue). `leftOut` counts what the reader could see but was cut.
 * A private note is shown only to its writer. A private Space is shown only to its members.
 */
export function contextFor(book: Book, spaceId: string, reader: Who, limit: number): ContextOut {
  if (!isBook(book)) return no("unreadable", "the book could not be read");
  if (typeof spaceId !== "string" || spaceId.length === 0) return no("unreadable", "no Space");
  if (!isWho(reader)) return no("unreadable", "no reader");
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0) return no("unreadable", "the limit must be a whole number, 0 or more");
  const sp = findSpace(book, spaceId);
  if (!sp) return no("not_on_record", "no such Space");
  if (!mayRead(sp, reader)) return no("not_yours", "not yours");
  const seen = book.notes
    .filter((n) => n.spaceId === sp.id && (!n.private || sameWho(n.who, reader)))
    .sort((a, b) => b.at - a.at || b.seq - a.seq);
  const out: Note[] = [];
  let chars = 0;
  for (const n of seen) {
    const c = size(n.text);
    if (chars + c > limit) break;
    chars += c;
    out.push({ ...n, who: { ...n.who } });
  }
  return { status: "ok", notes: out, leftOut: seen.length - out.length, chars };
}

export type ForgetOut = { status: "removed"; book: Book } | { status: "unreadable" | "not_on_record" | "not_yours"; reason: string };

/** The writer or a person may remove a note; an agent may not remove a person's note. A note in another Space is "not on record". */
export function forget(book: Book, spaceId: string, noteId: string, who: Who): ForgetOut {
  if (!isBook(book)) return no("unreadable", "the book could not be read");
  if (typeof spaceId !== "string" || spaceId.length === 0 || typeof noteId !== "string" || noteId.length === 0) return no("unreadable", "no Space or note");
  if (!isWho(who)) return no("unreadable", "no one named");
  const sp = findSpace(book, spaceId);
  if (!sp) return no("not_on_record", "no such Space");
  if (!mayRead(sp, who)) return no("not_yours", "not yours");
  const n = book.notes.find((x) => x.id === noteId && x.spaceId === sp.id);
  if (!n) return no("not_on_record", "no such note");
  if (!(sameWho(n.who, who) || who.kind === "person")) return no("not_yours", "an agent may not remove a person's note");
  return { status: "removed", book: { ...book, notes: book.notes.filter((x) => x !== n) } };
}

export interface Leak { noteId: string; spaceId: string; words: number; at: number }
export type LeakOut = { status: "ok"; leaks: Leak[] } | { status: "unreadable" | "not_on_record" | "not_yours"; reason: string };

const words = (s: string): string[] => s.normalize("NFKC").replace(UNSEEN, " ").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Names every run of eight or more words in `answer` that is also in a private note of another Space
 * (a note marked private, or any note of a private Space). Returns where, never the words.
 * Not checked: reworded text, translations, look-alike letters from another alphabet.
 */
export function leakCheck(answer: string, book: Book, spaceId: string): LeakOut {
  if (!isBook(book)) return no("unreadable", "the book could not be read");
  if (typeof answer !== "string") return no("unreadable", "the answer could not be read");
  if (typeof spaceId !== "string" || spaceId.length === 0) return no("unreadable", "no Space");
  if (!findSpace(book, spaceId)) return no("not_on_record", "no such Space");
  const a = words(answer);
  const leaks: Leak[] = [];
  if (a.length < MIN_LEAK_WORDS) return { status: "ok", leaks };
  for (const n of book.notes) {
    if (n.spaceId === spaceId) continue;
    const sp = findSpace(book, n.spaceId);
    if (!n.private && !sp?.private) continue;
    const w = words(n.text);
    if (w.length < MIN_LEAK_WORDS) continue;
    const grams = new Set<string>();
    for (let i = 0; i + MIN_LEAK_WORDS <= w.length; i++) grams.add(w.slice(i, i + MIN_LEAK_WORDS).join("\u0001"));
    let i = 0;
    while (i + MIN_LEAK_WORDS <= a.length) {
      if (!grams.has(a.slice(i, i + MIN_LEAK_WORDS).join("\u0001"))) { i++; continue; }
      let end = i + MIN_LEAK_WORDS;
      while (end < a.length && grams.has(a.slice(end - MIN_LEAK_WORDS + 1, end + 1).join("\u0001"))) end++;
      leaks.push({ noteId: n.id, spaceId: n.spaceId, words: end - i, at: i });
      i = end;
    }
  }
  return { status: "ok", leaks };
}
