// Five questions a week on what we saved (runway 26, part 1, #491).
// Pure code: no network, no model, no storage, no clock read. The caller passes `now`.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;
export const DEFAULT_WEEK_SIZE = 5;
export const MAX_PHONE_LINES = 14;

export interface SavedNote {
  id: string;
  /** What the note is. */
  what?: string;
  title?: string;
  /** What it is for. */
  whatFor?: string;
  purpose?: string;
  /** Key fact to remember. */
  keyFact?: string;
  fact?: string;
  /** Link back to the note. */
  link?: string;
  url?: string;
  /** Private notes are only shown to their own reader. */
  private?: boolean;
  owner?: string;
  reader?: string;
  /** Soft-deleted notes are dropped and counted. */
  deleted?: boolean;
  deletedAt?: number | null;
}

export type GradeResult = "right" | "wrong" | "can't tell";

export interface NoteHistoryEntry {
  lastAskedAt?: number | null;
  lastAskedWeek?: number | null;
  lastResult?: GradeResult | null;
  /** Consecutive "right" answers (0 -> next 2w, 1 -> next 4w, 2+ -> next 8w). */
  rightStreak?: number;
  dueAt?: number | null;
  attempts?: number;
}

export interface QuizHistory {
  entries?: Record<string, NoteHistoryEntry>;
  /** Cached picks keyed by `${readerKey}:${weekId}` so asking twice in one week returns the same five. */
  weeklyPicks?: Record<string, string[]>;
}

export interface QuizQuestion {
  noteId: string;
  prompt: string;
  answer: string;
  link: string;
  keywords: string[];
}

export interface PickResult {
  status: "ok" | "nothing found" | "not on record" | "could not read";
  weekId: number | null;
  notes: SavedNote[];
  deletedCount: number;
  skippedPrivateCount: number;
  skippedRecentCount: number;
  history: QuizHistory;
}

export interface GradeOutput {
  status: "ok" | "could not read";
  result: GradeResult | null;
  answer: string | null;
  needsMark: boolean;
  matchedWords: string[];
  missingWords: string[];
}

export interface NextOutput {
  status: "ok" | "could not read";
  history: QuizHistory;
  dueAt: number | null;
  intervalWeeks: number | null;
  rightStreak: number;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "does", "for", "from",
  "had", "has", "have", "how", "in", "is", "it", "its", "of", "on", "or", "our", "that", "the",
  "their", "them", "then", "this", "to", "was", "we", "were", "what", "when", "where", "which",
  "who", "will", "with", "you", "your",
]);

const NEGATIONS = new Set(["not", "no", "never", "none", "without"]);

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function cleanText(v: unknown, maxLen = 240): string {
  if (typeof v !== "string") return "";
  return v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function noteIdOf(note: SavedNote): string {
  return cleanText(note.id, 120);
}

function isDeleted(note: SavedNote): boolean {
  return note.deleted === true || (typeof note.deletedAt === "number" && Number.isFinite(note.deletedAt));
}

function canReadNote(note: SavedNote, reader: string | null): boolean {
  if (note.private !== true) return true;
  if (!reader) return false;
  const owner = cleanText(note.owner ?? note.reader, 120).toLowerCase();
  if (!owner) return false;
  return owner === reader.toLowerCase();
}

/** Weeks start on Sunday 00:00 UTC (the epoch is a Thursday, so shift by three days): on Sunday, when the post says "ready", a new five really is. */
function weekBucket(now: number): number {
  return Math.floor((now - 3 * DAY_MS) / WEEK_MS);
}

function meaningfulWords(text: string): string[] {
  return [...new Set(
    cleanText(text, 1000)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => (w.length >= 2 || /\p{N}/u.test(w)) && !STOP_WORDS.has(w)),
  )];
}

function cloneHistory(history: QuizHistory | null | undefined): QuizHistory {
  // No prototype: a note called "__proto__" is an ordinary key, kept and counted like the rest.
  const entries: Record<string, NoteHistoryEntry> = Object.create(null);
  if (history?.entries && typeof history.entries === "object") {
    for (const [k, v] of Object.entries(history.entries)) {
      if (v && typeof v === "object") entries[k] = { ...v };
    }
  }
  const weeklyPicks: Record<string, string[]> = Object.create(null);
  if (history?.weeklyPicks && typeof history.weeklyPicks === "object") {
    for (const [k, v] of Object.entries(history.weeklyPicks)) {
      if (Array.isArray(v)) weeklyPicks[k] = v.filter((x): x is string => typeof x === "string");
    }
  }
  return { entries, weeklyPicks };
}

function entryFor(history: QuizHistory, noteId: string): NoteHistoryEntry | null {
  const entries = history.entries;
  if (!entries || !own(entries, noteId)) return null;
  const e = entries[noteId];
  return e && typeof e === "object" ? e : null;
}

/**
 * Pick up to five notes for the current week.
 * Order: never asked first, then answered wrong, then oldest asked.
 * A right answer is not asked two weeks in a row (a wrong one comes back in a week); asking twice in the same week returns the same set.
 */
export function pickNotes(
  notes: unknown,
  history: unknown,
  now: number,
  readerOrOpts?: string | { reader?: string; limit?: number },
): PickResult {
  if (!Array.isArray(notes) || typeof now !== "number" || !Number.isFinite(now)) {
    return {
      status: "could not read",
      weekId: null,
      notes: [],
      deletedCount: 0,
      skippedPrivateCount: 0,
      skippedRecentCount: 0,
      history: { entries: {}, weeklyPicks: {} },
    };
  }

  const readerRaw = typeof readerOrOpts === "string"
    ? readerOrOpts
    : readerOrOpts && typeof readerOrOpts === "object"
      ? readerOrOpts.reader
      : undefined;
  const reader = cleanText(readerRaw, 120) || null;
  const limitRaw = readerOrOpts && typeof readerOrOpts === "object" && typeof readerOrOpts.limit === "number"
    ? readerOrOpts.limit
    : DEFAULT_WEEK_SIZE;
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : DEFAULT_WEEK_SIZE;

  const nextHistory = cloneHistory(
    history && typeof history === "object" && !Array.isArray(history) ? (history as QuizHistory) : undefined,
  );
  const weekId = weekBucket(now);

  if (notes.length === 0) {
    return {
      status: "nothing found",
      weekId,
      notes: [],
      deletedCount: 0,
      skippedPrivateCount: 0,
      skippedRecentCount: 0,
      history: nextHistory,
    };
  }

  let deletedCount = 0;
  let skippedPrivateCount = 0;
  let skippedRecentCount = 0;
  const liveById = new Map<string, SavedNote>();
  const eligible: SavedNote[] = [];
  for (const raw of notes) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const note = raw as SavedNote;
    const id = noteIdOf(note);
    if (!id) continue;
    if (isDeleted(note)) {
      deletedCount++;
      continue;
    }
    if (!canReadNote(note, reader)) {
      skippedPrivateCount++;
      continue;
    }
    if (!liveById.has(id)) {
      liveById.set(id, note);
      eligible.push(note);
    }
  }

  if (eligible.length === 0) {
    return {
      status: "nothing found",
      weekId,
      notes: [],
      deletedCount,
      skippedPrivateCount,
      skippedRecentCount,
      history: nextHistory,
    };
  }

  const pickKey = `${reader ? reader.toLowerCase() : "__shared__"}:${weekId}`;
  const existingPick = nextHistory.weeklyPicks && own(nextHistory.weeklyPicks, pickKey)
    ? nextHistory.weeklyPicks[pickKey]
    : null;
  if (existingPick && existingPick.length > 0) {
    const pinned: SavedNote[] = [];
    for (const id of existingPick) {
      const found = liveById.get(id);
      if (found) pinned.push(found);
    }
    return {
      status: pinned.length > 0 ? "ok" : "nothing found",
      weekId,
      notes: pinned.slice(0, limit),
      deletedCount,
      skippedPrivateCount,
      skippedRecentCount,
      history: nextHistory,
    };
  }

  const candidates: SavedNote[] = [];
  for (const note of eligible) {
    const id = noteIdOf(note);
    const e = entryFor(nextHistory, id);
    const lastWeek = typeof e?.lastAskedWeek === "number" && Number.isFinite(e.lastAskedWeek)
      ? e.lastAskedWeek
      : typeof e?.lastAskedAt === "number" && Number.isFinite(e.lastAskedAt)
        ? weekBucket(e.lastAskedAt)
        : null;
    // A wrong answer comes back in a week (its own date decides below); only a right one is never asked two weeks running.
    if (lastWeek !== null && lastWeek === weekId - 1 && e?.lastResult !== "wrong") {
      skippedRecentCount++;
      continue;
    }
    // A right answer earns its rest: not before its date. An hour's slack, so a quiz sent at the same time each week is not "early".
    if (typeof e?.dueAt === "number" && Number.isFinite(e.dueAt) && e.dueAt > now + DAY_MS / 24) {
      skippedRecentCount++;
      continue;
    }
    candidates.push(note);
  }

  candidates.sort((a, b) => {
    const ea = entryFor(nextHistory, noteIdOf(a));
    const eb = entryFor(nextHistory, noteIdOf(b));
    const neverA = !ea || ea.lastAskedAt == null;
    const neverB = !eb || eb.lastAskedAt == null;
    if (neverA !== neverB) return neverA ? -1 : 1;
    if (neverA && neverB) return noteIdOf(a).localeCompare(noteIdOf(b));
    const wrongA = ea?.lastResult === "wrong";
    const wrongB = eb?.lastResult === "wrong";
    if (wrongA !== wrongB) return wrongA ? -1 : 1;
    const timeA = typeof ea?.lastAskedAt === "number" ? ea.lastAskedAt : 0;
    const timeB = typeof eb?.lastAskedAt === "number" ? eb.lastAskedAt : 0;
    if (timeA !== timeB) return timeA - timeB;
    return noteIdOf(a).localeCompare(noteIdOf(b));
  });

  const chosen = candidates.slice(0, limit);
  nextHistory.weeklyPicks = nextHistory.weeklyPicks ?? {};
  nextHistory.weeklyPicks[pickKey] = chosen.map(noteIdOf);

  return {
    status: chosen.length > 0 ? "ok" : "nothing found",
    weekId,
    notes: chosen,
    deletedCount,
    skippedPrivateCount,
    skippedRecentCount,
    history: nextHistory,
  };
}

/**
 * Build one question strictly from the note's own fields.
 * Returns null if the note does not have enough content to form a question and answer.
 */
export function makeQuestion(note: SavedNote | null | undefined): QuizQuestion | null {
  if (!note || typeof note !== "object" || isDeleted(note)) return null;
  const noteId = noteIdOf(note);
  const what = cleanText(note.what ?? note.title, 140);
  const whatFor = cleanText(note.whatFor ?? note.purpose, 180);
  const keyFact = cleanText(note.keyFact ?? note.fact, 200);
  const link = cleanText(note.link ?? note.url, 300);
  if (!noteId || !what) return null;
  const answer = keyFact || whatFor;
  if (!answer) return null;
  const keywords = meaningfulWords(answer);
  if (keywords.length === 0) return null;
  const prompt = keyFact ? `What is the key fact in "${what}"?` : `What is "${what}" for?`;
  return { noteId, prompt, answer, link: link || "not on record", keywords };
}

/** Helper to turn picked notes into questions while counting skipped incomplete notes. */
export function buildQuestions(notes: SavedNote[]): { questions: QuizQuestion[]; skippedCount: number } {
  const questions: QuizQuestion[] = [];
  let skippedCount = 0;
  for (const n of notes) {
    const q = makeQuestion(n);
    if (q) questions.push(q);
    else skippedCount++;
  }
  return { questions, skippedCount };
}

/**
 * Grade an answer using the meaningful words from the note's own answer.
 * Empty answers are always "wrong", never "can't tell".
 */
export function grade(answer: unknown, question: QuizQuestion | null | undefined): GradeOutput {
  if (!question || typeof question !== "object" || !Array.isArray(question.keywords) || question.keywords.length === 0) {
    return { status: "could not read", result: null, answer: null, needsMark: false, matchedWords: [], missingWords: [] };
  }
  const expected = cleanText(question.answer, 400);
  if (typeof answer !== "string" || !answer.trim()) {
    return {
      status: "ok",
      result: "wrong",
      answer: expected,
      needsMark: false,
      matchedWords: [],
      missingWords: [...question.keywords],
    };
  }
  const given = new Set(meaningfulWords(answer));
  const matchedWords = question.keywords.filter((w) => given.has(w));
  const missingWords = question.keywords.filter((w) => !given.has(w));
  const ratio = matchedWords.length / question.keywords.length;
  // A wrong number or a lost "not" turns a fact around, however many other words match: a person looks.
  const turned = missingWords.some((w) => /\p{N}/u.test(w) || NEGATIONS.has(w)) || [...given].some((w) => NEGATIONS.has(w) && !question.keywords.includes(w));
  if (turned && matchedWords.length > 0) return { status: "ok", result: "can't tell", answer: expected, needsMark: true, matchedWords, missingWords };
  if (ratio >= 0.7 || (question.keywords.length <= 2 && matchedWords.length === question.keywords.length)) {
    return { status: "ok", result: "right", answer: expected, needsMark: false, matchedWords, missingWords };
  }
  if (matchedWords.length === 0) {
    return { status: "ok", result: "wrong", answer: expected, needsMark: false, matchedWords, missingWords };
  }
  return { status: "ok", result: "can't tell", answer: expected, needsMark: true, matchedWords, missingWords };
}

/** Format questions for a phone screen: at most 14 lines total. */
export function weekText(questions: QuizQuestion[]): string {
  if (!Array.isArray(questions) || questions.length === 0) {
    return "nothing found: no questions this week (fewer than 5 notes available).";
  }
  const header = questions.length < DEFAULT_WEEK_SIZE
    ? `This week: ${questions.length} question${questions.length === 1 ? "" : "s"} (fewer than 5 notes available)`
    : `This week: ${DEFAULT_WEEK_SIZE} questions`;
  const lines: string[] = [header];
  const shown = questions.slice(0, DEFAULT_WEEK_SIZE);
  for (let i = 0; i < shown.length; i++) {
    const q = shown[i]!;
    lines.push(`${i + 1}. ${cleanText(q.prompt, 120)}`);
    const linkText = q.link && q.link !== "not on record" ? cleanText(q.link, 120) : "not on record";
    lines.push(`   Note: ${linkText}`);
  }
  lines.push("Reply with answers or say mark to grade can't tell.");
  return lines.slice(0, MAX_PHONE_LINES).join("\n");
}

/**
 * Compute when a note comes back next:
 * - wrong: 1 week
 * - right: 2 weeks, then 4 weeks, then 8 weeks (capped at 8)
 * - can't tell: 1 week without changing rightStreak
 */
export function next(
  history: unknown,
  note: SavedNote | string | null | undefined,
  result: GradeResult,
  now: number,
): NextOutput {
  const unread: NextOutput = {
    status: "could not read",
    history: { entries: {}, weeklyPicks: {} },
    dueAt: null,
    intervalWeeks: null,
    rightStreak: 0,
  };
  if (typeof now !== "number" || !Number.isFinite(now)) return unread;
  const noteId = typeof note === "string"
    ? cleanText(note, 120)
    : note && typeof note === "object"
      ? noteIdOf(note)
      : "";
  if (!noteId || (result !== "right" && result !== "wrong" && result !== "can't tell")) return unread;

  const nextHistory = cloneHistory(
    history && typeof history === "object" && !Array.isArray(history) ? (history as QuizHistory) : undefined,
  );
  nextHistory.entries = nextHistory.entries ?? {};
  const prev = entryFor(nextHistory, noteId);
  const prevStreak = typeof prev?.rightStreak === "number" && Number.isInteger(prev.rightStreak) && prev.rightStreak >= 0
    ? prev.rightStreak
    : 0;

  let intervalWeeks = 1;
  let rightStreak = prevStreak;
  if (result === "wrong") {
    intervalWeeks = 1;
    rightStreak = 0;
  } else if (result === "right") {
    const schedule = [2, 4, 8];
    intervalWeeks = schedule[Math.min(prevStreak, schedule.length - 1)]!;
    rightStreak = prevStreak + 1;
  }

  const dueAt = now + intervalWeeks * WEEK_MS;
  nextHistory.entries[noteId] = {
    lastAskedAt: now,
    lastAskedWeek: weekBucket(now),
    lastResult: result,
    rightStreak,
    dueAt,
    attempts: (typeof prev?.attempts === "number" ? prev.attempts : 0) + 1,
  };
  return { status: "ok", history: nextHistory, dueAt, intervalWeeks, rightStreak };
}

// ── Part 2 (runway 26, #616): the quiz itself. Storage, rows and the post come in as arguments; nothing here reads a clock. ──

export interface QuizStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}
/** The columns of an `items` row that a note is made from. */
export interface ItemRow {
  id?: unknown; url?: unknown; title?: unknown; card?: unknown; status?: unknown; origin_space?: unknown;
}
export interface QuizWho { id: string; agent: boolean; admin: boolean; spaceId: string; spacePrivate: boolean | null }
export interface QuizDeps {
  store: QuizStore;
  /** The saved cards; null = could not read them (never the same as none). */
  rows(): Promise<ItemRow[] | null>;
  now: number;
}
export type QuizOp =
  | { op: "start" }
  | { op: "answer"; text: string }
  | { op: "mark"; result: "right" | "wrong" }
  | { op: "weekly"; on: boolean | null };

interface Session { week: number; ids: string[]; idx: number; right: number; wrong: number; dropped: number; skipped: number; pending: string | null; lastEvent: string | null; lastReply: string | null }

/** `quiz`, `answer <words>`, `mark right|wrong`, `quiz weekly on|off` (the agent's own name already removed). Pinned parsing, never a model. */
export function quizCommand(body: string): QuizOp | null {
  const t = String(body ?? "").replace(/`/g, " ").replace(/\s+/g, " ").trim();
  if (/^quiz[.!?]?$/i.test(t)) return { op: "start" };
  const w = t.match(/^quiz weekly(?: (on|off))?[.!?]?$/i);
  if (w) return { op: "weekly", on: w[1] ? w[1]!.toLowerCase() === "on" : null };
  const a = t.match(/^answer(?:[:\s]\s*(.*))?$/i);
  if (a) return { op: "answer", text: a[1] ?? "" };
  if (/^(?:i )?can'?t tell[.!?]?$/i.test(t)) return { op: "answer", text: "can't tell" };
  const m = t.match(/^mark (right|wrong)[.!?]?$/i);
  return m ? { op: "mark", result: m[1]!.toLowerCase() as "right" | "wrong" } : null;
}

const locks = new Map<string, Promise<unknown>>();
/** One person's events run one after the other; two people never wait for each other. */
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

const histKey = (id: string) => `quiz:hist:${id}`;
const sessKey = (id: string) => `quiz:sess:${id}`;
const parse = <T>(v: unknown): T | null => {
  if (typeof v !== "string") return null;
  try { const o = JSON.parse(v); return o && typeof o === "object" ? (o as T) : null; } catch { return null; }
};

/**
 * Notes from cards Harbor already read: a rule, a limit or a word's meaning (a card's insight), never its summary.
 * A card that is not enough is counted. A private card is a note only for the person asking from its own private Space.
 */
export function notesFromRows(rows: ItemRow[], who: QuizWho): { notes: SavedNote[]; unreadable: number } {
  const notes: SavedNote[] = [];
  let unreadable = 0;
  for (const r of rows) {
    const id = cleanText(r?.id, 120);
    if (!id) continue;
    const card = typeof r.card === "string" ? parse<{ title?: unknown; insights?: unknown }>(r.card) : r.card && typeof r.card === "object" ? (r.card as { title?: unknown; insights?: unknown }) : null;
    if (!card) { unreadable++; continue; }
    const facts = Array.isArray(card.insights) ? card.insights.map((x) => cleanText(x, 200)).filter((x) => meaningfulWords(x).length >= 3) : [];
    const origin = cleanText(r.origin_space, 120);
    const status = cleanText(r.status, 30).toLowerCase();
    const mine = !!origin && origin === who.spaceId && who.spacePrivate === true;
    notes.push({
      id, what: cleanText(card.title, 140) || cleanText(r.title, 140), keyFact: facts[0] ?? "", link: cleanText(r.url, 300),
      deleted: status === "deleted" || status === "dropped",
      ...(origin ? { private: true, owner: mine ? who.id : "" } : {}),
    });
  }
  return { notes, unreadable };
}

async function loadNotes(d: QuizDeps, who: QuizWho): Promise<{ notes: SavedNote[]; unreadable: number } | null> {
  const rows = await d.rows();
  return Array.isArray(rows) ? notesFromRows(rows, who) : null;
}

const show = (q: QuizQuestion, n: number, of: number) => `Question ${n} of ${of}: ${q.prompt}\nReply \`@LLD Agent answer <your words>\`, or \`@LLD Agent can't tell\`.`;

async function currentQuestion(d: QuizDeps, who: QuizWho, s: Session): Promise<{ q: QuizQuestion | null; note: SavedNote | null; unread?: true }> {
  const got = await loadNotes(d, who);
  if (!got) return { q: null, note: null, unread: true };
  const byId = new Map(got.notes.map((n) => [n.id, n]));
  while (s.idx < s.ids.length) {
    const n = byId.get(s.ids[s.idx]!);
    const q = n && !isDeleted(n) && canReadNote(n, who.id) ? makeQuestion(n) : null;
    if (q) return { q, note: n! };
    s.dropped++; s.idx++; // deleted (or gone) since it was picked: dropped and counted
  }
  return { q: null, note: null };
}

function finish(s: Session): string {
  const bits = [`That's the week: ${s.right} right, ${s.wrong} wrong.`];
  if (s.wrong) bits.push("What was wrong comes back in a week; what was right in two, then four, then eight.");
  if (s.dropped) bits.push(`${s.dropped} note${s.dropped === 1 ? " was" : "s were"} dropped: deleted, or private and not for this Space.`);
  return bits.join(" ");
}

/** One call per event. `eventId` (the invocation's id) makes a redelivered event answer once. Never throws: a failure is words. */
export async function runQuiz(d: QuizDeps, who: QuizWho, cmd: QuizOp, eventId = ""): Promise<string> {
  try {
    if (who.agent) return "The quiz is for people. An agent can't take it.";
    const id = cleanText(who.id, 120);
    if (!id) return "Could not tell who is asking, so no quiz was started.";
    if (cmd.op === "weekly") return await weekly(d, who, cmd.on);
    return await serial(id, () => step(d, who, id, cmd, eventId));
  } catch (err) {
    console.error(JSON.stringify({ msg: "quiz failed", error: String(err).slice(0, 200) }));
    return "Could not read or save the quiz just now. Nothing was changed; try again.";
  }
}

async function step(d: QuizDeps, who: QuizWho, id: string, cmd: QuizOp, eventId: string): Promise<string> {
  // Nothing kept yet is an empty record. Something kept that can't be read is not: starting over would wipe it.
  const kept = async <T>(k: string): Promise<T | null> => { const v = await d.store.get(k); if (v === undefined || v === null) return null; const o = parse<T>(v); if (!o) throw new Error(`${k.split(":")[1]} record can't be read`); return o; };
  const hist = (await kept<QuizHistory>(histKey(id))) ?? {};
  let s = await kept<Session>(sessKey(id));
  if (s && eventId && s.lastEvent === eventId && s.lastReply) return s.lastReply; // the same event twice (a restart): same answer, nothing counted twice
  const save = async (reply: string) => {
    if (s) { s.lastEvent = eventId || null; s.lastReply = reply; await d.store.put(sessKey(id), JSON.stringify(s)); }
    return reply;
  };
  const week = weekBucket(d.now);
  if (cmd.op === "start") {
    if (s && s.week === week && s.idx < s.ids.length) {
      const { q } = await currentQuestion(d, who, s);
      return await save(q ? `Still going (${s.idx} of ${s.ids.length} done).\n${show(q, s.idx + 1, s.ids.length)}` : finish(s));
    }
    if (s && s.week === week) return finish(s) + " Come back next week.";
    const got = await loadNotes(d, who);
    if (!got) return "Could not read the saved cards, so no quiz was started. This is not the same as having none.";
    const picked = pickNotes(got.notes, hist, d.now, { reader: id });
    if (picked.status === "could not read") return "Could not read the notes, so no quiz was started.";
    if (picked.status === "nothing found") return `Nothing found to ask about yet${picked.deletedCount ? ` (${picked.deletedCount} deleted)` : ""}${got.unreadable ? `; ${got.unreadable} card${got.unreadable === 1 ? "" : "s"} could not be read` : ""}. Save a few links and try again.`;
    const { questions, skippedCount } = buildQuestions(picked.notes);
    await d.store.put(histKey(id), JSON.stringify(picked.history)); // the five are kept: asking twice gives the same five
    if (!questions.length) return `Nothing to ask: ${skippedCount} note${skippedCount === 1 ? " has" : "s have"} too little in them for a question.`;
    s = { week, ids: questions.map((q) => q.noteId), idx: 0, right: 0, wrong: 0, dropped: 0, skipped: skippedCount, pending: null, lastEvent: null, lastReply: null };
    const lead = [`${questions.length} question${questions.length === 1 ? "" : "s"} this week.`];
    if (skippedCount) lead.push(`${skippedCount} note${skippedCount === 1 ? "" : "s"} skipped: not enough in ${skippedCount === 1 ? "it" : "them"} for a question.`);
    if (picked.deletedCount) lead.push(`${picked.deletedCount} deleted, dropped.`);
    if (picked.skippedPrivateCount) lead.push(`${picked.skippedPrivateCount} private, not yours to be asked here.`);
    return await save(`${lead.join(" ")}\n${show(questions[0]!, 1, questions.length)}`);
  }
  if (!s || s.week !== week || s.idx >= s.ids.length) return "No question is waiting. Say `@LLD Agent quiz` to start the week.";
  const { q, note, unread } = await currentQuestion(d, who, s);
  if (unread) return "Could not read the saved cards, so the question is still waiting. Try again.";
  if (!q || !note) return await save(finish(s)); // every note left was deleted: counted and dropped
  const link = q.link === "not on record" ? "Source: not on record." : `Source: ${q.link}`;
  const advance = async (result: GradeResult, head: string) => {
    const n = next(hist, note.id, result, d.now);
    if (n.status !== "ok") return "Could not record that answer, so it was not counted. Try again.";
    await d.store.put(histKey(id), JSON.stringify(n.history));
    if (result === "right") s!.right++; else s!.wrong++;
    s!.idx++; s!.pending = null;
    const after = await currentQuestion(d, who, s!);
    const tail = after.q ? show(after.q, s!.idx + 1, s!.ids.length) : finish(s!);
    return await save(`${head}\n${link}\n\n${tail}`);
  };
  if (cmd.op === "mark") {
    if (s.pending !== note.id) return "Nothing is waiting to be marked. Answer the question first.";
    return await advance(cmd.result, cmd.result === "right" ? "Marked right." : "Marked wrong. It comes back in a week.");
  }
  if (cmd.op !== "answer") return "Say `@LLD Agent quiz`.";
  if (!cmd.text.trim()) return "Say your answer after the word answer, or `can't tell` to see it.";
  const g = /^can'?t tell$/i.test(cmd.text.trim())
    ? { status: "ok" as const, result: "can't tell" as GradeResult, answer: q.answer }
    : grade(cmd.text, q);
  if (g.status !== "ok" || !g.result) return "Could not check that answer, so it was not counted.";
  if (g.result === "can't tell") {
    s.pending = note.id;
    return await save(`Answer: ${g.answer}\n${link}\nYou decide: \`@LLD Agent mark right\` or \`@LLD Agent mark wrong\`.`);
  }
  return await advance(g.result, g.result === "right" ? `Right. ${g.answer}` : `Not quite. Answer: ${g.answer}`);
}

async function weekly(d: QuizDeps, who: QuizWho, on: boolean | null): Promise<string> {
  const cur = await d.store.get("quiz:weekly");
  if (on === null) return cur === true ? "The Sunday quiz post is on." : cur === false || cur === undefined ? "The Sunday quiz post is off." : "Could not read whether the Sunday post is on.";
  if (!who.admin) return "Only an admin can switch the Sunday post.";
  await d.store.put("quiz:weekly", on);
  return on ? "The Sunday post is on: one line each Sunday, \"five questions are ready\"." : "The Sunday post is off.";
}

/** Central time, Sunday from 10:00: the day's name, so a clock at midnight's edge is decided by Texas, not UTC. */
export function centralSunday(now: number): string | null {
  if (!Number.isFinite(now)) return null;
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", hour: "2-digit", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return p.weekday === "Sun" && Number(p.hour) >= 10 ? `${p.year}-${p.month}-${p.day}` : null;
}

export const SUNDAY_LINE = "Five questions are ready. Say `@LLD Agent quiz` to start.";

/**
 * The Sunday line, once per Sunday. The day is claimed before the post, so two ticks or a restart cannot post it twice;
 * a refused post gives the claim back, a post whose answer was lost keeps it. Returns what happened; never throws.
 */
export async function sundayPost(d: { store: QuizStore; now: number; post(line: string): Promise<void>; lost(err: unknown): boolean }): Promise<"posted" | "off" | "not sunday" | "already" | "failed" | "could not read"> {
  try {
    return await serial("sunday", async () => {
      const on = await d.store.get("quiz:weekly");
      if (on !== true) return on === undefined || on === false ? "off" : "could not read";
      const day = centralSunday(d.now);
      if (!day) return "not sunday";
      if ((await d.store.get("quiz:sunday")) === day) return "already";
      await d.store.put("quiz:sunday", day);
      try { await d.post(SUNDAY_LINE); return "posted"; }
      catch (err) {
        if (!d.lost(err)) await d.store.put("quiz:sunday", "");
        return "failed";
      }
    });
  } catch (err) {
    console.error(JSON.stringify({ msg: "quiz sunday failed", error: String(err).slice(0, 200) }));
    return "failed";
  }
}
