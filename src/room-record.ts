// The nightly copy of the hand-overs (runway 68, parts 1 and 2).
// Part 1: the pure rules (file names, keys, which Spaces may be copied, the hash). `scripts/room-record.mjs` and the Worker share them.
// Part 2: once a night, after 02:00 Central, new and edited #team messages are copied word for word into Harbor's own private
// bucket under `room-record/`, read back, and counted. It uses the BLOBS_S3_* settings the Worker already has.
// No relative imports on purpose: the script loads this file with plain Node.
import { createHash } from "node:crypto";

type Msg = { [k: string]: unknown };

export const PREFIX = "room-record/";
/** New files written in one run. Each costs three calls out of the Worker, and a Worker run may make about a thousand. */
export const MAX_NEW_PER_RUN = 100;
export const START_HOUR = 2;

// ── Part 1: pure ───────────────────────────────────────────────────────────────────────────────────────────────────────

const SECRET_RULES: { kind: string; re: RegExp }[] = [
  { kind: "github-token", re: /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/ },
  { kind: "aws-key", re: /(?:AKIA|ASIA)[A-Z0-9]{12,}/ },
  { kind: "google-key", re: /AIza[A-Za-z0-9_-]{20,}/ },
  { kind: "slack-token", re: /xox[abeprs]-[A-Za-z0-9-]{8,}/ },
  { kind: "jwt", re: /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/ },
  { kind: "bearer-token", re: /\bBearer\s+[A-Za-z0-9._~+\/-]{16,}=*/i },
  // Fixed 30 Dec 2026: without the look-behind, "risk-assessment" and "task-completed" ("sk-…") were taken for keys and not copied.
  { kind: "api-key", re: /(?<![A-Za-z0-9])(?:sk|pk|rk|xai|rbk|crsr|glpat|whsec)[_-][A-Za-z0-9_-]{8,}/ },
];

export function sha256(text: unknown): string {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

/** Return only the kind of secret detected, never the secret itself. */
export function findSecretKind(text: unknown): string | null {
  const s = String(text ?? "");
  for (const rule of SECRET_RULES) if (rule.re.test(s)) return rule.kind;
  return null;
}

function cleanSlug(raw: unknown, maxLen = 40): string {
  const s = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/\.\./g, "-")
    .replace(/[\/\\]+/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, maxLen);
  return s || "handover";
}

export function safeDate(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  if (typeof raw === "string") {
    const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1]!;
  }
  return "0000-00-00";
}

/** Produce a safe filename guaranteed to contain no path traversal segments. */
export function safeFileName(date: unknown, number: unknown, title: unknown, version = 1): string {
  const d = safeDate(date);
  const num = cleanSlug(String(number ?? "0"), 20).replace(/-/g, "");
  const slug = cleanSlug(title, 40);
  const verSuffix = version > 1 ? `-v${version}` : "";
  return `${d}-${num || "0"}-${slug}${verSuffix}.md`;
}

export type SpaceClass = "ok" | "private" | "dm" | "unreadable-space";

/** Classify whether a message may be archived. Shared must be said, never assumed. */
export function classifySpace(msg: unknown): SpaceClass {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return "unreadable-space";
  const m = msg as Msg;
  if (m.dm === true || m.isDm === true || m.kind === "dm" || m.spaceType === "dm") return "dm";
  if (m.private === true || m.isPrivate === true || m.spacePrivate === true || m.visibility === "private" || m.spaceVisibility === "private") return "private";
  const spaceName = typeof m.space === "string" ? m.space.trim() : typeof m.spaceId === "string" ? m.spaceId.trim() : "";
  if (!spaceName) return "unreadable-space";
  const said = [m.visibility, m.spaceVisibility].filter((v) => v !== undefined && v !== null && v !== "");
  if (said.some((v) => v !== "open" && v !== "public" && v !== "shared")) return "unreadable-space";
  const shared = said.length > 0 || m.private === false || m.isPrivate === false || m.spacePrivate === false;
  return shared ? "ok" : "unreadable-space";
}

export const textOf = (m: Msg): string | null => (typeof m.text === "string" ? m.text : typeof m.body === "string" ? m.body : null);

// ── Part 2: the bucket ─────────────────────────────────────────────────────────────────────────────────────────────────

export type StoreFail = "refused" | "not set up" | "no answer";
export class StoreError extends Error {
  kind: StoreFail;
  detail: string;
  constructor(kind: StoreFail, detail: string) { super(`${kind}: ${detail}`); this.kind = kind; this.detail = detail; }
}
export interface Store {
  /** null = not there. A failure throws StoreError: "could not look" is never "not there". */
  get(name: string): Promise<string | null>;
  put(name: string, text: string): Promise<void>;
  list(): Promise<string[]>;
}
export interface S3Env {
  BLOBS_S3_BUCKET?: string; BLOBS_S3_ENDPOINT?: string; BLOBS_S3_ACCESS_KEY_ID?: string; BLOBS_S3_SECRET_ACCESS_KEY?: string;
}
const SETTINGS = ["BLOBS_S3_BUCKET", "BLOBS_S3_ENDPOINT", "BLOBS_S3_ACCESS_KEY_ID", "BLOBS_S3_SECRET_ACCESS_KEY"] as const;

/** Names (never values) of the storage settings that are empty. */
export function missingSettings(env: S3Env): string[] {
  return SETTINGS.filter((k) => !String(env?.[k] ?? "").trim());
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

/** AWS Signature Version 4 for one request. `extra` headers are signed too (lower-case names). */
export async function signRequest(o: { method: string; url: URL; accessKey: string; secretKey: string; region: string; payloadHash: string; at: Date; extra?: Record<string, string> }): Promise<Record<string, string>> {
  const amzDate = o.at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...(o.extra ?? {}), host: o.url.host, "x-amz-content-sha256": o.payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const query = [...o.url.searchParams].map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  const signed = names.join(";");
  const canonical = [o.method, o.url.pathname, query, names.map((n) => `${n}:${headers[n]!.trim()}\n`).join(""), signed, o.payloadHash].join("\n");
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  let k = await hmac(enc.encode(`AWS4${o.secretKey}`), day);
  for (const part of [o.region, "s3", "aws4_request"]) k = await hmac(k, part);
  const signature = hex(await hmac(k, toSign));
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
}

type Send = (r: Request) => Promise<Response>;

/** The bucket, reached with the Worker's own BLOBS_S3_* settings. Throws StoreError("not set up") when they are empty or wrong. */
export function s3Store(env: S3Env, send: Send = (r) => fetch(r), now: () => number = Date.now): Store {
  const missing = missingSettings(env);
  if (missing.length) throw new StoreError("not set up", `${missing.join(", ")} not set`);
  let base: URL;
  try { base = new URL(env.BLOBS_S3_ENDPOINT!.trim()); } catch { throw new StoreError("not set up", "BLOBS_S3_ENDPOINT is not an address"); }
  if (base.protocol !== "https:") throw new StoreError("not set up", "BLOBS_S3_ENDPOINT is not an https address");
  const bucket = env.BLOBS_S3_BUCKET!.trim();
  const root = `${base.origin}/${encodeURIComponent(bucket)}`;

  async function call(method: "GET" | "PUT", key: string, query: Record<string, string> = {}, body?: string): Promise<{ status: number; text: string }> {
    const url = new URL(key ? `${root}/${key.split("/").map(encodeURIComponent).join("/")}` : root);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const bytes = body === undefined ? undefined : enc.encode(body);
    const headers = await signRequest({ method, url, accessKey: env.BLOBS_S3_ACCESS_KEY_ID!.trim(), secretKey: env.BLOBS_S3_SECRET_ACCESS_KEY!.trim(), region: "auto", payloadHash: sha256(body ?? ""), at: new Date(now()) });
    let res: Response;
    try {
      res = await send(new Request(url.toString(), { method, headers, redirect: "manual", ...(bytes ? { body: bytes } : {}) }));
    } catch { throw new StoreError("no answer", "could not connect"); }
    const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    if (res.status === 401 || res.status === 403) throw new StoreError("refused", `HTTP ${res.status}`);
    if (res.status === 404 && /NoSuchBucket/.test(text)) throw new StoreError("not set up", "the bucket does not exist");
    return { status: res.status, text };
  }
  const bad = (status: number) => new StoreError("no answer", `HTTP ${status}`);
  return {
    async get(name) {
      const r = await call("GET", PREFIX + name);
      if (r.status === 404) return null;
      if (r.status !== 200) throw bad(r.status);
      return r.text;
    },
    async put(name, text) {
      const r = await call("PUT", PREFIX + name, {}, text);
      if (r.status < 200 || r.status > 299) throw bad(r.status);
    },
    async list() {
      const names: string[] = [];
      let token = "";
      for (let page = 0; page < 100; page++) {
        const r = await call("GET", "", { "list-type": "2", prefix: PREFIX, ...(token ? { "continuation-token": token } : {}) });
        if (r.status !== 200) throw bad(r.status);
        for (const m of r.text.matchAll(/<Key>([^<]*)<\/Key>/g)) if (m[1]!.startsWith(PREFIX)) names.push(m[1]!.slice(PREFIX.length));
        const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(r.text)?.[1];
        if (!/<IsTruncated>true<\/IsTruncated>/.test(r.text)) return names;
        if (!next) throw new StoreError("no answer", "the list did not say where it goes on");
        token = next.replace(/&amp;/g, "&");
      }
      throw new StoreError("no answer", "the list is longer than 100 pages");
    },
  };
}

// ── Part 2: reading the team Space ─────────────────────────────────────────────────────────────────────────────────────

/**
 * #team as copy-ready messages. Every message carries what its Space is, so one that can't be classified is left out and counted.
 * Throws when the Spaces or the stream can't be read: that is "could not read", never "nothing found".
 */
export async function readTeam(call: (path: string) => Promise<unknown>, spaceId: string, isPrivateName: (name: string) => boolean): Promise<Msg[]> {
  const listed = (await call("/v1/spaces")) as { spaces?: { id?: string; name?: string; kind?: string }[] };
  if (!listed || !Array.isArray(listed.spaces)) throw new Error("spaces unreadable");
  const sp = listed.spaces.find((s) => s.id === spaceId);
  const name = typeof sp?.name === "string" ? sp.name : "";
  const flags: Msg = !sp ? {} : sp.kind === "direct" ? { dm: true, space: name } : isPrivateName(name) ? { private: true, space: name } : { space: name, visibility: "shared" };
  const out: Msg[] = [];
  let after = 0;
  for (let page = 0; page < 100; page++) {
    const res = (await call(`/v1/spaces/${encodeURIComponent(spaceId)}/stream?afterOffset=${after}&limit=200&replies=true`)) as { messages?: Msg[] };
    if (!res || !Array.isArray(res.messages)) throw new Error("stream unreadable");
    let max = after;
    for (const m of res.messages) {
      if (typeof m.offset === "number" && m.offset > max) max = m.offset;
      if (m.deletedAt) continue;
      out.push({ id: m.id, date: m.postedAt, text: m.body, ...flags });
    }
    if (res.messages.length < 200) return out;
    if (max <= after) throw new Error("stream did not move on");
    after = max;
  }
  throw new Error("more than 20,000 messages: read stopped");
}

// ── Part 2: the nightly run ────────────────────────────────────────────────────────────────────────────────────────────

export type RunStatus = "ok" | "mismatch" | "partial" | "refused" | "not set up" | "no answer" | "could not read" | "nothing found" | "read-back failed" | "failed";
export interface Skipped { private: number; dm: number; unreadableSpace: number; unreadableText: number }
export interface Last {
  at: string; day: string; status: RunStatus; detail?: string;
  written: number; unchanged: number; withheld: number; skipped: Skipped;
  /** null = not counted (the run stopped before it could): never 0. */
  expected: number | null; onRecord: number | null; left: number; extra: number | null;
}
interface Entry { id: string; version: number; file: string; sha256: string; date: string }
interface Withheld { sha256: string; kind: string }

export interface RecordIO {
  /** One name, so two runs at once on the same storage run one after the other. */
  id: string;
  env: S3Env;
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  list(prefix: string): Promise<Map<string, unknown>>;
  /** Copy-ready #team messages. Throws = could not read. */
  read(): Promise<Msg[]>;
  alert(a: { level: "high" | "normal"; fyi?: true; title: string; body: string }): Promise<unknown>;
  send?: Send;
}
export interface RecordOutcome { ran: boolean; why?: string; last?: Last }

const centralHour = (now: number): number => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23" }).format(new Date(now)));
const centralDay = (now: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));

const busy = new Set<string>();
const entryKey = (id: string) => `roomrec:e:${id}`;
const heldKey = (id: string) => `roomrec:w:${id}`;
const idOf = (m: Msg, i: number) => String(m.id ?? m.number ?? i + 1).trim().slice(0, 120);

/**
 * Once a night, after 02:00 Central. Never throws. A day is marked finished only when every message has been dealt with and
 * the counts are compared, so a restart or a failed call is picked up again by the next half-hourly watch.
 */
export async function recordNight(io: RecordIO, now: number, opts: { force?: boolean } = {}): Promise<RecordOutcome> {
  if (busy.has(io.id)) return { ran: false, why: "another copy is running" };
  busy.add(io.id);
  try {
    return await recordOnce(io, now, opts);
  } catch (err) {
    return { ran: false, why: `failed: ${String(err).slice(0, 100)}` };
  } finally {
    busy.delete(io.id);
  }
}

async function recordOnce(io: RecordIO, now: number, opts: { force?: boolean }): Promise<RecordOutcome> {
  const day = centralDay(now);
  if (!opts.force) {
    if (centralHour(now) < START_HOUR) return { ran: false, why: "before 02:00 Central" };
    if ((await io.get("roomrec:day")) === day) return { ran: false, why: "already done today" };
  }
  const last: Last = {
    at: new Date(now).toISOString(), day, status: "failed", written: 0, unchanged: 0, withheld: 0,
    skipped: { private: 0, dm: 0, unreadableSpace: 0, unreadableText: 0 }, expected: null, onRecord: null, left: 0, extra: null,
  };
  const finish = async (status: RunStatus, final: boolean, detail?: string): Promise<RecordOutcome> => {
    last.status = status;
    if (detail) last.detail = detail.slice(0, 160);
    await io.put("roomrec:last", last);
    if (final) {
      await io.put("roomrec:day", day);
      if (status === "ok" || status === "mismatch" || status === "nothing found") await io.put("roomrec:done", { at: now });
    }
    await ring(io, last);
    return { ran: true, last };
  };

  const missing = missingSettings(io.env);
  if (missing.length) return finish("not set up", true, `${missing.join(", ")} not set`);
  let store: Store;
  try { store = s3Store(io.env, io.send, () => now); } catch (err) {
    return finish("not set up", true, err instanceof StoreError ? err.detail : "storage settings unusable");
  }

  let messages: Msg[];
  try { messages = await io.read(); } catch (err) { return finish("could not read", false, String(err).replace(/^Error: /, "")); }
  if (!Array.isArray(messages)) return finish("could not read", false, "the messages came back in a shape that is not a list");
  if (messages.length === 0) return finish("nothing found", true);

  // Which messages may be copied, counted for the ones that may not. Nothing about a left-out message is kept but its count.
  const eligible: { id: string; msg: Msg; text: string; hash: string }[] = [];
  const seen = new Set<string>();
  for (const [i, msg] of messages.entries()) {
    const cls = classifySpace(msg);
    if (cls === "private") { last.skipped.private++; continue; }
    if (cls === "dm") { last.skipped.dm++; continue; }
    if (cls === "unreadable-space") { last.skipped.unreadableSpace++; continue; }
    const text = textOf(msg);
    if (text === null) { last.skipped.unreadableText++; continue; } // no words read is not an empty hand-over
    const id = idOf(msg, i), hash = sha256(text);
    if (seen.has(`${id}\n${hash}`)) continue; // the same message twice in one read is one hand-over
    seen.add(`${id}\n${hash}`);
    eligible.push({ id, msg, text, hash });
  }

  const entries = new Map<string, Entry[]>();
  const load = async (id: string): Promise<Entry[]> => {
    if (!entries.has(id)) { const v = await io.get(entryKey(id)); entries.set(id, Array.isArray(v) ? (v as Entry[]) : []); }
    return entries.get(id)!;
  };
  let fresh = 0;
  const toCompare: { id: string; hash: string }[] = [];
  try {
    for (const { id, msg, text, hash } of eligible) {
      const prior = await load(id);
      const secret = findSecretKind(text);
      if (secret) { // only the kind is kept
        last.withheld++;
        const held = (await io.get(heldKey(id))) as Withheld[] | undefined;
        const list = Array.isArray(held) ? held : [];
        if (!list.some((w) => w.sha256 === hash)) await io.put(heldKey(id), [...list, { sha256: hash, kind: secret }]);
        continue;
      }
      toCompare.push({ id, hash });
      if (prior.some((e) => e.sha256 === hash)) { last.unchanged++; continue; }
      if (fresh >= MAX_NEW_PER_RUN) { last.left++; continue; }
      const date = msg.date ?? msg.postedAt;
      // The first version whose file is not there yet: never overwrite. A file with these very words is adopted, not rewritten.
      let version = prior.length + 1, name = safeFileName(date, msg.number ?? id, msg.title ?? `msg-${id}`, version), adopted = false;
      for (let tries = 0; ; tries++) {
        if (tries > 50) throw new StoreError("no answer", "too many versions of one message");
        const there = await store.get(name);
        if (there === null) break;
        if (sha256(there) === hash) { adopted = true; break; }
        version++; name = safeFileName(date, msg.number ?? id, msg.title ?? `msg-${id}`, version);
      }
      if (!adopted) {
        await store.put(name, text);
        const back = await store.get(name); // saved only once it has been read back
        if (back === null || sha256(back) !== hash) {
          return finish("read-back failed", false, "what was read back was not what was written; it is not counted as saved");
        }
        last.written++;
      } else last.unchanged++;
      prior.push({ id, version, file: name, sha256: hash, date: safeDate(date) });
      await io.put(entryKey(id), prior);
      fresh++;
    }
    if (last.left > 0) return finish("partial", false, `${last.left} still to copy; the next watch goes on`);

    // Compare counts: every copy-ready hand-over needs its own file, word for word, that the bucket lists.
    const listed = new Set(await store.list());
    const indexed = new Set<string>();
    for (const v of (await io.list("roomrec:e:")).values()) if (Array.isArray(v)) for (const e of v as Entry[]) indexed.add(e.file);
    let onRecord = 0;
    for (const c of toCompare) if (entries.get(c.id)!.some((e) => e.sha256 === c.hash && listed.has(e.file))) onRecord++;
    last.expected = toCompare.length;
    last.onRecord = onRecord;
    last.extra = [...listed].filter((n) => !indexed.has(n)).length;
    return finish(onRecord === toCompare.length ? "ok" : "mismatch", true);
  } catch (err) {
    if (err instanceof StoreError) return finish(err.kind, false, err.detail);
    return finish("failed", false, String(err).replace(/^Error: /, ""));
  }
}

/** Rings once for a fault a person must act on; a clean run clears it. Counts only: nothing of a message. */
async function ring(io: RecordIO, last: Last): Promise<void> {
  try {
    const bad = last.status === "mismatch" || last.status === "refused" || last.status === "read-back failed";
    if (!bad) { if (last.status === "ok" && (await io.get("roomrec:rung")) !== undefined) await io.put("roomrec:rung", ""); return; }
    const sig = `${last.status}:${last.expected}:${last.onRecord}`;
    if ((await io.get("roomrec:rung")) === sig) return;
    await io.put("roomrec:rung", sig); // marked before it is said, so a restart cannot say it twice
    const body = last.status === "mismatch" ? `${last.onRecord} of ${last.expected} hand-overs are on record. Ask @LLD Agent status.`
      : last.status === "refused" ? "The storage turned Harbor's sign-in down, so nothing was copied. Check the BLOBS_S3_* keys."
      : "A copy was written but did not read back the same. It is not counted as saved.";
    await io.alert({ level: "high", title: last.status === "mismatch" ? "The nightly copy does not match" : last.status === "refused" ? "Storage refused Harbor's sign-in" : "A hand-over copy did not read back", body });
  } catch { /* a lost ring must not stop the copy */ }
}

/** The one line for "@LLD Agent status". `last` is what is kept; "unreadable" means the record itself could not be read. */
export function recordLine(last: unknown, env: S3Env): string {
  const missing = missingSettings(env);
  if (missing.length) return `Room record: storage not set up (${missing.join(", ")} not set).`;
  if (last === "unreadable") return "Room record: could not read the record.";
  const l = last as Partial<Last> | null | undefined;
  if (!l || typeof l !== "object" || typeof l.status !== "string" || typeof l.at !== "string") return "Room record: not run yet (first copy is after 02:00 Central).";
  const t = `${l.at.slice(11, 16)}Z`, why = l.detail ? ` (${l.detail})` : "";
  const sk = l.skipped, copied = `copied ${l.written ?? 0}`;
  const stray = l.extra ? `; ${l.extra} file${l.extra === 1 ? "" : "s"} in the bucket ${l.extra === 1 ? "is" : "are"} not in the record` : "";
  const left = sk ? `; left out: ${sk.private} private, ${sk.dm} direct, ${sk.unreadableSpace + sk.unreadableText} unreadable${l.withheld ? `, ${l.withheld} held back for holding a key (kind only noted)` : ""}${stray}` : stray;
  switch (l.status) {
    case "ok": return `Room record: ${t} → ${copied}, counts match (${l.onRecord} of ${l.expected} on record${left}).`;
    case "mismatch": return `Room record: ${t} → ${copied}, 🔴 counts differ (${l.onRecord} of ${l.expected} on record${left}).`;
    case "partial": return `Room record: ${t} → ${copied} so far${why}; counts not compared yet.`;
    case "refused": return `Room record: ${t} → storage refused the sign-in${l.written ? `; ${copied} before it stopped` : "; nothing was copied"}.`;
    case "not set up": return `Room record: storage not set up${why}.`;
    case "no answer": return `Room record: ${t} → storage did not answer${why}${l.written ? `; ${copied} before it stopped` : "; nothing was copied"}.`;
    case "could not read": return `Room record: ${t} → could not read #team${why}; nothing copied.`;
    case "nothing found": return `Room record: ${t} → no messages found in #team.`;
    case "read-back failed": return `Room record: ${t} → 🔴 a copy did not read back the same${why}.`;
    default: return `Room record: ${t} → stopped by an error${why}.`;
  }
}
