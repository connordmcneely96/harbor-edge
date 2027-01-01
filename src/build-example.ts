// Examples for training our own model (runway 317).
// One record per order: its words, files before and after review, faults review found, the verdict and who wrote
// each part. Pure code: no network, no model, no clock. Closed makers may never train; open models and people may.

import { scrub } from "./attempts";
import { looksLikeKey } from "./agent-records";

export type Verdict = "used" | "fixed" | "refused";
export type Files = Record<string, string>;
export interface By {
  order?: string | null;
  patch?: string | null;
  review?: string | null;
  /** Whether the source repo is public. Missing or null = not on record. */
  repoPublic?: boolean | null;
}
export interface ExampleRecord {
  order: string;
  patch: Files;
  review: Files;
  faults: string[];
  verdict: Verdict;
  by: { order: string; patch: string; review: string };
  repoPublic: boolean | null;
}
export type Made = { ok: true; record: ExampleRecord } | { ok: false; why: string };
export type Trainable = { yes: boolean; reasons: string[] };

// Fixed list of closed makers: matched as whole words, any case or spacing.
const CLOSED_MAKERS = ["Claude", "Grok", "GPT", "Gemini"] as const;
const NOT_ON_RECORD = "not on record";

const oneLine = (s: string): string => scrub(s, s.length);

function writerOf(v: unknown): string | null {
  if (v === undefined || v === null) return NOT_ON_RECORD;
  if (typeof v !== "string") return null;
  const t = looksLikeKey(v) ? oneLine(v) : v.replace(/\s+/g, " ").trim();
  return t ? t : NOT_ON_RECORD;
}

function readFiles(v: unknown, what: string): { ok: true; files: Files } | { ok: false; why: string } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, why: `could not read the ${what} files` };
  const entries: [string, string][] = [];
  for (const [path, text] of Object.entries(v as Record<string, unknown>)) {
    if (!path.trim()) return { ok: false, why: `the ${what} has a file with no name` };
    if (typeof text !== "string") return { ok: false, why: `could not read file ${path} in the ${what}` };
    if (looksLikeKey(path) || looksLikeKey(text)) return { ok: false, why: `the file ${path} holds something that looks like a key` };
    entries.push([path, text]);
  }
  return { ok: true, files: Object.fromEntries(entries) };
}

export function example(order: unknown, patch: unknown, review: unknown, verdict: unknown, by: unknown): Made {
  if (typeof order !== "string") return { ok: false, why: "could not read the order" };
  let text: string;
  if (/[\r\n]/.test(order)) {
    if (looksLikeKey(order)) return { ok: false, why: "the order holds something that looks like a key" };
    text = order;
  } else text = oneLine(order);

  const p = readFiles(patch, "patch");
  if (!p.ok) return p;
  if (!review || typeof review !== "object" || Array.isArray(review)) return { ok: false, why: "could not read the review" };
  const rv = review as { files?: unknown; faults?: unknown };
  const r = readFiles(rv.files, "review");
  if (!r.ok) return r;
  if (!Array.isArray(rv.faults)) return { ok: false, why: "could not read the review's faults" };
  const faults: string[] = [];
  for (const f of rv.faults) {
    if (typeof f !== "string") return { ok: false, why: "could not read a fault the review found" };
    faults.push(oneLine(f));
  }
  if (verdict !== "used" && verdict !== "fixed" && verdict !== "refused") {
    return { ok: false, why: "could not read the verdict (use used, fixed or refused)" };
  }

  let who: Record<string, unknown> = {};
  let repoPublic: boolean | null = null;
  if (by !== undefined && by !== null) {
    if (typeof by !== "object" || Array.isArray(by)) return { ok: false, why: "could not read who wrote each part" };
    who = by as Record<string, unknown>;
    if (who.repoPublic !== undefined && who.repoPublic !== null) {
      if (typeof who.repoPublic !== "boolean") return { ok: false, why: "could not read whether the repo is public" };
      repoPublic = who.repoPublic;
    }
  }
  const writers = { order: "", patch: "", review: "" };
  for (const part of ["order", "patch", "review"] as const) {
    const w = writerOf(who[part]);
    if (w === null) return { ok: false, why: `could not read who wrote the ${part}` };
    writers[part] = w;
  }
  return { ok: true, record: { order: text, patch: p.files, review: r.files, faults, verdict, by: writers, repoPublic } };
}

const wordsOf = (s: string): Set<string> => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const closedIn = (writer: string): string[] => {
  const words = wordsOf(writer);
  return CLOSED_MAKERS.filter((m) => words.has(m.toLowerCase()));
};
const shown = (s: string): string => s.replace(/\s+/g, " ").trim();

export function mayTrain(record: unknown): Trainable {
  if (!record || typeof record !== "object" || Array.isArray(record)) return { yes: false, reasons: ["the record could not be read"] };
  const rec = record as { by?: unknown; repoPublic?: unknown };
  const reasons: string[] = [];
  if (rec.by === undefined || rec.by === null) {
    for (const part of ["order", "patch", "review"] as const) reasons.push(`${part}: writer is not on record`);
  } else if (typeof rec.by !== "object" || Array.isArray(rec.by)) {
    reasons.push("who wrote each part could not be read");
  } else {
    for (const part of ["order", "patch", "review"] as const) {
      const w = (rec.by as Record<string, unknown>)[part];
      if (w === undefined || w === null || (typeof w === "string" && !w.trim())) { reasons.push(`${part}: writer is not on record`); continue; }
      if (typeof w !== "string") { reasons.push(`${part}: writer could not be read`); continue; }
      if (w.trim().toLowerCase() === NOT_ON_RECORD) { reasons.push(`${part}: writer is not on record`); continue; }
      const closed = closedIn(w);
      if (closed.length) reasons.push(`${part} was written by ${closed.join(" and ")} (a closed model): ${shown(w)}`);
    }
  }
  if (rec.repoPublic === false) reasons.push("the repo is not public");
  else if (rec.repoPublic === undefined || rec.repoPublic === null) reasons.push("whether the repo is public is not on record");
  else if (rec.repoPublic !== true) reasons.push("whether the repo is public could not be read");
  return { yes: reasons.length === 0, reasons };
}

export function lines(records: unknown): string {
  if (!Array.isArray(records)) return "Could not read the examples.";
  if (!records.length) return "no examples yet";
  const out: string[] = [];
  const no: string[] = [];
  let train = 0;
  records.forEach((r, i) => {
    out.push(JSON.stringify(r) ?? "null");
    const m = mayTrain(r);
    if (m.yes) train++;
    else no.push(`#${i + 1} ${m.reasons.join("; ")}`);
  });
  const n = records.length;
  const head = `${n} example${n === 1 ? "" : "s"} · ${train} may train`;
  out.push(no.length ? `${head} · ${no.length} may not: ${no.join(" | ")}` : head);
  return out.join("\n");
}
