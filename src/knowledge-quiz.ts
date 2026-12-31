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

function weekBucket(now: number): number {
  return Math.floor(now / WEEK_MS);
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
  const entries: Record<string, NoteHistoryEntry> = {};
  if (history?.entries && typeof history.entries === "object") {
    for (const [k, v] of Object.entries(history.entries)) {
      if (v && typeof v === "object") entries[k] = { ...v };
    }
  }
  const weeklyPicks: Record<string, string[]> = {};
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
 * Never picks the same note two weeks in a row; asking twice in the same week returns the same set.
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
    if (lastWeek !== null && lastWeek === weekId - 1) {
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
