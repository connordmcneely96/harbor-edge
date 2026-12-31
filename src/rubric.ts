/**
 * Rubric (runway 191, part 1): the scoring sheet is fixed before the work starts.
 *
 * Pure code. No network, no model, no clock: the caller passes every time in (milliseconds since the epoch).
 * Nothing in Harbor calls it yet.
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
