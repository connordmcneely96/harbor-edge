/**
 * Draft pairs: what a person changes in a draft becomes a test case (runway 206, part 1).
 *
 * Pure code. No network, no model, no clock: the caller passes the time in `meta.at`. Nothing in Harbor
 * calls this yet. Part 2 connects it.
 *
 * Three answers are kept apart and never turned into each other:
 *  - refused / could not read: `pair()` says `{ ok: false, reason }`; `changes()` returns `null` for
 *    something that is not a pair from `pair()`.
 *  - not on record: `asCase().input` is `null` when no input was given; `keptPct` is `null` when the
 *    draft has no words to compare (never 0).
 *  - nothing found: an empty list (`numbers: []`, `lessons: []`).
 *
 * Limits, said plainly: a name is a capitalised word or run of words; a single capitalised word that
 * starts a sentence is not counted as a name (it is capitalised anyway). Text over 3000 words is
 * refused, not cut.
 */

export const LESSON_MIN = 3;
export const MAX_WORDS = 3000;
export const MAX_CHARS = 60000;

/** Only these origins may become a pair. A private Space, a direct message, or anything else is refused. */
export const ALLOWED_ORIGINS = ["public", "team-space"] as const;
export type Origin = (typeof ALLOWED_ORIGINS)[number];

export type PairMeta = {
  /** What kind of text: "reply", "summary", "spec", ... */
  kind: string;
  drafter: string;
  approver: string;
  /** Epoch milliseconds, passed in by the caller. */
  at: number;
  /** Where the text came from. Missing or unknown is refused. */
  origin: string;
  /** Optional stable id. Without one it is made from the content. */
  id?: string;
  /** Optional: what the draft was an answer to. */
  input?: string;
};

export type Pair = {
  id: string;
  kind: string;
  drafter: string;
  approver: string;
  at: number;
  draft: string;
  final: string;
  input: string | null;
};

export type PairResult = { ok: true; pair: Pair } | { ok: false; reason: string };

export type Swap = { from: string | null; to: string | null };

export type Changes = {
  wordsCut: string[];
  wordsAdded: string[];
  numbers: Swap[];
  names: Swap[];
  links: Swap[];
  /** Percent of the draft's words that survive, 0 to 100 (one decimal, rounded down). null: no words to compare. */
  keptPct: number | null;
  unchanged: boolean;
};

export type Lesson = { kind: string; from: string; to: string; count: number; pairs: string[] };
export type Lessons = { read: number; skipped: number; lessons: Lesson[] };

export type EvalCase = {
  id: string;
  kind: string;
  input: string | null;
  expected: string;
  draft: string;
  drafter: string;
  approver: string;
  at: number;
};

// ---- text helpers ----------------------------------------------------------------------------------

const ZERO_WIDTH = /[​-‏‪-‮⁠-⁤﻿]/g;
const clean = (s: string): string => s.normalize("NFKC").replace(ZERO_WIDTH, "");
const person = (s: string): string => clean(s).replace(/\s+/g, " ").trim().replace(/^@/, "").toLowerCase();
const NO_ONE = new Set(["", "none", "n/a", "na", "null", "undefined", "unknown", "nobody", "-"]);

const KEY_SHAPES = [
  /\b(?:gh[pousr]_|github_pat_|sk-|xai-|AIza|xox[abprs]-|rbk_)[A-Za-z0-9_-]{8,}/,
  /\bAKIA[0-9A-Z]{12,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/,
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\b(?:password|passwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,}/i,
];
/** True when the text looks like it holds a key or password. */
export const looksLikeKey = (s: string): boolean => {
  const t = clean(s);
  return KEY_SHAPES.some((r) => r.test(t)) || /\b[A-Za-z0-9_-]{40,}\b/.test(t.replace(/https?:\/\/\S+/g, ""));
};

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const stripUrl = (u: string): string => {
  const t = u.replace(/[.,;:!?]+$/, "");
  return t.replace(/^(https?:\/\/[^/?#]*)/i, (h) => h.toLowerCase());
};
const linksOf = (t: string): string[] => [...new Set((clean(t).match(URL_RE) ?? []).map(stripUrl))];
const noLinks = (t: string): string => clean(t).replace(URL_RE, " ");

const wordsOf = (t: string): string[] =>
  (noLinks(t).toLowerCase().match(/[\p{L}\p{N}]+(?:['’.,\-][\p{L}\p{N}]+)*/gu) ?? []);

const numberValue = (n: string): string => (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(n) ? n.replace(/,/g, "") : n);
const numbersOf = (t: string): string[] => (noLinks(t).match(/\d+(?:[.,]\d+)*/g) ?? []).map(numberValue);

const NAME_RE = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}'’\-]*(?:[ \t]\p{Lu}[\p{L}\p{N}'’\-]*)*/gu;
const namesOf = (t: string): string[] => {
  const text = noLinks(t);
  const out: string[] = [];
  for (const m of text.matchAll(NAME_RE)) {
    let s = m[0];
    const before = text.slice(0, m.index).replace(/[ \t"'“‘(\[]+$/, "");
    const starts = before === "" || /[.!?:\n]$/.test(before);
    if (starts) s = s.includes(" ") ? s.slice(s.search(/[ \t]/) + 1) : ""; // the first word is capitalised anyway
    if (s.length < 2) continue;
    out.push(s);
  }
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_.])@[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu)) out.push(m[0].replace(/[.-]+$/, ""));
  return [...new Set(out)];
};

/** Multiset difference, then pair the leftovers in order: 1250 -> 1251 is one swap, not two lines. */
function swaps(a: string[], b: string[]): Swap[] {
  const left = [...b];
  const gone: string[] = [];
  for (const x of a) {
    const i = left.indexOf(x);
    if (i >= 0) left.splice(i, 1);
    else gone.push(x);
  }
  const out: Swap[] = [];
  const n = Math.max(gone.length, left.length);
  for (let i = 0; i < n; i++) out.push({ from: gone[i] ?? null, to: left[i] ?? null });
  return out;
}

type Op = { t: "=" | "-" | "+"; w: string };
/** Word diff by longest common subsequence, after trimming the shared start and end. */
function diff(a: string[], b: string[]): Op[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const x = a.slice(s, ea), y = b.slice(s, eb);
  const w = y.length + 1;
  const dp = new Uint16Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      dp[i * w + j] = x[i] === y[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const ops: Op[] = a.slice(0, s).map((v) => ({ t: "=" as const, w: v }));
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { ops.push({ t: "=", w: x[i] }); i++; j++; }
    else if (j >= y.length || (i < x.length && dp[(i + 1) * w + j] >= dp[i * w + j + 1])) ops.push({ t: "-", w: x[i++] });
    else ops.push({ t: "+", w: y[j++] });
  }
  for (const v of a.slice(ea)) ops.push({ t: "=", w: v });
  return ops;
}

type Hunk = { from: string; to: string };
function hunks(ops: Op[]): Hunk[] {
  const out: Hunk[] = [];
  let cut: string[] = [], add: string[] = [];
  const flush = () => { if (cut.length || add.length) out.push({ from: cut.join(" "), to: add.join(" ") }); cut = []; add = []; };
  for (const o of ops) { if (o.t === "=") flush(); else (o.t === "-" ? cut : add).push(o.w); }
  flush();
  return out;
}

// ---- pair ------------------------------------------------------------------------------------------

function hashId(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return "dp-" + ((h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0"));
}

const refuse = (reason: string): PairResult => ({ ok: false, reason });
const isStr = (v: unknown): v is string => typeof v === "string";

/** Make a pair, or say why not. Never throws. */
export function pair(draft: unknown, final: unknown, meta: unknown): PairResult {
  if (!isStr(draft) || !isStr(final)) return refuse("could not read: the draft and the approved text must both be text");
  if (!meta || typeof meta !== "object") return refuse("not on record: no details about who drafted and approved it");
  const m = meta as Partial<PairMeta>;
  if (!isStr(m.kind) || !clean(m.kind).trim()) return refuse("not on record: what kind of text it is");
  if (!isStr(m.drafter) || NO_ONE.has(person(m.drafter))) return refuse("not on record: who drafted it");
  if (!isStr(m.approver) || NO_ONE.has(person(m.approver))) return refuse("no approver: only an approved text becomes a pair");
  if (person(m.drafter) === person(m.approver)) return refuse("the drafter approved its own draft");
  if (typeof m.at !== "number" || !Number.isFinite(m.at) || m.at <= 0 || m.at > 8.64e15) return refuse("not on record: when it was approved");
  if (!isStr(m.origin) || !(ALLOWED_ORIGINS as readonly string[]).includes(m.origin))
    return refuse(m.origin === undefined ? "not on record: where the text came from" : "text from a private Space, a direct message or an unknown place is not kept");
  if (m.input !== undefined && !isStr(m.input)) return refuse("could not read: input must be text");
  if (m.id !== undefined && (!isStr(m.id) || !m.id.trim())) return refuse("could not read: id must be text");
  if (!clean(draft).trim()) return refuse("the draft is empty");
  if (!clean(final).trim()) return refuse("the approved text is empty");
  const texts = [draft, final, m.input ?? "", m.kind, m.drafter, m.approver];
  if (texts.some(looksLikeKey)) return refuse("looks like it holds a key or password; not kept");
  if (draft.length > MAX_CHARS || final.length > MAX_CHARS || wordsOf(draft).length > MAX_WORDS || wordsOf(final).length > MAX_WORDS)
    return refuse(`too long: over ${MAX_WORDS} words`);
  const kind = clean(m.kind).trim().toLowerCase();
  const id = m.id !== undefined ? m.id.trim() : hashId([kind, draft, final].join("\u0000"));
  return {
    ok: true,
    pair: {
      id, kind, drafter: clean(m.drafter).trim(), approver: clean(m.approver).trim(), at: m.at,
      draft, final, input: m.input === undefined ? null : m.input,
    },
  };
}

const isPair = (p: unknown): p is Pair => {
  if (!p || typeof p !== "object") return false;
  const q = p as Record<string, unknown>;
  return isStr(q.id) && isStr(q.kind) && isStr(q.draft) && isStr(q.final) && isStr(q.drafter) && isStr(q.approver)
    && typeof q.at === "number" && Number.isFinite(q.at) && (q.input === null || isStr(q.input))
    && !!clean(q.draft as string).trim() && !!clean(q.final as string).trim()
    && person(q.drafter as string) !== person(q.approver as string) && !NO_ONE.has(person(q.approver as string))
    && (q.draft as string).length <= MAX_CHARS && (q.final as string).length <= MAX_CHARS
    && wordsOf(q.draft as string).length <= MAX_WORDS && wordsOf(q.final as string).length <= MAX_WORDS;
};

// ---- changes ---------------------------------------------------------------------------------------

/** What the person changed. `null`: could not read it as a pair. */
export function changes(p: Pair): Changes | null {
  if (!isPair(p)) return null;
  const a = wordsOf(p.draft), b = wordsOf(p.final);
  const ops = diff(a, b);
  const kept = ops.filter((o) => o.t === "=").length;
  const unchanged = p.draft === p.final;
  const keptPct = unchanged ? 100 : a.length === 0 ? null : Math.floor((kept / a.length) * 1000) / 10;
  return {
    wordsCut: ops.filter((o) => o.t === "-").map((o) => o.w),
    wordsAdded: ops.filter((o) => o.t === "+").map((o) => o.w),
    numbers: swaps(numbersOf(p.draft), numbersOf(p.final)),
    names: swaps(namesOf(p.draft), namesOf(p.final)),
    links: swaps(linksOf(p.draft), linksOf(p.final)),
    keptPct,
    unchanged,
  };
}

// ---- lessons ---------------------------------------------------------------------------------------

/** Edits made in `LESSON_MIN` or more different pairs of the same kind. Fewer is not a lesson. */
export function lessons(pairs: unknown): Lessons {
  if (!Array.isArray(pairs)) return { read: 0, skipped: 0, lessons: [] };
  const seen = new Set<string>();
  const by = new Map<string, Lesson>();
  let read = 0, skipped = 0;
  for (const p of pairs) {
    if (!isPair(p)) { skipped++; continue; }
    const id = `${p.kind}\u0000${p.id}`;
    if (seen.has(id)) continue; // the same pair twice is still one pair
    seen.add(id);
    read++;
    for (const h of hunks(diff(wordsOf(p.draft), wordsOf(p.final)))) {
      const key = `${p.kind}\u0000${h.from}\u0000${h.to}`;
      const l = by.get(key) ?? { kind: p.kind, from: h.from, to: h.to, count: 0, pairs: [] };
      if (!l.pairs.includes(p.id)) { l.pairs.push(p.id); l.count = l.pairs.length; }
      by.set(key, l);
    }
  }
  const out = [...by.values()].filter((l) => l.count >= LESSON_MIN)
    .sort((x, y) => y.count - x.count || x.kind.localeCompare(y.kind) || x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
  return { read, skipped, lessons: out };
}

// ---- case ------------------------------------------------------------------------------------------

/** An evaluation case. `input` is null when none was given (not on record), never "". `null` result: could not read. */
export function asCase(p: Pair): EvalCase | null {
  if (!isPair(p)) return null;
  return { id: p.id, kind: p.kind, input: p.input, expected: p.final, draft: p.draft, drafter: p.drafter, approver: p.approver, at: p.at };
}

// ---- keeping them (runway 206, part 2) ----------------------------------------------------------------
// Harbor's own table, made on first use inside the guarded calls below, so a failure here can never stop
// the approval, and never the start of the Durable Object. Nothing in this section throws.

export const MAX_PAIRS = 200;
export const DRAFTER = "Spec writer";

/** The part of a SQL handle used here (a Durable Object's `ctx.storage.sql`). */
export type Sql = { exec(query: string, ...bindings: any[]): { toArray(): Record<string, unknown>[] } };

const tables = (sql: Sql): void => {
  sql.exec("CREATE TABLE IF NOT EXISTS draft_first (item_id TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS draft_pairs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, drafter TEXT NOT NULL, approver TEXT NOT NULL, at INTEGER NOT NULL, draft TEXT NOT NULL, final TEXT NOT NULL, input TEXT, card TEXT NOT NULL DEFAULT '')");
};

const lines = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr) : []);
/** A spec draft as plain text. null: not readable as a draft (never an empty string). */
export function specText(d: unknown): string | null {
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  if (!isStr(o.title) || !o.title.trim()) return null;
  const list = (h: string, v: unknown) => (lines(v).length ? [`${h}:`, ...lines(v).map((x) => `- ${x}`)] : []);
  return [o.title, isStr(o.description) ? o.description : "", ...list("Acceptance", o.acceptance), ...list("Evidence", o.evidence), ...list("Out of scope", o.out_of_scope)]
    .filter((x) => x !== "").join("\n");
}

export type Noted = "kept" | "already" | "private" | "unreadable" | "failed";
/** A spec is about to be re-drafted: keep the draft a person is revising, once. The first one wins. */
export function noteFirstDraft(sql: Sql, itemId: string, draft: unknown, privateSpace: boolean, at: number): Noted {
  try {
    if (privateSpace) return "private";
    const text = specText(draft);
    if (text === null || looksLikeKey(text)) return "unreadable";
    tables(sql);
    if (sql.exec("SELECT 1 AS n FROM draft_first WHERE item_id = ?", itemId).toArray().length) return "already";
    sql.exec("INSERT OR IGNORE INTO draft_first (item_id, text, at) VALUES (?, ?, ?)", itemId, text, at);
    return "kept";
  } catch { return "failed"; }
}

export type Kept = "kept" | "again" | "not-revised" | "unchanged" | "refused" | "failed";
/** The approved spec: with a revised first draft on record, keep the pair. `approvedBy` comes from the record. */
export function keepApproved(sql: Sql, itemId: string, finalDraft: unknown, who: { approvedBy: string; card: string; privateSpace: boolean; at: number }): { result: Kept; reason?: string } {
  try {
    tables(sql);
    const first = sql.exec("SELECT text FROM draft_first WHERE item_id = ?", itemId).toArray()[0];
    sql.exec("DELETE FROM draft_first WHERE item_id = ?", itemId); // the next revise starts from the next draft
    if (!first) return { result: "not-revised" };
    const final = specText(finalDraft);
    if (final === null) return { result: "refused", reason: "could not read the approved spec" };
    if (String(first.text) === final) return { result: "unchanged" };
    const r = pair(String(first.text), final, {
      kind: "spec", drafter: DRAFTER, approver: who.approvedBy.replace(/\s*\(typed[^)]*\)\s*$/, ""), at: who.at,
      origin: who.privateSpace ? "private-space" : "team-space",
    });
    if (!r.ok) return { result: "refused", reason: r.reason };
    const p = r.pair;
    if (sql.exec("SELECT 1 AS n FROM draft_pairs WHERE id = ?", p.id).toArray().length) return { result: "again" };
    sql.exec("INSERT OR IGNORE INTO draft_pairs (id, kind, drafter, approver, at, draft, final, input, card) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", p.id, p.kind, p.drafter, p.approver, p.at, p.draft, p.final, p.input, who.card);
    sql.exec(`DELETE FROM draft_pairs WHERE seq NOT IN (SELECT seq FROM draft_pairs ORDER BY seq DESC LIMIT ${MAX_PAIRS})`);
    return { result: "kept" };
  } catch { return { result: "failed" }; }
}

const show = (s: string): string => (s.trim() ? s.replace(/[`@\n]/g, (c) => (c === "@" ? "@​" : " ")).slice(0, 80) : "(nothing)");
/** `@LLD Agent lessons`. Could not read, nothing kept and no lesson yet are three different answers. */
export function lessonsText(sql: Sql): string {
  let rows: Record<string, unknown>[];
  try {
    tables(sql);
    rows = sql.exec("SELECT id, kind, drafter, approver, at, draft, final, input, card FROM draft_pairs ORDER BY seq").toArray();
  } catch { return "📚 Could not read the kept edits just now, so I can't say whether there is a lesson. Try again in a minute."; }
  const l = lessons(rows);
  const cards = new Map(rows.map((r) => [String(r.id), String(r.card || "")]));
  const note = l.skipped ? ` (${l.skipped} could not be read)` : "";
  if (!rows.length) return "📚 No lesson yet: no edited specs are kept so far (0 pairs). Nothing changes by itself; a person decides what to change in a prompt.";
  if (!l.lessons.length) return `📚 No lesson yet: ${l.read} pair${l.read === 1 ? "" : "s"} kept${note}. An edit counts as a lesson when it was made ${LESSON_MIN} times or more.`;
  const out = l.lessons.slice(0, 10).map((x) => `- "${show(x.from)}" → "${show(x.to)}": ${x.count} times (${x.pairs.map((id) => cards.get(id) || "unknown card").join(", ")})`);
  return [`📚 ${l.lessons.length} lesson${l.lessons.length === 1 ? "" : "s"} from ${l.read} kept pairs${note}:`, ...out, "Nothing changes by itself: a person decides whether a prompt should change."].join("\n");
}
