// Small decisions a model may make (runway 163): one question shape, checked before it counts.
// Pure code: no model, no network, no clock. The caller passes time and records in.
//
// Input fields, fixed names:
//   question(id, text, options, rule)
//     options: [{ id, label }, ...]  (2 to 8, ids unique)
//     rule:    { kind, sure, safe }  (sure is 0..1; safe is an option id)
//   read(question, answer): answer is JSON text or an object mapping each option id to 0..1
//   decide(question, answer): returns { option, sure, decidedByModel, reason }
//   score(records): records are { option, sure, chosen }

export interface Option {
  readonly id: string;
  readonly label: string;
}

export interface Rule {
  readonly kind: string;
  readonly sure: number;
  readonly safe: string;
}

export interface Question {
  readonly id: string;
  readonly text: string;
  readonly options: readonly Option[];
  readonly rule: Rule;
}

export type ReadResult =
  | { readonly valid: true; readonly scores: Readonly<Record<string, number>> }
  | { readonly valid: false; readonly reason: string };

export interface Decision {
  readonly option: string;
  readonly sure: boolean;
  readonly decidedByModel: boolean;
  readonly reason: string | null;
}

export interface DecisionRecord {
  readonly option: string;
  readonly sure: boolean;
  readonly chosen: string;
}

export interface Tally {
  readonly count: number;
  readonly rightWhenSure: number;
  readonly notSure: number;
  readonly sureAndWrong: number;
  readonly sure: number;
}

export type Score =
  | { readonly status: "too few to say"; readonly count: number; readonly need: number }
  | (Tally & {
      readonly status: "scored";
      readonly rightWhenSureRate: number | null;
      readonly notSureRate: number;
      readonly sureAndWrongRate: number;
    });

const MIN_RECORDS = 20;
const SUM_ALLOWANCE = 0.02;
const MARGIN = 0.1;
const KINDS = new Set(["sort", "route", "label", "order"]);

const nonEmpty = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isRecord = (x: unknown): x is Record<string, unknown> => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const p = Object.getPrototypeOf(x);
  return p === Object.prototype || p === null;
};
const fmt = (n: number): string => String(Number(n.toFixed(6)));

/** Build one small question; throws when the shape is broken. */
export function question(id: string, text: string, options: readonly Option[], rule: Rule): Question {
  if (!nonEmpty(id)) throw new Error("question id is empty");
  if (!nonEmpty(text)) throw new Error("question text is empty");
  if (!Array.isArray(options) || options.length < 2 || options.length > 8) {
    throw new Error("a question needs two to eight options");
  }
  const ids = new Set<string>();
  const clean: Option[] = [];
  for (const o of options) {
    if (!isRecord(o) || !nonEmpty(o.id) || !nonEmpty(o.label)) throw new Error("an option needs an id and a label");
    if (ids.has(o.id)) throw new Error(`option id repeats: ${o.id}`);
    ids.add(o.id);
    clean.push({ id: o.id, label: o.label });
  }
  if (!isRecord(rule) || !nonEmpty(rule.kind) || !finite(rule.sure) || rule.sure < 0 || rule.sure > 1) {
    throw new Error("the rule needs a kind, sure from 0 to 1 and a safe option");
  }
  if (!nonEmpty(rule.safe) || !ids.has(rule.safe)) throw new Error(`safe option is not one of the options: ${String(rule.safe)}`);
  return { id, text, options: clean, rule: { kind: rule.kind, sure: rule.sure, safe: rule.safe } };
}

/** Top-level duplicate keys in JSON text, which JSON.parse silently collapses. */
function duplicateKey(raw: string): string | null {
  const token = /"(?:\\[\s\S]|[^"\\])*"|[{}[\],:]/g;
  let depth = 0;
  let expectKey = false;
  let duplicate: string | null = null;
  const seen = new Set<string>();
  for (const m of raw.matchAll(token)) {
    const t = m[0];
    if (t === "{") { depth++; if (depth === 1) expectKey = true; }
    else if (t === "}") depth--;
    else if (t === "[") depth++;
    else if (t === "]") depth--;
    else if (depth === 1 && t === ",") expectKey = true;
    else if (depth === 1 && t === ":") expectKey = false;
    else if (depth === 1 && expectKey && t.startsWith('"')) {
      const key = JSON.parse(t) as string;
      if (seen.has(key) && duplicate === null) duplicate = key;
      seen.add(key);
      expectKey = false;
    }
  }
  return duplicate;
}

/** Check the model's answer. Anything off is not valid, with the reason; nothing is repaired. */
export function read(question: Question, answer: unknown): ReadResult {
  if (!isRecord(question) || !Array.isArray(question.options)) return { valid: false, reason: "question is not valid" };
  let obj: unknown = answer;
  let duplicate: string | null = null;
  if (typeof answer === "string") {
    duplicate = duplicateKey(answer);
    try { obj = JSON.parse(answer); } catch { return { valid: false, reason: "answer is not valid JSON" }; }
  }
  if (!isRecord(obj)) return { valid: false, reason: "answer is not an object of option scores" };
  if (duplicate !== null) return { valid: false, reason: `option appears more than once: ${duplicate}` };

  const allowed = new Set(question.options.map((o) => o.id));
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (!allowed.has(key)) return { valid: false, reason: `unknown option: ${key}` };
  }
  const scores: Record<string, number> = {};
  let sum = 0;
  for (const o of question.options) {
    if (!Object.prototype.hasOwnProperty.call(obj, o.id)) return { valid: false, reason: `missing option: ${o.id}` };
    const v = obj[o.id];
    if (!finite(v)) return { valid: false, reason: `score for ${o.id} is not a number` };
    if (v < 0 || v > 1) return { valid: false, reason: `score for ${o.id} is outside 0 to 1` };
    scores[o.id] = v;
    sum += v;
  }
  if (Math.abs(sum - 1) > SUM_ALLOWANCE + 1e-9) {
    return { valid: false, reason: `scores add up to ${fmt(sum)}, not 1` };
  }
  return { valid: true, scores };
}

/** Pick the winner when it is sure and clearly ahead; otherwise the safe option. */
export function decide(question: Question, answer: unknown): Decision {
  const safe = question.rule.safe;
  if (!mayUse(question)) return { option: safe, sure: false, decidedByModel: false, reason: `a person decides this: ${question.rule.kind}` }; // checked here too: a caller may forget to ask
  const result = read(question, answer);
  if (!result.valid) {
    return { option: safe, sure: false, decidedByModel: false, reason: result.reason };
  }
  const ranked = question.options
    .map((o) => ({ id: o.id, score: result.scores[o.id]! }))
    .sort((a, b) => b.score - a.score);
  const top = ranked[0]!;
  const second = ranked[1]!;
  if (top.score < question.rule.sure) {
    return { option: safe, sure: false, decidedByModel: false, reason: `not sure: ${fmt(top.score)}, needs ${fmt(question.rule.sure)}` };
  }
  if (top.score - second.score < MARGIN - 1e-9) {
    return { option: safe, sure: false, decidedByModel: false, reason: `not sure: ${fmt(top.score)}, needs 0.1 ahead` };
  }
  return { option: top.id, sure: true, decidedByModel: true, reason: null };
}

/** Only small choices: sort, route, label or order. Every other kind is refused. */
export function mayUse(question: Question): boolean {
  const kind = question && isRecord(question.rule) ? question.rule.kind : undefined;
  if (typeof kind !== "string") return false;
  return KINDS.has(kind.trim().toLowerCase());
}

/** How the model did, judged later by what a person chose. Under 20 records says nothing. */
export function score(records: readonly DecisionRecord[]): Score {
  if (!Array.isArray(records)) throw new Error("records is not a list");
  for (const [i, r] of records.entries()) {
    if (!isRecord(r) || typeof r.option !== "string" || typeof r.chosen !== "string" || typeof r.sure !== "boolean") {
      throw new Error(`record ${i} is not valid`);
    }
  }
  const count = records.length;
  if (count < MIN_RECORDS) return { status: "too few to say", count, need: MIN_RECORDS };
  let rightWhenSure = 0;
  let notSure = 0;
  let sureAndWrong = 0;
  for (const r of records) {
    if (!r.sure) { notSure++; continue; }
    if (r.option === r.chosen) rightWhenSure++;
    else sureAndWrong++;
  }
  const sure = rightWhenSure + sureAndWrong;
  return {
    status: "scored",
    count,
    rightWhenSure,
    notSure,
    sureAndWrong,
    sure,
    rightWhenSureRate: sure === 0 ? null : rightWhenSure / sure,
    notSureRate: notSure / count,
    sureAndWrongRate: sureAndWrong / count,
  };
}
