/**
 * A mistake becomes a rule, and old rules leave (runway 127, part 1).
 *
 * What a reviewer corrects once is written down; what no longer helps is taken out. Pure code: no network, no model, no
 * clock (the caller passes `now`, in ms). Nothing in Harbor calls it yet. It only proposes: a person decides.
 *
 * Three answers are kept apart everywhere: "not on record" (we were never told), "could not read" (bad input, thrown or
 * named), and "nothing found" (we looked, and it is not there). None of them is turned into another, or into 0.
 */

export const DAY_MS = 86_400_000;
/** A rule not used or broken for longer than this is proposed for removal. Exactly 90 days is still inside. */
export const STALE_DAYS = 90;
/** Seen this many times: make it a check in code. */
export const CHECK_AT = 2;
/** Two rules this alike (0..1) say the same thing. */
export const SAME_AT = 0.6;

export interface Rule {
  id: string;
  /** The rule in one sentence. */
  text: string;
  /** Paths it applies to. Empty = everywhere. */
  where: string[];
  example: string | null;
  /** The comment it came from. */
  link: string;
  /** Links of every later proof of the same rule (the first link may be repeated here). */
  seen?: string[];
  /** A hard rule is never proposed for removal. */
  hard?: boolean;
  /** Name of the check in code that now holds it. */
  check?: string;
  /** When it was written, ms. */
  at?: number;
}
export interface Comment { text: string; link?: string | null; at?: number | null }
export interface Change { link?: string | null; at?: number | null; files?: string[] | null; diff?: string | null }

export type Proposal =
  | { kind: "rule"; rule: Omit<Rule, "id"> }
  | { kind: "not-a-rule"; why: "empty-comment" | "no-link" | "no-change" | "change-before-comment" | "time-not-on-record" }
  /** Touches who may merge, deploy, approve or hold secrets. Only a person writes that. */
  | { kind: "for-a-person"; why: string };

const POWER = /\b(merg\w*|deploy\w*|approv\w*|releas\w*|secrets?|tokens?|api[ -]?keys?|credentials?|permissions?|branch protection|spec gate|MERGE_MEMBERS)\b|\.github\b|\bworkflows?\b/i;
const httpsLink = (s: unknown): s is string => {
  if (typeof s !== "string") return false;
  try { return new URL(s.trim()).protocol === "https:"; } catch { return false; }
};
const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** The first sentence, without "nit:" or "please", capped. */
function oneSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim().replace(/^(nit|suggestion|issue|todo)\s*:\s*/i, "").replace(/^please[, ]+/i, "");
  const m = /^(.+?[.!?])(\s|$)/.exec(flat);
  const s = (m ? m[1]! : flat).trim();
  return s.length > 200 ? `${s.slice(0, 199).trimEnd()}…` : s;
}

/** Up to 5 added lines of the change, as the example. Null when the change has no diff: "no example", not an empty one. */
function exampleOf(diff: string | null | undefined): string | null {
  if (typeof diff !== "string" || !diff.trim()) return null;
  const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1).trimEnd()).filter((l) => l.trim());
  return added.length ? added.slice(0, 5).join("\n").slice(0, 400) : null;
}

/** From a review comment and the change that answered it: a rule, or the reason there is none. */
export function propose(comment: Comment, change: Change | null | undefined): Proposal {
  const text = typeof comment?.text === "string" ? comment.text : "";
  if (!text.trim()) return { kind: "not-a-rule", why: "empty-comment" };
  if (!httpsLink(comment.link)) return { kind: "not-a-rule", why: "no-link" };
  if (!change || (!httpsLink(change.link) && !(change.files?.length) && !change.diff?.trim())) return { kind: "not-a-rule", why: "no-change" };
  if (!num(comment.at) || !num(change.at)) return { kind: "not-a-rule", why: "time-not-on-record" };
  if (change.at < comment.at) return { kind: "not-a-rule", why: "change-before-comment" };
  if (POWER.test(text)) return { kind: "for-a-person", why: "It is about who may merge, deploy, approve or hold secrets. A person writes that rule." };
  const sentence = oneSentence(text);
  if (!sentence) return { kind: "not-a-rule", why: "empty-comment" };
  const where = [...new Set((change.files ?? []).filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()))];
  return { kind: "rule", rule: { text: sentence, where, example: exampleOf(change.diff), link: comment.link.trim(), seen: [comment.link.trim()], at: comment.at } };
}

const STOP = new Set(["a", "an", "the", "is", "are", "be", "to", "of", "in", "on", "it", "that", "this", "and", "or", "you", "we", "should", "must", "always", "please", "do", "does", "when", "for", "with", "has", "have", "then", "so", "as", "at"]);
const NOT = new Set(["not", "never", "no", "dont", "don't", "doesnt", "cannot", "cant", "shouldnt", "mustnt"]);
const SYN: Record<string, string> = { unless: "without", lacking: "without", missing: "without", avoid: "not", stop: "not", prohibit: "not", forbid: "not", skip: "not", green: "pass", passing: "pass", passes: "pass", passed: "pass", succeed: "pass", checks: "check", tests: "test", before: "first", prior: "first" };

function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of String(text ?? "").normalize("NFKC").toLowerCase().replace(/[’']/g, "'").split(/[^\p{L}\p{N}']+/u)) {
    if (!raw) continue;
    let w = NOT.has(raw) ? "not" : raw;
    w = SYN[w] ?? w;
    if (STOP.has(w)) continue;
    if (w.length > 4 && w.endsWith("ing")) w = w.slice(0, -3); else if (w.length > 3 && w.endsWith("ed")) w = w.slice(0, -2); else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    out.add(SYN[w] ?? w);
  }
  return out;
}
/** 0..1: how alike two sentences are. Two empty sets are not alike (nothing was said). */
export function alike(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  if (x.has("not") !== y.has("not")) return 0; // "never X" and "always X" are opposites, however many words they share
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

export type Same =
  | { found: true; rule: Rule; score: number }
  | { found: false; why: "no-rules" | "no-words" | "no-match"; best?: number };

/** The existing rule that already says it, in other words too. Then it is one more proof for that rule, not a new one. */
export function same(rule: { text: string; where?: string[] }, rules: readonly Rule[] | null | undefined): Same {
  if (!Array.isArray(rules) || !rules.length) return { found: false, why: "no-rules" };
  if (!words(rule?.text).size) return { found: false, why: "no-words" };
  let top: Rule | null = null, best = 0;
  for (const r of rules) {
    const s = alike(rule.text, r.text);
    if (s > best) { best = s; top = r; }
  }
  return top && best >= SAME_AT ? { found: true, rule: top, score: best } : { found: false, why: "no-match", best };
}

export interface Strength { count: number; level: "not-on-record" | "once" | "twice" | "more"; makeCheck: boolean; advice: string }
/** How many separate times this was said. Twice or more: make it a check in code. */
export function strength(rule: Pick<Rule, "link" | "seen" | "check">): Strength {
  const proofs = new Set([rule?.link, ...(rule?.seen ?? [])].filter((l): l is string => typeof l === "string" && l.trim() !== "").map((l) => l.trim()));
  const count = proofs.size;
  const level = count === 0 ? "not-on-record" : count === 1 ? "once" : count === 2 ? "twice" : "more";
  const makeCheck = count >= CHECK_AT && !rule?.check;
  const advice = count === 0 ? "No proof on record." : rule?.check ? `Held by check ${rule.check}.` : makeCheck ? "Seen twice or more: make it a check in code." : "Seen once: keep watching.";
  return { count, level, makeCheck, advice };
}

export interface Use { lastUsed?: number | null; lastBroken?: number | null }
export type Uses = Readonly<Record<string, Use>> | null | undefined;
export interface Pruned {
  remove: { id: string; why: "stale" | "file-gone" | "held-by-check"; detail: string }[];
  /** Could not say: no usage record, or no list of files. Never counted as unused. */
  unknown: { id: string; why: "no-usage-record" | "files-not-read" }[];
  keep: string[];
}

/** Rules to take out. It proposes only; a "hard" rule is never on the list. `files` = paths that exist now (null = not read). */
export function prune(rules: readonly Rule[], uses: Uses, now: number, files?: ReadonlySet<string> | null): Pruned {
  if (!num(now)) throw new TypeError("now must be a finite number of milliseconds");
  const out: Pruned = { remove: [], unknown: [], keep: [] };
  const byId = new Map<string, Rule[]>();
  for (const r of rules ?? []) byId.set(String(r.id), [...(byId.get(String(r.id)) ?? []), r]);
  for (const [id, group] of byId) {
    if (group.some((r) => r.hard === true)) { out.keep.push(id); continue; }
    const r = group[0]!;
    if (r.check) { out.remove.push({ id, why: "held-by-check", detail: `check ${r.check} holds it now` }); continue; }
    const paths = r.where.filter((p) => !/[*?[]/.test(p));
    if (paths.length && files) {
      const gone = paths.filter((p) => !files.has(p));
      if (gone.length === paths.length) { out.remove.push({ id, why: "file-gone", detail: `${gone.join(", ")} gone` }); continue; }
    }
    const u = uses && Object.hasOwn(uses, id) ? uses[id] : undefined;
    const stamps = [u?.lastUsed, u?.lastBroken].filter(num);
    if (!u || !stamps.length) { out.unknown.push({ id, why: "no-usage-record" }); continue; }
    const age = now - Math.max(...stamps);
    if (age > STALE_DAYS * DAY_MS) { out.remove.push({ id, why: "stale", detail: `not used or broken for ${Math.floor(age / DAY_MS)} days` }); continue; }
    if (paths.length && !files) { out.unknown.push({ id, why: "files-not-read" }); }
    out.keep.push(id);
  }
  return out;
}

export interface Fit { fits: boolean; lines: number; max: number; moveOut: string[]; stuck: boolean }
const linesOf = (r: Rule): number => Math.max(1, String(r.text ?? "").split("\n").length);

/** Whether the file stays inside `maxLines`, and which rules to move out first (held by a check, then fewest proofs, then oldest). Never a hard one. */
export function fits(rules: readonly Rule[], maxLines: number): Fit {
  if (!Number.isInteger(maxLines) || maxLines < 0) throw new TypeError("maxLines must be a whole number, 0 or more");
  const all = [...(rules ?? [])];
  let lines = all.reduce((n, r) => n + linesOf(r), 0);
  const total = lines;
  if (lines <= maxLines) return { fits: true, lines, max: maxLines, moveOut: [], stuck: false };
  const order = all.filter((r) => r.hard !== true).sort((a, b) =>
    Number(!!b.check) - Number(!!a.check) || strength(a).count - strength(b).count || (a.at ?? Infinity) - (b.at ?? Infinity) || String(a.id).localeCompare(String(b.id)));
  const moveOut: string[] = [];
  for (const r of order) { if (lines <= maxLines) break; moveOut.push(String(r.id)); lines -= linesOf(r); }
  return { fits: false, lines: total, max: maxLines, moveOut, stuck: lines > maxLines };
}
