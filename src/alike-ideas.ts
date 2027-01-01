// Alike ideas (runway 309): saved ideas that are like one, why, how they relate, and where their sprint is.
//
// Pure code: no network, no model, no clock. Field names in Idea, RelationRecord and Sprint are the only names read.
// A private idea is visible only when `owner` equals `reader`; it is not listed or counted for anyone else.
// "could not read" (unreadable input), "no sprint" (nothing there) and "not on record" (no relation) stay apart.

export interface Idea {
  id: string;
  title: string;
  summary?: string;
  tags?: string[];
  owner?: string;
  private?: boolean;
  links?: string[];
  sprint?: string | null;
  /** A list of numbers standing for its meaning (made elsewhere). */
  embedding?: number[];
}

export interface AlikeMatch {
  idea: Idea;
  /** 1 for the same link, cosine similarity for meaning, shared word count for words. */
  score: number;
  /** "same link", "shares: offline, phone", or "close in meaning". */
  why: string;
}

export const NOTHING_LIKE = "Nothing like it yet";
const MEANING_MIN = 0.35;
const WORDS_MIN = 2;

const SMALL = new Set(
  "a an the and or but of to in on at by for with from as is are was were be been being it its this that these those i me my we us our you your he she they them their his her not no so if then than too very can could should would will just about into over after before up down out off per via do does did done have has had how what when where which who why".split(" "),
);

function tokens(text: unknown): string[] {
  if (typeof text !== "string") return [];
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function ideaWords(idea: Idea): Set<string> {
  const out = new Set<string>();
  const parts: unknown[] = [idea.title, idea.summary, ...(Array.isArray(idea.tags) ? idea.tags : [])];
  for (const p of parts) for (const w of tokens(p)) if (!SMALL.has(w)) out.add(w);
  return out;
}

function address(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.protocol = "https:";
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
  u.host = u.host.replace(/^www\./, "");
  u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  return u.href;
}

function addresses(idea: Idea): Set<string> {
  const out = new Set<string>();
  for (const link of Array.isArray(idea.links) ? idea.links : []) {
    const a = address(link);
    if (a) out.add(a);
  }
  return out;
}

function vector(v: unknown): number[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  if (!v.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (!v.some((n) => n !== 0)) return null;
  return v as number[];
}

function cosine(a: number[], b: number[]): number | null {
  if (a.length !== b.length) return null;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
  }
  if (!(aa > 0) || !(bb > 0)) return null;
  const s = dot / Math.sqrt(aa * bb);
  return Number.isFinite(s) ? s : null;
}

function visible(idea: Idea, reader: unknown): boolean {
  if (!idea.private) return true;
  return typeof idea.owner === "string" && idea.owner !== "" && idea.owner === reader;
}

/**
 * Ideas most like `idea` first, at most `max` (five by default). With usable numbers on both,
 * cosine similarity; otherwise shared words in title, summary and tags. Same link always comes first.
 */
export function alike(idea: Idea, others: readonly Idea[], reader: string | null | undefined, max = 5): AlikeMatch[] {
  if (!idea || typeof idea !== "object" || !visible(idea, reader) || !Array.isArray(others)) return [];
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 5;
  if (limit === 0) return [];
  const mineLinks = addresses(idea), mineWords = ideaWords(idea), mineVector = vector(idea.embedding);
  const found: (AlikeMatch & { group: number; order: number })[] = [];
  others.forEach((other, order) => {
    if (!other || typeof other !== "object" || typeof other.id !== "string" || !other.id) return;
    if (idea.id && other.id === idea.id) return;
    if (!visible(other, reader)) return;
    if ([...addresses(other)].some((a) => mineLinks.has(a))) {
      found.push({ idea: other, score: 1, why: "same link", group: 0, order });
      return;
    }
    const theirVector = vector(other.embedding);
    if (mineVector && theirVector && mineVector.length === theirVector.length) {
      const sim = cosine(mineVector, theirVector);
      if (sim !== null) {
        if (sim >= MEANING_MIN) found.push({ idea: other, score: sim, why: "close in meaning", group: 1, order });
        return;
      }
    }
    const theirWords = ideaWords(other);
    const shared = [...mineWords].filter((w) => theirWords.has(w)).sort();
    if (shared.length >= WORDS_MIN) {
      found.push({ idea: other, score: shared.length, why: `shares: ${shared.join(", ")}`, group: 2, order });
    }
  });
  found.sort((a, b) => a.group - b.group || b.score - a.score || a.order - b.order);
  return found.slice(0, limit).map(({ idea, score, why }) => ({ idea, score, why }));
}

export type RelationKind = "added by a person" | "cited" | "suggested";

export interface RelationRecord {
  kind?: RelationKind;
  /** A person's answer to a suggestion; either one is kept and wins for good. */
  answer?: "yes" | "no";
}

const RELATION_KINDS = new Set<string>(["added by a person", "cited", "suggested"]);

function readRelation(x: unknown): { kind?: RelationKind; answer?: "yes" | "no"; bad: boolean } {
  if (x === null || x === undefined) return { bad: false };
  if (typeof x !== "object" || Array.isArray(x)) return { bad: true };
  const r = x as Record<string, unknown>;
  const kind = r.kind, answer = r.answer;
  if (kind !== undefined && (typeof kind !== "string" || !RELATION_KINDS.has(kind))) return { bad: true };
  if (answer !== undefined && answer !== "yes" && answer !== "no") return { bad: true };
  return { kind: kind as RelationKind | undefined, answer: answer as "yes" | "no" | undefined, bad: false };
}

/**
 * How a and b relate, or null when there is none on record. "refused" and "could not read" are their own answers. A suggestion is always returned as
 * "suggested". A person's no refuses it for good; a person's yes keeps it (still marked suggested).
 */
export function relation(a: RelationRecord | null | undefined, b: RelationRecord | null | undefined): RelationKind | "refused" | "could not read" | null {
  const left = readRelation(a), right = readRelation(b);
  if (left.answer === "no" || right.answer === "no") return "refused"; // not null: the caller must not suggest it again
  if (left.bad || right.bad) return "could not read";
  if (left.answer === "yes") return left.kind ?? right.kind ?? null;
  const kinds = [left.kind, right.kind].filter((k): k is RelationKind => k !== undefined);
  if (kinds.includes("added by a person")) return "added by a person";
  if (kinds.includes("cited")) return "cited";
  if (kinds.includes("suggested")) return "suggested";
  return null;
}

export interface Sprint {
  id: string;
  /** Harbor's sprint status: done, built, part, review, building, todo, hold, skip. */
  status: string;
}

export type SprintState = "done" | "being built" | "waiting" | "no sprint" | "could not read";

const BUILDING = new Set(["building", "built", "part", "review", "being built"]);
const WAITING = new Set(["todo", "hold", "skip", "waiting"]);

/** Where the idea's sprint stands; an unreadable sprint is "could not read", never "no sprint". */
export function sprintState(idea: Pick<Idea, "sprint"> | null | undefined, sprints: unknown): SprintState {
  if (!idea || typeof idea !== "object") return "could not read";
  const id = idea.sprint;
  if (id === undefined || id === null || id === "") return "no sprint";
  if (typeof id !== "string") return "could not read";
  if (!Array.isArray(sprints)) return "could not read";
  const hits = sprints.filter((s) => s !== null && typeof s === "object" && (s as Partial<Sprint>).id === id);
  if (!hits.length) return "could not read"; // the idea names a sprint that is not on this list: that is not the same as having none
  if (hits.length > 1) return "could not read";
  const status = (hits[0] as Partial<Sprint>).status;
  if (typeof status !== "string") return "could not read";
  const s = status.trim().toLowerCase();
  if (s === "done") return "done";
  if (BUILDING.has(s)) return "being built";
  if (WAITING.has(s)) return "waiting";
  return "could not read";
}
