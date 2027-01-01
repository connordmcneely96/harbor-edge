// Examples for training our own model (runway 317).
// One record per order: its words, files before and after review, faults review found, the verdict and who wrote
// each part. Pure code: no network, no model, no clock. Closed models may never train; people and models known to be open may.

import { scrub } from "./attempts";
import { looksLikeKey } from "./agent-records";
import { missingSettings, sha256, signRequest, StoreError, type S3Env } from "./room-record";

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

// ── Part 2: keeping them (runway 317, part 2) ──────────────────────────────────────────────────────────────────────────
// A closed pull request from a train order becomes one file in the private bucket. Nothing is trained and nothing leaves.

export const MAX_BYTES = 400 * 1024;
export const EXAMPLES_PREFIX = "build-examples/";
export type Send = (r: Request) => Promise<Response>;
/** `put` says whether the file was new. It never overwrites: a second event for the same pull request is "exists". */
export interface ExampleStore {
  put(name: string, text: string): Promise<"stored" | "exists">;
  get(name: string): Promise<string | null>;
  list(): Promise<string[]>;
}
/** One file per pull request. The hash keeps two odd repo names that read alike from sharing a file. */
export function exampleName(repo: string, pr: number): string | null {
  if (typeof repo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repo) || !Number.isInteger(pr) || pr < 1) return null;
  const slug = repo.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "repo";
  return `${slug}-${sha256(repo).slice(0, 8)}-pr${pr}.json`;
}

export function exampleStore(env: S3Env, send: Send = (r) => fetch(r), now: () => number = Date.now): ExampleStore {
  const missing = missingSettings(env);
  if (missing.length) throw new StoreError("not set up", `${missing.join(", ")} not set`);
  let base: URL;
  try { base = new URL(env.BLOBS_S3_ENDPOINT!.trim()); } catch { throw new StoreError("not set up", "BLOBS_S3_ENDPOINT is not an address"); }
  if (base.protocol !== "https:") throw new StoreError("not set up", "BLOBS_S3_ENDPOINT is not an https address");
  const root = `${base.origin}/${encodeURIComponent(env.BLOBS_S3_BUCKET!.trim())}`;
  async function call(method: "GET" | "PUT", key: string, query: Record<string, string> = {}, body?: string, extra?: Record<string, string>) {
    const url = new URL(key ? `${root}/${key.split("/").map(encodeURIComponent).join("/")}` : root);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const headers = await signRequest({ method, url, accessKey: env.BLOBS_S3_ACCESS_KEY_ID!.trim(), secretKey: env.BLOBS_S3_SECRET_ACCESS_KEY!.trim(), region: "auto", payloadHash: sha256(body ?? ""), at: new Date(now()), extra });
    let res: Response;
    try { res = await send(new Request(url.toString(), { method, headers, redirect: "manual", ...(body === undefined ? {} : { body: new TextEncoder().encode(body) }) })); }
    catch { throw new StoreError("no answer", "could not connect"); }
    const text = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) throw new StoreError("refused", `HTTP ${res.status}`);
    if (res.status === 404 && /NoSuchBucket/.test(text)) throw new StoreError("not set up", "the bucket does not exist");
    return { status: res.status, text };
  }
  const bad = (status: number) => new StoreError("no answer", `HTTP ${status}`);
  return {
    async put(name, text) {
      const r = await call("PUT", EXAMPLES_PREFIX + name, {}, text, { "if-none-match": "*" });
      if (r.status === 412) return "exists";
      if (r.status < 200 || r.status > 299) throw bad(r.status);
      return "stored";
    },
    async get(name) {
      const r = await call("GET", EXAMPLES_PREFIX + name);
      if (r.status === 404) return null;
      if (r.status !== 200) throw bad(r.status);
      return r.text;
    },
    async list() {
      const names: string[] = [];
      let token = "";
      for (let page = 0; page < 20; page++) {
        const r = await call("GET", "", { "list-type": "2", prefix: EXAMPLES_PREFIX, ...(token ? { "continuation-token": token } : {}) });
        if (r.status !== 200) throw bad(r.status);
        for (const m of r.text.matchAll(/<Key>([^<]*)<\/Key>/g)) if (m[1]!.startsWith(EXAMPLES_PREFIX)) names.push(m[1]!.slice(EXAMPLES_PREFIX.length));
        const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(r.text)?.[1];
        if (!/<IsTruncated>true<\/IsTruncated>/.test(r.text)) return names;
        if (!next) throw new StoreError("no answer", "the list did not say where it goes on");
        token = next.replace(/&amp;/g, "&");
      }
      throw new StoreError("no answer", "the list is longer than 20 pages");
    },
  };
}

/** A writer the text itself names: a line "Review by: person: Ada" or "Patch by: model: DeepSeek". Anything else is not on record. */
function marked(text: unknown, part: "order" | "patch" | "review"): string | null {
  if (typeof text !== "string") return null;
  const m = new RegExp(`^\\s*${part} by:\\s*((?:person|model):\\s*\\S.*)$`, "im").exec(text);
  return m ? m[1]!.trim() : null;
}
/** Our free builder's pull requests say so in one fixed line. */
function freeBuilder(text: unknown): string | null {
  const m = typeof text === "string" ? /^Built by the free builder \(([^,()\n]{2,60})[,)]/m.exec(text) : null;
  return m ? `model: ${m[1]!.trim()}` : null;
}
/** What review changed, from the pull request's own text: the bullets under a heading that says review. Null = no such part. */
export function faultsOf(body: unknown): string[] | null {
  if (typeof body !== "string") return null;
  let inside = false, found = false;
  const out: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s{0,3}#{1,6}\s/.test(line)) { inside = /review/i.test(line); found ||= inside; continue; }
    const b = inside ? /^\s*[-*]\s+(.+)$/.exec(line) : null;
    if (b) out.push(b[1]!.trim());
  }
  return found ? out : null;
}

export interface KeepInput { repo: string; pr: number; merged: boolean; repoPublic: boolean | null; issue: number; prBody: string | null; headSha: string | null; mergeSha: string | null }
export type Kept = { kind: "kept" | "exists"; may: boolean } | { kind: "skipped"; why: string } | { kind: "retry"; why: string };
type Read = (path: string) => Promise<unknown>;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
/** A lost answer, a limit or a server error is tried again later. A plain no is a reason. */
export function shouldRetry(err: unknown): boolean {
  if (err instanceof StoreError) return err.kind === "no answer";
  const s = String(err), code = Number(/ → (\d{3})\b/.exec(s)?.[1]);
  return !(code >= 400 && code < 500) || code === 408 || code === 429 || (code === 403 && /rate limit|abuse|secondary/i.test(s));
}
function patchesOf(list: unknown, what: string): Files | string {
  if (!Array.isArray(list)) return `could not read the ${what} files`;
  const out: Files = {};
  for (const f of list) {
    const o = obj(f);
    if (!o || typeof o.filename !== "string") return `could not read a file in the ${what}`;
    if (o.filename === "setup.sh") continue; // only copies of the src files
    out[o.filename] = typeof o.patch === "string" ? o.patch : "(no text change on record)";
  }
  return out;
}

/** Everything for one closed pull request. Throws only when something should be tried again; the caller then keeps it in the queue. */
export async function keepExample(i: KeepInput, read: Read, store: ExampleStore): Promise<Kept> {
  try {
    if (i.repoPublic !== true) return { kind: "skipped", why: i.repoPublic === false ? "the repo is not public" : "whether the repo is public is not on record" };
    const name = exampleName(i.repo, i.pr);
    if (!name) return { kind: "skipped", why: "could not read the repo or pull request number" };
    if (!Number.isInteger(i.issue) || i.issue < 1) return { kind: "skipped", why: "no order is linked to this pull request" };
    const issue = obj(await read(`/repos/${i.repo}/issues/${i.issue}`));
    if (!issue) return { kind: "skipped", why: "could not read the order" };
    const labels = Array.isArray(issue.labels) ? issue.labels.map((l) => String(obj(l)?.name ?? l).toLowerCase()) : [];
    if (!labels.includes("train")) return { kind: "skipped", why: "not a train order" };
    const engine = labels.find((l) => l.startsWith("engine:"))?.slice(7).trim();
    // Our batches stack: a branch also holds the pull requests before it. What is this one's own is read from the merge itself:
    // its change against main as it was just before, and the commits main did not have yet.
    const merged = i.merged && i.mergeSha ? obj(await read(`/repos/${i.repo}/commits/${i.mergeSha}`)) : null;
    const parents = Array.isArray(merged?.parents) ? merged.parents.map((p) => obj(p)?.sha) : [];
    const before = parents.length === 2 && typeof parents[0] === "string" ? parents[0] : null;
    const commits = before && i.headSha ? obj(await read(`/repos/${i.repo}/compare/${before}...${i.headSha}`))?.commits : await read(`/repos/${i.repo}/pulls/${i.pr}/commits?per_page=100`);
    const own = (c: unknown) => { const p = obj(c)?.parents; return !Array.isArray(p) || p.length < 2; };
    const first = Array.isArray(commits) ? obj(commits.find(own)) : null;
    if (!first || typeof first.sha !== "string") return { kind: "skipped", why: Array.isArray(commits) ? "no commit on record" : "could not read the commits" };
    const one = obj(await read(`/repos/${i.repo}/commits/${first.sha}`));
    const patch = patchesOf(one?.files, "first commit");
    if (typeof patch === "string") return { kind: "skipped", why: patch };
    let all: unknown[] = before && Array.isArray(merged?.files) ? merged.files : [];
    if (all.length >= 300) return { kind: "skipped", why: "300 files or more changed" };
    for (let page = 1; !before && page <= 5; page++) {
      const part = await read(`/repos/${i.repo}/pulls/${i.pr}/files?per_page=100&page=${page}`);
      if (!Array.isArray(part)) return { kind: "skipped", why: "could not read the files at the merge" };
      all = all.concat(part);
      if (part.length < 100) break;
      if (page === 5) return { kind: "skipped", why: "more than 500 files changed" };
    }
    const merge = patchesOf(all, "merge");
    if (typeof merge === "string") return { kind: "skipped", why: merge };
    const faults = faultsOf(i.prBody) ?? [];
    const made = example(typeof issue.body === "string" ? issue.body : null, patch, { files: merge, faults }, i.merged ? (faults.length ? "fixed" : "used") : "refused", {
      order: marked(issue.body, "order"),
      patch: marked(i.prBody, "patch") ?? freeBuilder(i.prBody) ?? (engine ? `model: ${engine}` : null),
      review: marked(i.prBody, "review"), // who tapped merge is not who reviewed: an AI's review must never be kept as a person's
      repoPublic: i.repoPublic,
    });
    if (!made.ok) return { kind: "skipped", why: made.why };
    const text = JSON.stringify(made.record), size = new TextEncoder().encode(text).length;
    if (size > MAX_BYTES) return { kind: "skipped", why: `larger than 400 KB (${Math.ceil(size / 1024)} KB)` };
    const done = await store.put(name, text);
    return { kind: done === "stored" ? "kept" : "exists", may: mayTrain(made.record).yes };
  } catch (err) {
    if (shouldRetry(err)) return { kind: "retry", why: String(err instanceof StoreError ? err.message : err).slice(0, 160) };
    return { kind: "skipped", why: err instanceof StoreError ? `the bucket said ${err.message}` : `GitHub said no: ${String(err).slice(0, 120)}` };
  }
}

/** `@LLD Agent examples`: counts and reasons only, never a word of an example. */
export async function examplesAnswer(open: () => ExampleStore, waiting: number, gaveUp: number): Promise<string> {
  let names: string[];
  const store = (() => { try { return open(); } catch (e) { return e as Error; } })();
  if (store instanceof Error) return `Could not read the examples: ${store.message}.`;
  try { names = await store.list(); } catch (e) { return `Could not read the examples: ${(e as Error).message}.`; }
  const tail = `${waiting ? ` · ${waiting} waiting to be tried again` : ""}${gaveUp ? ` · ${gaveUp} gave up after many tries` : ""}`;
  if (!names.length) return `Nothing found: no examples are kept yet${tail}.`;
  const cap = 300, reasons = new Map<string, number>();
  let train = 0, unreadable = 0, read = 0;
  for (const n of names.slice(0, cap)) {
    let rec: unknown;
    try { const t = await store.get(n); rec = t === null ? undefined : JSON.parse(t); } catch { unreadable++; continue; }
    if (rec === undefined) { unreadable++; continue; }
    read++;
    const m = mayTrain(rec);
    if (m.yes) train++;
    else for (const r of m.reasons) reasons.set(r, (reasons.get(r) ?? 0) + 1);
  }
  const out = [`${names.length} kept · ${train} may train · ${read - train} may not${unreadable ? ` · ${unreadable} could not be read` : ""}${names.length > cap ? ` · only the first ${cap} were checked` : ""}${tail}`];
  for (const [r, n] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12)) out.push(`- ${n}× ${r}`);
  return out.join("\n");
}
