// Examples for training our own model (runway 317).
// One record per order: its words, files before and after review, faults review found, the verdict and who wrote
// each part. Pure code: no network, no model, no clock. Closed models may never train; people and models known to be open may.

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

// Nobody's words train our model unless we know who they are. A writer is "person: <name>" or "model: <name>".
// A model must be on the open list: a new or oddly spelled name is "not known to be open", never a yes.
const CLOSED = /^(?:claude|opus|sonnet|haiku|fable|mythos|grok|gpt|chatgpt|codex|copilot|gemini|bard)\d*$/;
const OPEN = /^(?:deepseek|hy|hunyuan|qwen|glm|kimi|gemma|llama|mistral|mimo|minimax|nemotron|gptoss)\d*$/;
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

const wordsOf = (s: string): string[] => s.normalize("NFKC").toLowerCase().replace(/\bgpt[-_ ]?oss\b/g, "gptoss").split(/[^a-z0-9]+/).filter(Boolean);
/** Why this writer's words may not train. Null = they may. A closed model anywhere in the line is a no, also beside a person. */
function whyNot(writer: string): string | null {
  const words = wordsOf(writer), closed = words.filter((w) => CLOSED.test(w));
  if (closed.length) return `was written by a closed model: ${shown(writer)}`;
  if (/^\s*person:\s*\S/i.test(writer)) return null;
  if (!/^\s*model:\s*\S/i.test(writer)) return `doesn't say if a person or a model wrote it: ${shown(writer)}`;
  return words.slice(1).some((w) => OPEN.test(w)) ? null : `was written by a model not known to be open: ${shown(writer)}`;
}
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
      const why = whyNot(w);
      if (why) reasons.push(`${part} ${why}`);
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
