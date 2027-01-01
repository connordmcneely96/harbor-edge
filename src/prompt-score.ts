/**
 * Prompt score (runway 269, part 1): a prompt Harbor uses gets a score out of 20. Below 14 it is not used.
 *
 * Pure code: no network, no model, no clock. Times are milliseconds since the epoch, passed in by the caller.
 * Reuses `sha256` from the rubric so the same text gives the same fingerprint in Node and in a Worker.
 *
 * - `SHEET`: ten questions, 0 to 2 points each.
 * - `checkScore`: refuses missing answers, points outside 0 to 2, a 0 or 1 without a reason, and a grader that is
 *   the writer or the same model. Missing is not 0.
 * - `mayShip`: 14 or more, and not lower than the saved score. No saved score is "no baseline yet", not 0.
 * - `baseline`: one entry for each prompt: name, fingerprint of its text, score, grader and date. A changed prompt
 *   is "changed since scored" and loses its score.
 * - `tricks`: advice that fits one model only: model, test that showed it, when to test again. Past that time it is
 *   "test again"; without a test it is "not proven".
 *
 * Every refusal is `{ ok: false, errors }`. Could not read, not on record and nothing found never become 0.
 */
import { sha256, type Result } from "./rubric";

export const MAX_PER_QUESTION = 2;
export const SCORE_TOTAL = 20;
export const SHIP_FROM = 14;

export interface SheetQuestion {
  id: string;
  question: string;
  max: number;
}

const QUESTIONS: readonly (readonly [string, string])[] = [
  ["outcome", "Is the outcome said?"],
  ["done", "Is it clear what done means?"],
  ["limits", "Are the limits named?"],
  ["form", "Is the form of the answer given?"],
  ["example", "Is there an example where one helps?"],
  ["data", "Is outside text marked as data?"],
  ["unknown", "Does it say what to do when something is unknown?"],
  ["needed", "Is every line needed?"],
  ["repeat", "Does no line repeat or fight another?"],
  ["older-model", "Is no line written for an older model?"],
];

/** Ten questions, 0 to 2 points each: 20 in all. Frozen so nobody edits the sheet in place. */
export const SHEET: readonly SheetQuestion[] = Object.freeze(
  QUESTIONS.map(([id, question]) => Object.freeze({ id, question, max: MAX_PER_QUESTION })),
);

type Fail = { ok: false; errors: string[] };
const fail = (...errors: string[]): Fail => ({ ok: false, errors });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isScore = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= SCORE_TOTAL;

const nameKey = (s: string): string => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const modelKey = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "");

function sheetProblems(sheet: unknown): string[] {
  if (!Array.isArray(sheet)) return ["the sheet could not be read: it is not a list of questions"];
  const out: string[] = [];
  if (sheet.length !== SHEET.length) out.push(`the sheet has ${sheet.length} questions, not ${SHEET.length}`);
  const seen = new Set<string>();
  sheet.forEach((raw: unknown, n) => {
    const at = `question ${n + 1}`;
    if (!isObj(raw)) return void out.push(`${at} could not be read`);
    const id = isText(raw.id) ? raw.id.trim() : "";
    if (!id) out.push(`${at} has no id`);
    else if (seen.has(id)) out.push(`${at}: id "${id}" is used twice`);
    else seen.add(id);
    const question = isText(raw.question) ? raw.question.trim() : "";
    if (!question) out.push(`${at} has no question`);
    else if (!question.endsWith("?")) out.push(`${at}: the question must be a yes or no question ending in "?"`);
    if (raw.max !== MAX_PER_QUESTION) out.push(`${at}: each question is worth ${MAX_PER_QUESTION} points`);
  });
  return out;
}

interface Party {
  name: string;
  model: string;
}

/** A grader or writer may be a name or `{ name, model }`. A bare name stands for its own model too. */
function readParty(v: unknown): Party | null {
  if (typeof v === "string") {
    const s = v.trim();
    return s ? { name: s, model: s } : null;
  }
  if (!isObj(v)) return null;
  const pick = (keys: readonly string[]): string => {
    for (const k of keys) if (isText(v[k])) return v[k].trim();
    return "";
  };
  const name = pick(["name", "agent", "who", "id", "model"]);
  if (!name) return null;
  const model = pick(["model", "name", "agent", "who", "id"]) || name;
  return { name, model };
}

export interface ScoreLine {
  id: string;
  question: string;
  points: number;
  reason: string;
}

export interface CheckedScore {
  score: number;
  max: number;
  grader: string;
  writer: string;
  lines: ScoreLine[];
}

/**
 * Check a filled-in sheet. `answers` maps each question id to `{ points, reason }` (a bare number is allowed for 2).
 * Every question must have an answer; 0 or 1 needs a non-empty reason; 2 needs none. The grader may not be the writer
 * or run the writer's model. Errors are all collected; nothing is turned into 0.
 */
export function checkScore(sheet: unknown, answers: unknown, grader: unknown, writer: unknown): Result<CheckedScore> {
  const errors = sheetProblems(sheet);
  const g = readParty(grader);
  const w = readParty(writer);
  if (!g) errors.push("the grader is not on record");
  if (!w) errors.push("the writer is not on record");
  if (g && w) {
    if (nameKey(g.name) === nameKey(w.name)) errors.push("the grader may not be the writer");
    else if (modelKey(g.model) === modelKey(w.model)) errors.push("the grader may not be the same model as the writer");
  }

  const order: string[] = [];
  const questions = new Map<string, { question: string; max: number }>();
  if (Array.isArray(sheet)) {
    for (const raw of sheet) {
      if (!isObj(raw) || !isText(raw.id)) continue;
      const id = raw.id.trim();
      if (questions.has(id)) continue;
      questions.set(id, {
        question: isText(raw.question) ? raw.question.trim() : "",
        max: raw.max === MAX_PER_QUESTION ? MAX_PER_QUESTION : 0,
      });
      order.push(id);
    }
  }

  const given = new Map<string, unknown>();
  const add = (id: string, value: unknown): void => {
    if (!questions.has(id)) return void errors.push(`answer for "${id}", which is not a question`);
    if (given.has(id)) return void errors.push(`answer for "${id}" is given twice`);
    given.set(id, value);
  };
  if (Array.isArray(answers)) {
    answers.forEach((raw: unknown, n) => {
      if (!isObj(raw) || !isText(raw.id)) return void errors.push(`answer ${n + 1} has no question id`);
      add(raw.id.trim(), raw);
    });
  } else if (isObj(answers)) {
    for (const k of Object.keys(answers)) add(k, answers[k]);
  } else {
    errors.push("the answers could not be read: they are not an object or a list");
  }

  const lines: ScoreLine[] = [];
  let total = 0;
  for (const id of order) {
    const q = questions.get(id)!;
    if (!given.has(id)) {
      errors.push(`no answer for "${id}"`);
      continue;
    }
    const raw = given.get(id);
    const value = typeof raw === "number" ? { points: raw, reason: undefined } : isObj(raw) ? raw : null;
    if (!value) {
      errors.push(`answer for "${id}" could not be read`);
      continue;
    }
    const points = value.points;
    if (typeof points !== "number" || !Number.isInteger(points) || points < 0 || points > q.max || q.max === 0) {
      errors.push(`answer for "${id}" has points outside 0 to ${MAX_PER_QUESTION}`);
      continue;
    }
    const rawReason = value.reason;
    if (rawReason !== undefined && rawReason !== null && typeof rawReason !== "string") {
      errors.push(`the reason for "${id}" could not be read`);
      continue;
    }
    const reason = typeof rawReason === "string" ? rawReason.trim() : "";
    if (points <= 1 && !reason) {
      errors.push(`answer for "${id}" gives ${points === 0 ? "0 points" : "1 point"} without a reason`);
      continue;
    }
    total += points;
    lines.push({ id, question: q.question, points, reason });
  }

  if (errors.length) return fail(...errors);
  return { ok: true, score: total, max: SCORE_TOTAL, grader: g!.name, writer: w!.name, lines };
}

export interface ShipDecision {
  ship: boolean;
  reason: string;
}

/**
 * May a prompt with this score ship against the saved score? 14 or more and not lower than the saved score.
 * A missing saved score (undefined or null) is "no baseline yet", not 0.
 */
export function mayShip(score: unknown, before?: unknown): Result<ShipDecision> {
  const errors: string[] = [];
  if (!isScore(score)) errors.push(`the score is not a whole number from 0 to ${SCORE_TOTAL}`);
  let saved: number | null = null;
  if (before === undefined || before === null) saved = null;
  else if (isScore(before)) saved = before;
  else errors.push(`the saved score is not a whole number from 0 to ${SCORE_TOTAL}`);
  if (errors.length) return fail(...errors);

  const s = score as number;
  if (s < SHIP_FROM) return { ok: true, ship: false, reason: `${s} is below ${SHIP_FROM}` };
  if (saved === null) return { ok: true, ship: true, reason: "no baseline yet" };
  if (s < saved) return { ok: true, ship: false, reason: `lower than the saved score of ${saved}` };
  return { ok: true, ship: true, reason: `not lower than the saved score of ${saved}` };
}

export type BaselineState = "scored" | "not scored" | "changed since scored";

export interface BaselineEntry {
  name: string;
  fingerprint: string;
  score: number | null;
  grader: string | null;
  date: number | null;
  state: BaselineState;
}

/**
 * A baseline entry for each prompt. `text` is the prompt now; `fingerprint` (when given) is the fingerprint saved
 * at the last scoring. If the current text hashes to another fingerprint the prompt is "changed since scored" and
 * its score is lost (null, never 0). A missing score is null with state "not scored".
 */
export function baseline(list: unknown): Result<{ entries: BaselineEntry[] }> {
  if (!Array.isArray(list)) return fail("the prompts could not be read: that is not a list");
  const errors: string[] = [];
  const entries: BaselineEntry[] = [];
  const names = new Set<string>();

  list.forEach((raw: unknown, n) => {
    const at = `prompt ${n + 1}`;
    if (!isObj(raw)) return void errors.push(`${at} could not be read`);
    const name = isText(raw.name) ? raw.name.trim() : "";
    if (!name) return void errors.push(`${at} has no name on record`);
    if (names.has(nameKey(name))) return void errors.push(`${at}: the name "${name}" is used twice, so its score can't be told apart`);
    names.add(nameKey(name));
    if (typeof raw.text !== "string") return void errors.push(`${at} has no text on record`);
    const fingerprint = sha256(raw.text);

    let saved: string | null = null;
    if (raw.fingerprint !== undefined && raw.fingerprint !== null) {
      if (!isText(raw.fingerprint)) return void errors.push(`${at} has a saved fingerprint that could not be read`);
      saved = raw.fingerprint.trim().toLowerCase();
    }

    let score: number | null = null;
    if (raw.score !== undefined && raw.score !== null) {
      if (!isScore(raw.score)) return void errors.push(`${at} has a score that is not a whole number from 0 to ${SCORE_TOTAL}`);
      score = raw.score;
    }

    let grader: string | null = null;
    if (raw.grader !== undefined && raw.grader !== null) {
      if (!isText(raw.grader)) return void errors.push(`${at} has a grader that could not be read`);
      grader = raw.grader.trim();
    }

    let date: number | null = null;
    if (raw.date !== undefined && raw.date !== null) {
      if (!isTime(raw.date)) return void errors.push(`${at} has a date that is not on record as a time`);
      date = raw.date;
    }

    const changed = saved !== null && saved !== fingerprint;
    const entry: BaselineEntry = changed
      ? { name, fingerprint, score: null, grader, date, state: "changed since scored" }
      : { name, fingerprint, score, grader, date, state: score === null ? "not scored" : "scored" };
    entries.push(Object.freeze(entry));
  });

  if (errors.length) return fail(...errors);
  return { ok: true, entries };
}

export type TrickState = "proven" | "test again" | "not proven";

export interface Trick {
  advice: string;
  model: string;
  test: string | null;
  retestAt: number | null;
  state: TrickState;
}

/**
 * Advice that fits one model only: what it is, the model, the test that showed it and when to test again.
 * Without a test it is "not proven". Once `now` is past the test-again time (or there is no date), it is
 * "test again". The time at the date itself still holds; the next millisecond is past it.
 */
export function tricks(list: unknown, now: unknown): Result<{ entries: Trick[] }> {
  if (!Array.isArray(list)) return fail("the tricks could not be read: that is not a list");
  if (!isTime(now)) return fail("the time to check the tricks is not on record");
  const clock = now;
  const errors: string[] = [];
  const entries: Trick[] = [];

  list.forEach((raw: unknown, n) => {
    const at = `trick ${n + 1}`;
    if (!isObj(raw)) return void errors.push(`${at} could not be read`);
    const advice = isText(raw.advice) ? raw.advice.trim() : "";
    if (!advice) return void errors.push(`${at} has no advice on record`);
    const model = isText(raw.model) ? raw.model.trim() : "";
    if (!model) return void errors.push(`${at} has no model on record`);

    let test: string | null = null;
    if (raw.test !== undefined && raw.test !== null) {
      if (typeof raw.test !== "string") return void errors.push(`${at} has a test that could not be read`);
      test = raw.test.trim() || null;
    }

    let retestAt: number | null = null;
    if (raw.retestAt !== undefined && raw.retestAt !== null) {
      if (!isTime(raw.retestAt)) return void errors.push(`${at} has a test-again date that is not on record as a time`);
      retestAt = raw.retestAt;
    }

    let state: TrickState;
    if (test === null) state = "not proven";
    else if (retestAt === null || clock > retestAt) state = "test again";
    else state = "proven";

    entries.push(Object.freeze({ advice, model, test, retestAt, state }));
  });

  if (errors.length) return fail(...errors);
  return { ok: true, entries };
}
