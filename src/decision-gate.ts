// Typed decision gate (runway 209, part 1, #346): check a model's answer before anything acts on it.
//
// raw is JSON text: {"value": ..., "confidence": 0..1, "reason": "..."} . Use "reasons" for a list of reasons instead.
// Pure code: no model, no network, no storage and no clock.

interface Rules {
  /** The action this decision is about, set by the caller. */
  readonly action?: string;
  /** The caller marks any other action a person must take. */
  readonly personMustTake?: boolean;
}

export type DecisionShape =
  | (Rules & { readonly kind: "choice"; readonly options: readonly string[] })
  | (Rules & { readonly kind: "score"; readonly min: number; readonly max: number })
  | (Rules & { readonly kind: "yes-no" });

export type DecisionValue = string | number | boolean;

interface Details {
  readonly confidence: number | null;
  readonly floor: number | null;
  /** The model's reasons, already plain words. They never change the decision. */
  readonly modelReason: string;
}

export type Decision =
  | (Details & { readonly status: "decided"; readonly value: DecisionValue; readonly confidence: number; readonly floor: number })
  | (Details & { readonly status: "review"; readonly reason: string; readonly proposed: DecisionValue | null });

export const MIN_FLOOR = 0.5;
export const MAX_REASON = 200;

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function isRecord(x: unknown): x is Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const p = Object.getPrototypeOf(x);
  return p === Object.prototype || p === null;
}

// Common look-alike letters, used only to recognise actions that a person must take.
const LOOKALIKES: Record<string, string> = {
  "а": "a", "с": "c", "ԁ": "d", "е": "e", "һ": "h", "і": "i", "ј": "j", "к": "k", "ӏ": "l", "м": "m", "о": "o",
  "р": "p", "ѕ": "s", "т": "t", "у": "y", "х": "x", "ɡ": "g", "α": "a", "ε": "e", "ι": "i", "κ": "k", "ν": "v",
  "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "γ": "y",
};

function wordsOf(s: string): string[] {
  const t = s.normalize("NFKC")
    .replace(/[\p{Cf}\p{M}]/gu, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return Array.from(t, (c) => own(LOOKALIKES, c) ? LOOKALIKES[c]! : c)
    .join("")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Whether a name is, or names, an action that only a person takes. */
function personAction(s: string): boolean {
  const w = wordsOf(s);
  const direct = /^(?:merge|merges|merged|merging|deploy|deploys|deployed|deploying|deployment|deployments|redeploy|redeploys|redeployed|redeploying|spend|spends|spending|spent|delete|deletes|deleted|deleting|deletion|deletions)$/;
  if (w.some((x) => direct.test(x))) return true;
  const send = w.some((x) => /^(?:send|sends|sent|sending)$/.test(x));
  const outside = w.some((x) => /^(?:outside|external|externally|outward|outwards)$/.test(x));
  if (send && outside) return true;
  const change = w.some((x) => /^(?:change|changes|changed|changing|edit|edits|edited|editing|update|updates|updated|updating|modify|modifies|modified|modifying|alter|alters|altered|altering)$/.test(x));
  const rule = w.some((x) => /^(?:rule|rules|ruleset|rulesets)$/.test(x));
  if (change && rule) return true;
  return /^(?:sendoutside|sendexternal|sendexternally|changearule|changerule|changerules|changeruleset)$/.test(w.join(""));
}

/** Plain words on one line, at most 200 characters, never splitting a surrogate pair. */
export function plainWords(text: unknown): string {
  if (typeof text !== "string") return "";
  const s = text.normalize("NFKC")
    .replace(/[\p{Cf}\p{Cs}]/gu, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > MAX_REASON) break;
    out += ch;
  }
  return out.trim();
}

/** An exact decimal, so rounding cannot move an answer across a limit. */
interface Decimal { sign: number; digits: string; exp: bigint }

function decimal(s: string): Decimal {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) throw new Error("not a decimal");
  const all = m[2]! + (m[3] ?? "");
  const first = all.search(/[1-9]/);
  if (first < 0) return { sign: 0, digits: "", exp: 0n };
  let end = all.length;
  while (end > first + 1 && all[end - 1] === "0") end--;
  return {
    sign: m[1] ? -1 : 1,
    digits: all.slice(first, end),
    exp: BigInt(m[2]!.length - first) + BigInt(m[4] ?? "0"),
  };
}

function compare(a: Decimal, b: Decimal): number {
  if (a.sign !== b.sign) return a.sign < b.sign ? -1 : 1;
  if (a.sign === 0) return 0;
  let c = 0;
  if (a.exp !== b.exp) c = a.exp < b.exp ? -1 : 1;
  else if (a.digits !== b.digits) {
    // Both are stripped of trailing zeros; compare character by character without allocating padding.
    const n = Math.max(a.digits.length, b.digits.length);
    for (let i = 0; i < n; i++) {
      const x = a.digits[i] ?? "0", y = b.digits[i] ?? "0";
      if (x !== y) { c = x < y ? -1 : 1; break; }
    }
  }
  return a.sign < 0 ? -c : c;
}

const ZERO = decimal("0"), ONE = decimal("1");

interface Scanned {
  duplicate: string | null;
  /** Original text of each top-level number. */
  numbers: Map<string, string>;
}

/** Scan text that JSON.parse has already accepted. */
function scan(raw: string): Scanned {
  const re = /"(?:\\[\s\S]|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\],:]|[A-Za-z]+/g;
  const stack: (Set<string> | null)[] = [];
  const numbers = new Map<string, string>();
  let duplicate: string | null = null;
  let key: string | null = null;
  let expectKey = false;
  for (const m of raw.matchAll(re)) {
    const t = m[0];
    if (t === "{" || t === "[") {
      stack.push(t === "{" ? new Set<string>() : null);
      if (stack.length === 1 && t === "{") expectKey = true;
      continue;
    }
    if (t === "}" || t === "]") { stack.pop(); continue; }
    if (t === ",") {
      if (stack.length === 1 && stack[0]) expectKey = true;
      continue;
    }
    if (t === ":") continue;
    if (t.startsWith('"')) {
      let j = m.index! + t.length;
      while (j < raw.length && (raw[j] === " " || raw[j] === "\t" || raw[j] === "\n" || raw[j] === "\r")) j++;
      const top = stack[stack.length - 1];
      if (raw[j] === ":" && top) {
        const k = JSON.parse(t) as string;
        if (top.has(k) && duplicate === null) duplicate = k;
        top.add(k);
        if (stack.length === 1) { key = k; expectKey = false; }
      }
      continue;
    }
    if (stack.length === 1 && stack[0] && !expectKey && key !== null && (t[0] === "-" || (t[0]! >= "0" && t[0]! <= "9"))) {
      numbers.set(key, t);
    }
  }
  return { duplicate, numbers };
}

type Snapshot =
  | ({ kind: "choice"; options: string[] } & { action?: string; person: boolean })
  | ({ kind: "score"; min: number; max: number } & { action?: string; person: boolean })
  | ({ kind: "yes-no" } & { action?: string; person: boolean });

function readShape(shape: unknown): Snapshot | null {
  if (!isRecord(shape)) return null;
  const keys = Object.keys(shape);
  const get = (k: string): unknown => own(shape, k) ? shape[k] : undefined;
  const kind = get("kind");
  const allowed = ["kind", "action", "personMustTake"];
  if (kind === "choice") allowed.push("options");
  else if (kind === "score") allowed.push("min", "max");
  else if (kind !== "yes-no") return null;
  if (keys.some((k) => !allowed.includes(k))) return null;
  const rules: { action?: string; person: boolean } = { person: false };
  if (own(shape, "personMustTake") && shape.personMustTake !== undefined) {
    if (typeof shape.personMustTake !== "boolean") return null;
    rules.person = shape.personMustTake;
  }
  if (own(shape, "action") && shape.action !== undefined) {
    if (typeof shape.action !== "string" || !shape.action.trim()) return null;
    rules.action = shape.action;
  }
  if (kind === "choice") {
    const list = get("options");
    if (!Array.isArray(list) || list.length === 0) return null;
    const options: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const o: unknown = list[i];
      if (typeof o !== "string" || !o.trim() || seen.has(o)) return null;
      seen.add(o);
      options.push(o);
    }
    return { kind, options, ...rules };
  }
  if (kind === "score") {
    const min = get("min"), max = get("max");
    if (!finite(min) || !finite(max) || min > max) return null;
    return { kind, min, max, ...rules };
  }
  return { kind: "yes-no", ...rules };
}

function namesSeveral(value: string, options: readonly string[]): boolean {
  const text = " " + wordsOf(value).join(" ") + " ";
  let count = 0;
  const seen = new Set<string>();
  for (const o of options) {
    const w = wordsOf(o).join(" ");
    if (!w || seen.has(w)) continue;
    seen.add(w);
    if (text.includes(" " + w + " ") && ++count >= 2) return true;
  }
  return false;
}

/**
 * Check a model's JSON answer. The floor is required and must be a number from 0.5 to 1.
 * Anything unclear goes to a person.
 */
export function readDecision(shape: DecisionShape, raw: string, floor?: number): Decision {
  const validFloor = finite(floor) && floor >= MIN_FLOOR && floor <= 1;
  let confidence: number | null = null;
  let proposed: DecisionValue | null = null;
  let modelReason = "";
  const shownFloor = validFloor ? floor as number : null;
  const review = (reason: string): Decision => ({ status: "review", reason, proposed, confidence, floor: shownFloor, modelReason });
  try {
    if (!validFloor) {
      // Still read nothing as decided: a missing or broken floor reviews everything.
      return review(floor === undefined || floor === null ? "no confidence floor was given" : "the confidence floor is broken");
    }

    if (typeof raw !== "string") return review("the answer is not valid JSON");
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return review("the answer is not valid JSON"); }
    if (!isRecord(parsed)) return review("the answer is not a JSON object");

    const answer = parsed;
    const scanned = scan(raw);
    const get = (k: string): unknown => own(answer, k) ? answer[k] : undefined;
    const value = get("value");
    if (typeof value === "string" || typeof value === "boolean" || finite(value)) proposed = typeof value === "number" && value === 0 ? 0 : value;

    if (own(answer, "reason") && typeof answer.reason === "string") modelReason = plainWords(answer.reason);
    else if (own(answer, "reasons") && Array.isArray(answer.reasons) && answer.reasons.every((r) => typeof r === "string")) modelReason = plainWords(answer.reasons.join(" "));

    const c = get("confidence");
    const cText = scanned.numbers.get("confidence");
    let confidenceProblem: string | null = null;
    if (c === undefined || c === null) confidenceProblem = "the answer has no confidence";
    else if (!finite(c)) confidenceProblem = "the confidence is not a finite number";
    else {
      const d = decimal(cText ?? String(c));
      if (compare(d, ZERO) < 0 || compare(d, ONE) > 0) confidenceProblem = "the confidence is outside 0 to 1";
      else confidence = c === 0 ? 0 : c;
    }

    if (scanned.duplicate !== null) {
      return review(scanned.duplicate === "value" ? "the answer names its value more than once" : "the answer repeats a field");
    }

    const s = readShape(shape);
    if (!s) return review("the decision shape is broken");

    if (Array.isArray(value)) {
      return review(value.length > 1 ? "the answer names two or more options" : "the value is not a single answer");
    }

    const keys = Object.keys(answer);
    if (keys.some((k) => ["choice", "choices", "option", "options", "values", "score", "answer", "second"].includes(k))) {
      return review("the answer names another option or value");
    }
    if (keys.some((k) => !["value", "confidence", "reason", "reasons"].includes(k))) {
      return review("the answer has an unknown field");
    }
    if (own(answer, "reason") && own(answer, "reasons")) return review("the answer gives reasons twice");
    if (own(answer, "reason") && typeof answer.reason !== "string") return review("the model's reason is not text");
    if (own(answer, "reasons") && !(Array.isArray(answer.reasons) && answer.reasons.every((r) => typeof r === "string"))) {
      return review("the model's reasons are not text");
    }

    if (s.kind === "choice") {
      if (typeof value !== "string") return review("the value is not one option from the list");
      if (!s.options.includes(value)) {
        return review(namesSeveral(value, s.options) ? "the answer names two or more options" : "the option is not on the list");
      }
    } else if (s.kind === "score") {
      if (!finite(value)) return review("the score is not a finite number");
      const d = decimal(scanned.numbers.get("value") ?? String(value));
      if (compare(d, decimal(String(s.min))) < 0 || compare(d, decimal(String(s.max))) > 0) return review("the score is outside the range");
    } else if (typeof value !== "boolean") {
      return review("the answer is not yes or no");
    }

    if (confidenceProblem) return review(confidenceProblem);
    if (confidence === null) return review("the answer has no confidence");
    const f = floor as number;
    if (compare(decimal(cText ?? String(confidence)), decimal(String(f))) < 0) return review("the confidence is under the floor");

    if (s.person || (s.action !== undefined && personAction(s.action)) || (s.kind === "choice" && typeof value === "string" && personAction(value))) {
      return review("a person must take this action");
    }
    return { status: "decided", value: proposed as DecisionValue, confidence, floor: f, modelReason };
  } catch {
    return { status: "review", reason: "the decision could not be read", proposed: null, confidence: null, floor: shownFloor, modelReason: "" };
  }
}

function shownValue(v: unknown): string {
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (finite(v)) return String(v);
  if (typeof v === "string") return plainWords(v) || "unnamed";
  return "none";
}

function shownNumber(v: unknown): string {
  return finite(v) ? String(v) : "none";
}

/** One line: the option, the confidence, the floor, and the model's reasons as data. */
export function explain(decision: Decision): string {
  try {
    if (!isRecord(decision) || (decision.status !== "decided" && decision.status !== "review")) {
      return "review: option none; confidence none; floor none; a person decides";
    }
    const decided = decision.status === "decided";
    const option = shownValue(decided ? decision.value : decision.proposed);
    let line = (decided ? "decided" : "review") + ": option " + option +
      "; confidence " + shownNumber(decision.confidence) + "; floor " + shownNumber(decision.floor);
    if (!decided) line += "; why " + (plainWords(decision.reason) || "a person decides");
    const reason = plainWords(decision.modelReason);
    if (reason) line += "; model reasons (data): " + reason;
    return line;
  } catch {
    return "review: option none; confidence none; floor none; a person decides";
  }
}
