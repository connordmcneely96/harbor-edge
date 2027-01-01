/**
 * Rubric (runway 191, part 1): the scoring sheet is fixed before the work starts.
 *
 * Pure code. No network, no model, no clock: the caller passes every time in (milliseconds since the epoch).
 * Part 2 (below the marker) wires it to approval, pull requests and "score of": every function there never throws.
 *
 * - `makeRubric` refuses vague items, weights that do not add to 100, duplicate ids and more than 12 items.
 * - `seal` makes a fingerprint (SHA-256) of the content; the same rubric in any item order gives the same one.
 * - `score` refuses a rubric that changed after sealing, one sealed at or after the work started, a scorer who is
 *   the builder, and answers it cannot read. An unanswered item is "not checked": it counts as no and is listed.
 * - `without` says whether one part helped across runs, with the counts; fewer than five of each is "too few".
 *
 * Every refusal is `{ ok: false, errors }`. Nothing here turns "could not read" (a refusal) into "no" or into 0.
 */

export const MAX_ITEMS = 12;
export const WEIGHT_TOTAL = 100;
/** Runs needed on each side before `without` will say anything. */
export const MIN_RUNS = 5;
export const FINGERPRINT_VERSION = 1;

export type Check =
  | { kind: "command"; command: string }
  | { kind: "file"; path: string }
  | { kind: "person"; who: string };
export interface Item { id: string; question: string; weight: number; check: Check }
export interface Rubric { builder: string; items: readonly Item[] }
export interface Sealed { fingerprint: string; at: number }
export type Answer = "yes" | "no";
export type Fail = { ok: false; errors: string[] };
export type Result<T> = ({ ok: true } & T) | Fail;

const fail = (...errors: string[]): Fail => ({ ok: false, errors });
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Names are compared without case, spacing or Unicode form differences. */
const nameKey = (s: string): string => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** SHA-256 in plain code, so the same fingerprint comes out in Node and in a Worker. */
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
export function sha256(text: string): string {
  const data = new TextEncoder().encode(text);
  const total = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor((data.length * 8) / 2 ** 32));
  view.setUint32(total - 4, (data.length * 8) >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array<number>(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    const next = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i] + next[i]) | 0;
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

function checkTarget(c: unknown): { kind: Check["kind"]; target: string } | null {
  if (!isObj(c)) return null;
  if (c.kind === "command" && isText(c.command)) return { kind: "command", target: c.command };
  if (c.kind === "file" && isText(c.path)) return { kind: "file", target: c.path };
  if (c.kind === "person" && isText(c.who)) return { kind: "person", target: c.who };
  return null;
}

/** Why a rubric is not acceptable. Empty list = fine. Never throws, whatever it is given. */
function problems(r: unknown): string[] {
  if (!isObj(r)) return ["the rubric is not an object"];
  const out: string[] = [];
  if (!isText(r.builder)) out.push("the rubric has no builder on record");
  if (!Array.isArray(r.items)) return [...out, "the rubric has no list of items"];
  const items: unknown[] = r.items;
  if (items.length === 0) out.push("the rubric has no items");
  if (items.length > MAX_ITEMS) out.push(`more than ${MAX_ITEMS} items (${items.length})`);
  const seen = new Set<string>();
  let total = 0;
  let numeric = true;
  items.forEach((it, n) => {
    const at = `item ${n + 1}`;
    if (!isObj(it)) return void out.push(`${at} is not an object`);
    const id = isText(it.id) ? it.id.trim() : null;
    if (id === null) out.push(`${at} has no id`);
    else if (seen.has(id)) out.push(`${at}: id "${id}" is used twice`);
    else seen.add(id);
    const label = id === null ? at : `item "${id}"`;
    const q = isText(it.question) ? it.question.trim() : "";
    if (!q) out.push(`${label} has no question`);
    else if (!q.endsWith("?") || q.length < 8) out.push(`${label}: the question must be a yes or no question ending in "?"`);
    else if (/^(how|what|why|which|when|where|who|whom|whose)\b/i.test(q)) out.push(`${label}: "${q.split(/\s/)[0]}" does not ask for a yes or no`);
    if (!checkTarget(it.check)) out.push(`${label} has no way to check it (a command, a file or a person)`);
    const wt = it.weight;
    if (typeof wt !== "number" || !Number.isInteger(wt) || wt < 1) { out.push(`${label}: weight must be a whole number of at least 1`); numeric = false; }
    else total += wt;
  });
  if (numeric && items.length > 0 && total !== WEIGHT_TOTAL) out.push(`weights add to ${total}, not ${WEIGHT_TOTAL}`);
  return out;
}

/** Canonical text of the content: items sorted by id, JSON-encoded so no character in a name can blur two fields. */
function canonical(r: Rubric): string {
  const items = r.items
    .map((it) => {
      const c = checkTarget(it.check)!;
      return [it.id, it.question, it.weight, c.kind, c.target];
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify({ v: FINGERPRINT_VERSION, builder: r.builder, items });
}

export function makeRubric(items: unknown, builder: unknown): Result<{ rubric: Rubric }> {
  const draft = { builder: typeof builder === "string" ? builder.trim() : builder, items };
  const errors = problems(draft);
  if (errors.length) return fail(...errors);
  const list = (items as Item[]).map((it) => {
    const c = checkTarget(it.check)!;
    const check: Check = c.kind === "command" ? { kind: "command", command: c.target } : c.kind === "file" ? { kind: "file", path: c.target } : { kind: "person", who: c.target };
    return Object.freeze({ id: it.id.trim(), question: it.question.trim(), weight: it.weight, check: Object.freeze(check) });
  });
  return { ok: true, rubric: Object.freeze({ builder: draft.builder as string, items: Object.freeze(list) }) };
}

export function seal(rubric: unknown, at: unknown): Result<{ sealed: Sealed }> {
  const errors = problems(rubric);
  if (!isTime(at)) errors.push("the time it was sealed is not on record");
  if (errors.length) return fail(...errors);
  return { ok: true, sealed: Object.freeze({ fingerprint: sha256(canonical(rubric as Rubric)), at: at as number }) };
}

export interface Scored {
  /** 0 to 100, whole number. Items not checked are in it as no. */
  score: number;
  yes: string[];
  no: string[];
  /** Counted as no, and listed so nobody reads them as a real no. */
  notChecked: string[];
  /** False when anything is not checked. */
  complete: boolean;
}

/**
 * `answers` maps an item id to "yes" or "no". A missing key, `undefined` or `null` is not checked; any other value is
 * refused, as is an id that is not in the rubric. Sealing must come strictly before `startedAt`.
 */
export function score(sealed: unknown, rubric: unknown, answers: unknown, startedAt: unknown, scorer: unknown): Result<Scored> {
  const errors = problems(rubric);
  if (!isObj(sealed) || typeof sealed.fingerprint !== "string" || !isTime(sealed.at)) errors.push("the rubric is not sealed (no seal on record)");
  if (!isTime(startedAt)) errors.push("when the work started is not on record");
  if (!isText(scorer)) errors.push("the scorer is not on record");
  if (!isObj(answers)) errors.push("the answers are not an object");
  if (errors.length) return fail(...errors);
  const r = rubric as Rubric;
  const s = sealed as Sealed;
  if (sha256(canonical(r)) !== s.fingerprint) return fail("the rubric changed after it was sealed");
  if (s.at >= (startedAt as number)) return fail("the rubric was sealed at or after the work started");
  if (nameKey(scorer as string) === nameKey(r.builder)) return fail("the builder may not be the scorer");
  const given = answers as Record<string, unknown>;
  const ids = new Set(r.items.map((i) => i.id));
  const bad: string[] = [];
  for (const k of Object.keys(given)) {
    if (!ids.has(k)) bad.push(`answer for "${k}", which is not an item`);
    else if (given[k] !== undefined && given[k] !== null && given[k] !== "yes" && given[k] !== "no") bad.push(`answer for "${k}" is not "yes" or "no"`);
  }
  if (bad.length) return fail(...bad);
  const out: Scored = { score: 0, yes: [], no: [], notChecked: [], complete: true };
  for (const it of r.items) {
    const a = Object.hasOwn(given, it.id) ? given[it.id] : undefined;
    if (a === "yes") { out.yes.push(it.id); out.score += it.weight; }
    else if (a === "no") out.no.push(it.id);
    else { out.notChecked.push(it.id); out.complete = false; }
  }
  return { ok: true, ...out };
}

export interface Run { score: number; parts: readonly string[] }
export type Without =
  | { verdict: "too few"; with: number; without: number }
  | { verdict: "helped" | "did not help"; with: number; without: number; meanWith: number; meanWithout: number; difference: number };

/** Did `part` help? Runs that list it against runs that do not. Fewer than five of each is "too few". */
export function without(runs: unknown, part: unknown): Result<{ result: Without }> {
  if (!Array.isArray(runs)) return fail("the runs are not a list");
  if (!isText(part)) return fail("the part is not on record");
  const want = part.trim();
  const errors: string[] = [];
  const withIt: number[] = [];
  const withoutIt: number[] = [];
  runs.forEach((run: unknown, n) => {
    if (!isObj(run) || typeof run.score !== "number" || !Number.isInteger(run.score) || run.score < 0 || run.score > WEIGHT_TOTAL) return void errors.push(`run ${n + 1} has no score from 0 to 100`);
    if (!Array.isArray(run.parts) || run.parts.some((p) => typeof p !== "string")) return void errors.push(`run ${n + 1} has no list of parts`);
    (run.parts.some((p: string) => p.trim() === want) ? withIt : withoutIt).push(run.score);
  });
  if (errors.length) return fail(...errors);
  const counts = { with: withIt.length, without: withoutIt.length };
  if (counts.with < MIN_RUNS || counts.without < MIN_RUNS) return { ok: true, result: { verdict: "too few", ...counts } };
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const sw = sum(withIt);
  const so = sum(withoutIt);
  // Integer scores: compare the means by cross-multiplying, so rounding never decides it.
  const helped = sw * counts.without > so * counts.with;
  const meanWith = sw / counts.with;
  const meanWithout = so / counts.without;
  return { ok: true, result: { verdict: helped ? "helped" : "did not help", ...counts, meanWith, meanWithout, difference: meanWith - meanWithout } };
}

// ───────────────────────── Part 2: seal on approval, compare on a pull request, score on request ─────────────────────────

import { mergeVerdicts, readVerdicts, type Verdict } from "./criterion-check";

export interface Sql { exec(q: string, ...a: unknown[]): { toArray(): Record<string, unknown>[] } }
export const RUBRIC_TABLE = `CREATE TABLE IF NOT EXISTS rubrics (item_id TEXT PRIMARY KEY, state TEXT NOT NULL, points TEXT NOT NULL, vague TEXT NOT NULL, rubric TEXT, fingerprint TEXT, sealed_at INTEGER, said TEXT)`;
const norm = (s: string): string => s.normalize("NFKC").replace(/\s+/g, " ").trim();
const clip = (s: string, n = 90): string => { const t = norm(s).replace(/[\u0000-\u001f]/g, " "); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ensure = (sql: Sql) => void sql.exec(RUBRIC_TABLE);

/** Whole-number shares that add to exactly 100: the first `100 % n` points get one more. Nothing is lost to rounding. */
export function shares(n: number): number[] {
  if (!Number.isInteger(n) || n < 1) return [];
  const base = Math.floor(WEIGHT_TOTAL / n);
  const extra = WEIGHT_TOTAL - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

const VAGUE_WORDS = /\b(robust|seamless(ly)?|successfully|properly|user[- ]friendly|intuitive|efficient(ly)?|enhance[sd]?|improve[sd]?|optimi[sz]ed?|best practices|scalable|reliable|as needed|etc)\b/i;
const CHECKABLE = /(`[^`]+`|\/[\w.-]+|\b\d+\b|"[^"]+"|\b(returns?|responds?|shows?|lists?|exits?|passes|fails?|posts?|renders?|contains?|equals?|rejects?|refuses?|catches?|says?|keeps?|stops?|never)\b)/i;
/** Too vague to score: too short to be a claim, or vague words with nothing to look at. */
export function isVague(point: string): boolean {
  const t = norm(point);
  return t.length < 12 || (VAGUE_WORDS.test(t) && !CHECKABLE.test(t.replace(VAGUE_WORDS, "")));
}

/** How a point is checked, read from the text: a `command`, a `path/file.ext`, else a person. */
function checkOf(point: string): Check {
  for (const m of point.matchAll(/`([^`]+)`/g)) {
    const t = m[1]!.trim();
    if (/^(npm|npx|node|git|curl|sh|bash|pnpm|yarn|tsc)\b/.test(t)) return { kind: "command", command: t };
  }
  for (const m of point.matchAll(/`([^`\s]+)`/g)) if (/[/]|\.\w{1,5}$/.test(m[1]!)) return { kind: "file", path: m[1]! };
  return { kind: "person", who: "reviewer" };
}

export interface Sheet { state: "sealed" | "too many" | "nothing to score"; rubric?: Rubric; sealed?: Sealed; points: string[]; vague: string[] }

/** The sheet for a list of acceptance points. Pure. Vague points are named, not scored; more than 12 seals nothing. */
export function sheetFor(points: unknown, builder: string, at: number): Result<{ sheet: Sheet }> {
  if (!Array.isArray(points) || points.some((p) => typeof p !== "string")) return fail("the points are not a list of text");
  const all = points.map(norm).filter(Boolean);
  const vague = all.filter(isVague);
  const scorable = all.filter((p) => !isVague(p));
  if (all.length > MAX_ITEMS) return { ok: true, sheet: { state: "too many", points: all, vague } };
  if (!scorable.length) return { ok: true, sheet: { state: "nothing to score", points: all, vague } };
  const w = shares(scorable.length);
  // ids follow the point's place in the whole list, so a vague point does not renumber the others
  let k = 0;
  const items = all.flatMap((p, i) => (isVague(p) ? [] : [{ id: `P${i + 1}`, question: `Is this true: ${p.replace(/[?.!\s]+$/, "")}?`, weight: w[k++]!, check: checkOf(p) }]));
  const made = makeRubric(items, builder);
  if (!made.ok) return made;
  const sealed = seal(made.rubric, at);
  if (!sealed.ok) return sealed;
  return { ok: true, sheet: { state: "sealed", rubric: made.rubric, sealed: sealed.sealed, points: all, vague } };
}

/** The points of a GOAL issue: the "Acceptance criteria" part, one per checkbox line. null = no such part (not "no points"). */
export function pointsFromIssue(body: unknown): string[] | null {
  if (typeof body !== "string") return null;
  const m = /^#{2,3}\s*Acceptance criteria\s*$/im.exec(body);
  if (!m) return null;
  const rest = body.slice(m.index + m[0].length);
  const end = rest.search(/^#{1,3}\s/m);
  const lines = (end < 0 ? rest : rest.slice(0, end)).split(/\r?\n/);
  return lines.map((l) => /^\s*(?:[-*]|\d{1,2}[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/.exec(l)?.[1]).filter((x): x is string => !!x).map(norm).filter(Boolean);
}

/** On approval. Never throws, never stops the approval. Returns a line for the card, or "". The same points again change nothing. A person who approves new points (after a revise) seals those. */
export function sealOnApproval(sql: Sql, itemId: string, points: unknown, builder: string, now: number): string {
  try {
    ensure(sql);
    const had = sql.exec("SELECT points FROM rubrics WHERE item_id = ?", itemId).toArray()[0];
    const r = sheetFor(points, builder, now);
    if (!r.ok) return `Scoring sheet: not made (${clip(r.errors.join("; "), 160)}). The approval goes on.`;
    const sh = r.sheet;
    if (had && String(had.points) === JSON.stringify(sh.points)) return "";
    sql.exec("INSERT OR REPLACE INTO rubrics (item_id, state, points, vague, rubric, fingerprint, sealed_at) VALUES (?,?,?,?,?,?,?)", itemId, sh.state, JSON.stringify(sh.points), JSON.stringify(sh.vague), sh.rubric ? JSON.stringify(sh.rubric) : null, sh.sealed?.fingerprint ?? null, sh.sealed?.at ?? null);
    const named = sh.vague.length ? ` Too vague to score: ${sh.vague.map((v) => `"${clip(v, 60)}"`).join(", ")}.` : "";
    if (sh.state === "too many") return `Scoring sheet: too many points to score (${sh.points.length}; the limit is ${MAX_ITEMS}). Nothing sealed.`;
    if (sh.state === "nothing to score") return `Scoring sheet: no point is specific enough to score.${named}`;
    return `Scoring sheet sealed: ${sh.rubric!.items.length} points, 100 in all.${named}`;
  } catch (err) {
    console.error(JSON.stringify({ msg: "rubric seal failed", error: String(err).slice(0, 200) }));
    return "";
  }
}

export type Change = { state: "same" | "no sheet" | "not sealed" | "changed"; added: string[]; removed: string[] };
const tally = (xs: string[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>());

/** Points now against the points at the seal. `current` null (could not read the goal) is the caller's to say: it never comes here. Order is not content. */
export function compareToSeal(sql: Sql, itemId: string, current: string[]): Change {
  const none = (state: Change["state"]): Change => ({ state, added: [], removed: [] });
  try {
    ensure(sql);
    const row = sql.exec("SELECT state, points, rubric, fingerprint FROM rubrics WHERE item_id = ?", itemId).toArray()[0];
    if (!row) return none("no sheet");
    if (row.state !== "sealed") return none("not sealed");
    const then = (JSON.parse(String(row.points)) as string[]).map(norm);
    const now = current.map(norm).filter(Boolean);
    const a = tally(then), b = tally(now);
    const removed = [...a].flatMap(([k, n]) => Array(Math.max(0, n - (b.get(k) ?? 0))).fill(k) as string[]);
    const added = [...b].flatMap(([k, n]) => Array(Math.max(0, n - (a.get(k) ?? 0))).fill(k) as string[]);
    return { state: removed.length || added.length ? "changed" : "same", added, removed };
  } catch { return none("not sealed"); }
}

/** The words for a changed goal: which points. A person decides. */
export function changedText(c: Change): string {
  const l = [`The goal changed after the work started. Points differ from the sealed sheet:`];
  for (const r of c.removed.slice(0, 4)) l.push(`- sealed, now gone or reworded: "${clip(r, 100)}"`);
  for (const r of c.added.slice(0, 4)) l.push(`- now there, not sealed: "${clip(r, 100)}"`);
  const more = c.removed.length + c.added.length - Math.min(4, c.removed.length) - Math.min(4, c.added.length);
  if (more > 0) l.push(`- and ${more} more`);
  l.push("A person decides whether the new points stand.");
  return l.join("\n");
}

/** Pull request opened: says it once per different set of points. Never throws. Returns the line to post, or "". */
export function noteOnPull(sql: Sql, itemId: string, current: string[] | null): string {
  try {
    if (current === null) return ""; // could not read the goal: not "changed", not "same"
    const c = compareToSeal(sql, itemId, current);
    if (c.state !== "changed") return "";
    const key = sha256(JSON.stringify(current.map(norm)));
    if (String(sql.exec("SELECT said FROM rubrics WHERE item_id = ?", itemId).toArray()[0]?.said ?? "") === key) return "";
    sql.exec("UPDATE rubrics SET said = ? WHERE item_id = ?", key, itemId);
    return changedText(c);
  } catch { return ""; }
}

export type How = "measured" | "judged";
/** Measured: a command ran and gave the answer. Everything else is a person's or a model's reading. */
export const howOf = (v: Pick<Verdict, "proof"> | undefined): How => (v && /exit codes?\b/i.test(v.proof ?? "") ? "measured" : "judged");

/** Check results to answers. Matched by the point's own text, never by position: an id the check made up means nothing here. */
export function answersFrom(sheetPoints: Record<string, string>, checked: { id: string; text: string }[], verdicts: readonly Verdict[]): { answers: Record<string, Answer>; how: Record<string, How> } {
  const answers: Record<string, Answer> = {}, how: Record<string, How> = {};
  const byText = new Map(Object.entries(sheetPoints).map(([id, t]) => [norm(t), id]));
  for (const p of checked) {
    const id = byText.get(norm(p.text));
    const v = verdicts.find((x) => x.id === p.id);
    if (!id || !v) continue;
    if (v.status === "PASS") answers[id] = "yes";
    else if (v.status === "FAIL" || v.status === "SOMETIMES_FAILS") answers[id] = "no";
    else continue; // UNTESTED: not checked
    how[id] = howOf(v);
  }
  return { answers, how };
}

export interface Report { text: string }
/** At most 10 lines. "Could not read", "no sheet on record" and "nothing checked" stay three answers. */
export function report(label: string, row: Record<string, unknown> | undefined, checked: { answers: Record<string, Answer>; how: Record<string, How> } | null, startedAt: number | null, scorer: string | null): string {
  if (!row) return `${label}: no sheet on record.`;
  if (row.state === "too many") return `${label}: too many points to score. Nothing was sealed.`;
  if (row.state !== "sealed") return `${label}: no point was specific enough to score. Nothing was sealed.`;
  if (checked === null || startedAt === null || scorer === null) return `${label}: could not read the check, so I can't score it. That is not a 0.`;
  const rubric = JSON.parse(String(row.rubric)) as Rubric;
  const texts: Record<string, string> = {};
  (JSON.parse(String(row.points)) as string[]).forEach((p, i) => { texts[`P${i + 1}`] = p; });
  const r = score({ fingerprint: String(row.fingerprint), at: Number(row.sealed_at) }, rubric, checked.answers, startedAt, scorer);
  if (!r.ok) return `${label}: not scored. ${clip(r.errors.join("; "), 200)}`;
  const tag = (id: string) => `${id} "${clip(texts[id] ?? id, 60)}"${checked.how[id] ? ` (${checked.how[id]})` : ""}`;
  const out = [`${label}: ${r.score}/100${r.complete ? "" : ` (${r.notChecked.length} not checked, counted as no)`}`];
  const m = Object.values(checked.how).filter((h) => h === "measured").length;
  out.push(`Measured ${m}, judged ${Object.keys(checked.how).length - m}, not checked ${r.notChecked.length}.`);
  if (r.no.length) out.push(`Failed: ${r.no.slice(0, 3).map(tag).join("; ")}${r.no.length > 3 ? ` and ${r.no.length - 3} more` : ""}`);
  if (r.notChecked.length) out.push(`Nobody checked: ${r.notChecked.slice(0, 3).map(tag).join("; ")}${r.notChecked.length > 3 ? ` and ${r.notChecked.length - 3} more` : ""}`);
  const vague = JSON.parse(String(row.vague ?? "[]")) as string[];
  if (vague.length) out.push(`Left off as too vague: ${vague.length}.`);
  return out.slice(0, 10).join("\n");
}

/** "score of harbor-edge#12" / "score of #12". The agent name is already taken off. */
export function scoreIntent(text: string): { n: number; repo?: string } | null {
  const m = /^(?:the )?score (?:of|for) (?:(?:pr |pull request |issue )?([\w.-]+(?:\/[\w.-]+)?)?#|(?:pr |pull request |issue ))\s*(\d{1,7})[?.! ]*$/i.exec(norm(String(text ?? "").replace(/`/g, " ")));
  return m ? { n: Number(m[2]), ...(m[1] ? { repo: m[1] } : {}) } : null;
}

export interface ScoreIO { sql: Sql; gh(path: string): Promise<unknown>; thread(space: string, root: string): Promise<{ id: string; memberId: string; body: unknown }[]> }

/** "score of [repo]#N" for the card in `asked` space. Never throws. N is a pull request or an issue of a build repo. */
export async function scoreOf(io: ScoreIO, n: number, repo: string | null, askedSpace: string): Promise<string> {
  const label = `Score of ${repo ?? ""}#${n}`;
  try {
    ensure(io.sql);
    const q = repo ? repo.toLowerCase() : null;
    const hit = (r: Record<string, unknown>) => !q || String(r.repo ?? "").toLowerCase() === q;
    const byIssue = io.sql.exec("SELECT id, space_id, origin_space, issue_repo AS repo FROM items WHERE issue = ?", n).toArray().filter(hit);
    const byPull = io.sql.exec("SELECT i.id, i.space_id, i.origin_space, p.repo AS repo FROM pulls p JOIN items i ON i.id = p.item_id WHERE p.pr = ?", n).toArray().filter(hit);
    const found = new Map<string, Record<string, unknown>>();
    for (const r of [...byIssue, ...byPull]) found.set(String(r.id), r);
    if (found.size === 0) return `${label}: not a build I know. Nothing on record.`;
    if (found.size > 1) return `${label}: more than one build has that number. Say which: \`score of harbor-edge#${n}\`.`;
    const item = [...found.values()][0]!;
    const owner = String(item.origin_space || item.space_id || "");
    if (owner && owner !== askedSpace) return `${label}: that build belongs to another Space, so it is not shown here.`;
    const id = String(item.id);
    const row = io.sql.exec("SELECT * FROM rubrics WHERE item_id = ?", id).toArray()[0];
    if (!row) return `${label}: no sheet on record.`;
    if (row.state !== "sealed") return report(label, row, null, null, null);
    const pull = io.sql.exec("SELECT repo, pr FROM pulls WHERE item_id = ? ORDER BY updated_at DESC", id).toArray()[0];
    if (!pull) return `${label}: no pull request yet, so nothing has been checked.`;
    const ck = io.sql.exec("SELECT * FROM cross_checks WHERE repo = ? AND pr = ? AND state = 'answered' ORDER BY round DESC", pull.repo, pull.pr).toArray()[0];
    if (!ck) return `${label}: the point-by-point check is not in yet. Nothing to score.`;
    if (norm(String(ck.engine ?? "")) === norm(String(ck.builder ?? "")) && ck.engine) return `${label}: the builder may not score itself.`;
    let ord: { points?: { id: string; text: string }[] | null } = {};
    try { ord = JSON.parse(String(ck.ord ?? "{}")) ?? {}; } catch { /* not on record */ }
    if (!Array.isArray(ord.points)) return `${label}: the check had no points on record. Nothing to score.`;
    const msgs = await io.thread(String(ck.space), String(ck.root)).catch(() => null);
    if (!msgs) return report(label, row, null, null, null);
    const at = msgs.findIndex((m) => m.id === ck.ask_id);
    const mine = (at >= 0 ? msgs.slice(at + 1) : msgs).filter((m) => m.memberId === ck.member);
    const vr = mergeVerdicts(mine.map((m) => readVerdicts(typeof m.body === "string" ? m.body : null, ord.points)));
    if (vr.status === "could_not_read") return report(label, row, null, null, null);
    if (vr.status === "nothing_found" || vr.status === "not_on_record") return `${label}: the check gave no answer for any point. Nothing to score.`;
    let started: number | null = null;
    try { const t = Date.parse(String(((await io.gh(`/repos/${pull.repo}/pulls/${pull.pr}`)) as { created_at?: unknown })?.created_at ?? "")); started = Number.isFinite(t) ? t : null; } catch { /* could not read */ }
    const texts: Record<string, string> = {};
    (JSON.parse(String(row.points)) as string[]).forEach((p, i) => { texts[`P${i + 1}`] = p; });
    return report(label, row, answersFrom(texts, ord.points, vr.verdicts), started, String(ck.engine ?? "") || null);
  } catch (err) {
    console.error(JSON.stringify({ msg: "rubric score failed", error: String(err).slice(0, 200) }));
    return `${label}: could not read it, so I can't say. That is not a 0.`;
  }
}
