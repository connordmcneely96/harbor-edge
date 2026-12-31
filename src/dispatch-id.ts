/**
 * One number per start, so a hung build can be told from a slow one (runway 144, part 1).
 *
 * Pure functions over a plain record: the time and the random number are passed in, and nothing
 * here reads a clock, the network or storage. The record is plain JSON, so a restart loses nothing:
 * every answer comes from the record alone. Part 2 (the bottom of this file) connects it: `Tracker` keeps the
 * records, takes every call-out as an argument, and never throws into the message, build or post beside it.
 *
 * - States: planned, sent, heard (the builder said something), finished, lost. `step` only moves forward.
 * - A late word from a lost start is kept as `late` on that record. It never becomes a second result:
 *   the state stays `lost`.
 * - `check` answers fine, slow, hung, closed, or could-not-look. Hung needs both: silence longer than
 *   the rules allow AND a look that found no open run. Could not look never means hung.
 * - `mayRetry` says yes only when the last start is lost, at most two starts, and none could still finish.
 */

export type DispatchState = "planned" | "sent" | "heard" | "finished" | "lost";

export interface DispatchRecord {
  id: string;
  /** The task exactly as given. Starts of one task share it. */
  task: string;
  engine: string;
  state: DispatchState;
  plannedAt: number;
  sentAt: number | null;
  /** The builder's last word (heard or finished); null if none yet. */
  lastWordAt: number | null;
  /** When it finished or was called lost. */
  endedAt: number | null;
  /** A word that came after the start was called lost. Kept, never counted as a result. */
  late: { kind: "heard" | "finished"; at: number } | null;
}

export type DispatchEvent = { type: "sent" | "heard" | "finished" | "lost"; at: number };

export const MAX_STARTS = 2;

import { hungAlert, hungRules, lookFor, stallKey } from "./stall";

const SLUG_MAX = 24;

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, SLUG_MAX).replace(/-+$/, "");
}

function isTime(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/**
 * One id for one start. Only a-z, 0-9 and "-", so it is safe in a title and a branch name.
 * `attempt` (1 or 2) keeps two starts of one task apart even if `random` repeats.
 * Throws on an empty task or engine, a bad time, or a `random` outside [0, 1): never invents one.
 */
export function newDispatch(
  task: string, engine: string, now: number, random: () => number, attempt = 1,
): DispatchRecord {
  if (typeof task !== "string" || task.trim() === "") throw new RangeError("task is empty");
  if (typeof engine !== "string" || engine.trim() === "") throw new RangeError("engine is empty");
  if (!isTime(now)) throw new RangeError("now is not a time");
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt must be 1 or more");
  const r = random();
  if (!isTime(r) || r < 0 || r >= 1) throw new RangeError("random must be in [0, 1)");
  const rand = Math.floor(r * 36 ** 6).toString(36).padStart(6, "0");
  // Anything that is all odd characters (emoji, other scripts) slugs to nothing: the random part still keeps it unique.
  const id = ["d", slug(task) || "t", slug(engine) || "e", `a${attempt}`, Math.abs(Math.floor(now)).toString(36), rand].join("-");
  return { id, task, engine, state: "planned", plannedAt: now, sentAt: null, lastWordAt: null, endedAt: null, late: null };
}

/**
 * Start a task once. If a start for it could still finish, that one is returned and nothing is added
 * ("two starts at once make one"). Otherwise a new start is added, unless `mayRetry` says no (or it is
 * the first start). The list is returned as a new array.
 */
export function startOnce(
  records: readonly DispatchRecord[], task: string, engine: string, now: number, random: () => number,
): { records: DispatchRecord[]; record: DispatchRecord | null; created: boolean; reason?: RetryNo } {
  const mine = records.filter((r) => r.task === task);
  const live = mine.find(couldFinish);
  if (live) return { records: [...records], record: live, created: false, reason: "still-running" };
  if (mine.length > 0) {
    const m = mayRetry(records, task);
    if (!m.ok) return { records: [...records], record: null, created: false, reason: m.reason };
  }
  const record = newDispatch(task, engine, now, random, mine.length + 1);
  return { records: [...records, record], record, created: true };
}

function couldFinish(r: DispatchRecord): boolean {
  if (r.state === "planned" || r.state === "sent" || r.state === "heard") return true;
  // A lost start that has spoken since could still finish.
  return r.state === "lost" && r.late !== null;
}

/** Move a record on. Never backward; an event that would go backward returns the record unchanged. Throws on a malformed event. */
export function step(record: DispatchRecord, event: DispatchEvent): DispatchRecord {
  if (!event || !isTime(event.at) || !["sent", "heard", "finished", "lost"].includes(event.type)) {
    throw new TypeError("malformed event");
  }
  const { type, at } = event;
  const word = Math.max(record.lastWordAt ?? -Infinity, at);
  switch (record.state) {
    case "finished":
      return record;
    case "lost": {
      if (type !== "heard" && type !== "finished") return record;
      if (record.late && (record.late.kind === "finished" || type === "heard")) return record;
      return { ...record, late: { kind: type, at } };
    }
    case "planned":
    case "sent":
    case "heard":
      break;
  }
  switch (type) {
    case "sent":
      return record.state === "planned" ? { ...record, state: "sent", sentAt: at } : record;
    case "heard":
      return { ...record, state: "heard", lastWordAt: word };
    case "finished":
      return { ...record, state: "finished", lastWordAt: word, endedAt: at };
    case "lost":
      return { ...record, state: "lost", endedAt: at };
  }
}

/** Route an event to the start with this id. `matched: false` means the id is not on record. */
export function applyEvent(
  records: readonly DispatchRecord[], id: string, event: DispatchEvent,
): { records: DispatchRecord[]; matched: boolean } {
  const i = records.findIndex((r) => r.id === id);
  if (i < 0) return { records: [...records], matched: false };
  const next = [...records];
  next[i] = step(records[i], event);
  return { records: next, matched: true };
}

export interface CheckRules {
  /** Silence longer than this (ms) is slow. */
  slowMs: number;
  /** Silence longer than this (ms), with no open run, is hung. Must be more than slowMs. */
  hungMs: number;
}

/** What the look for an open run found: one is open, none is, or the look failed. Absent = could not look. */
export type Look = "open" | "none" | "unreadable";

export type CheckResult =
  | { status: "fine" | "slow" | "hung"; sinceMs: number }
  /** The start ended (finished or lost): nothing to watch. */
  | { status: "closed"; sinceMs: null }
  /** The clock is before the last word: the silence is not known, and nothing is hung. */
  | { status: "fine"; sinceMs: null; clockBack: true }
  | { status: "could-not-look"; sinceMs: number | null; why: string };

export function check(record: DispatchRecord, now: number, rules: CheckRules, look?: Look): CheckResult {
  if (record.state === "finished" || record.state === "lost") return { status: "closed", sinceMs: null };
  const base = record.lastWordAt ?? record.sentAt ?? record.plannedAt;
  if (!isTime(now) || !isTime(base)) return { status: "could-not-look", sinceMs: null, why: "bad time" };
  if (!rules || !isTime(rules.slowMs) || !isTime(rules.hungMs) || rules.slowMs < 0 || rules.hungMs <= rules.slowMs) {
    return { status: "could-not-look", sinceMs: null, why: "bad rules" };
  }
  if (now < base) return { status: "fine", sinceMs: null, clockBack: true };
  const since = now - base;
  if (since <= rules.slowMs) return { status: "fine", sinceMs: since };
  if (since <= rules.hungMs) return { status: "slow", sinceMs: since };
  if (look === "none") return { status: "hung", sinceMs: since };
  if (look === "open") return { status: "slow", sinceMs: since };
  return { status: "could-not-look", sinceMs: since, why: look === "unreadable" ? "look failed" : "no look" };
}

export type RetryNo =
  | "unreadable-records" | "no-task" | "not-on-record" | "still-running" | "late-answer-heard"
  | "late-answer-finished" | "last-not-lost" | "limit";

export type RetryAnswer = { ok: true } | { ok: false; reason: RetryNo };

/** Yes only when the last start is lost, there are at most two starts, and none could still finish. */
export function mayRetry(records: readonly DispatchRecord[], task: string): RetryAnswer {
  if (!Array.isArray(records) || records.some((r) => !r || typeof r !== "object" || typeof r.task !== "string")) {
    return { ok: false, reason: "unreadable-records" };
  }
  if (typeof task !== "string" || task.trim() === "") return { ok: false, reason: "no-task" };
  // The list order is the order of starts: a clock that jumped back cannot reorder them.
  const mine = records.filter((r) => r.task === task);
  if (mine.length === 0) return { ok: false, reason: "not-on-record" };
  for (const r of mine) {
    if (r.state === "planned" || r.state === "sent" || r.state === "heard") return { ok: false, reason: "still-running" };
    if (r.state === "lost" && r.late?.kind === "finished") return { ok: false, reason: "late-answer-finished" };
    if (r.state === "lost" && r.late) return { ok: false, reason: "late-answer-heard" };
  }
  if (mine[mine.length - 1].state !== "lost") return { ok: false, reason: "last-not-lost" };
  if (mine.length >= MAX_STARTS) return { ok: false, reason: "limit" };
  return { ok: true };
}

// ---- runway 144, part 2: the book, the events and the tracker --------------------------------------------------------

/** Where a start is: the issue it is for, kept beside the record (the record itself stays as in part 1). */
export interface DispatchRef {
  repo: string; issue: number | null; url: string; title: string;
  /** The card the build was filed for, when there is one. */
  item?: string; private?: boolean;
  /** When the hung alert rang. Once. */
  hungAt?: number;
}
export interface DispatchBook { records: DispatchRecord[]; refs: Record<string, DispatchRef> }
export const BOOK_KEY = "dispatch:book";
const BOOK_MAX = 200;
const KEEP_MS = 30 * 86_400_000;

/** `undefined` (nothing saved yet) is an empty book. Anything unreadable is `null`: callers leave it alone and never overwrite it. */
export function readBook(raw: unknown): DispatchBook | null {
  if (raw === undefined) return { records: [], refs: {} };
  const b = raw as DispatchBook;
  if (!b || typeof b !== "object" || !Array.isArray(b.records) || !b.refs || typeof b.refs !== "object") return null;
  if (b.records.some((r) => !r || typeof r !== "object" || typeof r.id !== "string" || typeof r.task !== "string")) return null;
  return b;
}

function prune(book: DispatchBook, now: number): DispatchBook {
  if (book.records.length <= BOOK_MAX) return book;
  const keep = book.records.filter((r) => !(r.endedAt !== null && now - r.endedAt > KEEP_MS && (r.state === "finished" || r.late === null)));
  const records = keep.slice(-BOOK_MAX);
  const refs: Record<string, DispatchRef> = {};
  for (const r of records) if (book.refs[r.id]) refs[r.id] = book.refs[r.id];
  return { records, refs };
}

/** The task of the start that is for this issue, or null. Repo names compare without case. */
export function taskOf(book: DispatchBook, repo: string, issue: number): string | null {
  const id = Object.keys(book.refs).reverse().find((k) => book.refs[k].issue === issue && book.refs[k].repo.toLowerCase() === repo.toLowerCase());
  return book.records.find((r) => r.id === id)?.task ?? null;
}

/**
 * Which start an event belongs to: the latest one planned at or before `at` (a pull request opened before the
 * second start is the first start's late work). Before all of them, the first.
 */
export function routeEvent(records: readonly DispatchRecord[], task: string, at: number): DispatchRecord | null {
  const mine = records.filter((r) => r.task === task);
  if (!mine.length) return null;
  const before = mine.filter((r) => r.plannedAt <= at);
  return before.length ? before[before.length - 1] : mine[0];
}

/** Apply an event; `late` is true only when this event newly made the work late. */
export function bookEvent(book: DispatchBook, task: string, event: DispatchEvent, routeAt = event.at): { book: DispatchBook; late: boolean; record: DispatchRecord | null } {
  const r = routeEvent(book.records, task, routeAt);
  if (!r) return { book, late: false, record: null };
  const next = step(r, event);
  if (next === r) return { book, late: false, record: r };
  return { book: { ...book, records: book.records.map((x) => (x === r ? next : x)) }, late: next.state === "lost" && next.late !== null && r.late === null, record: next };
}

/** What GitHub says about one issue, read by the caller. */
export interface IssueFacts {
  closedAt?: string | null; state?: string;
  comments: Array<{ created_at?: string; body?: string | null; user?: { login?: string; type?: string } | null }>;
  pulls: Array<{ number?: number; created_at?: string; body?: string | null; head?: { ref?: string } | null }>;
  issue: number;
}

const BUILDER = /claude/i;
/** A comment from the builder: its own account, or a bot comment that says it is Claude. A person's or Harbor's `@claude` is not. */
export function isBuilderComment(c: { body?: string | null; user?: { login?: string; type?: string } | null } | null | undefined): boolean {
  const login = String(c?.user?.login ?? "");
  if (BUILDER.test(login)) return true;
  return (c?.user?.type === "Bot" || /\[bot\]$/i.test(login)) && /^\s*\**Claude\b/i.test(String(c?.body ?? ""));
}

const PR_ISSUE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;
export function pullIsFor(p: { body?: string | null; head?: { ref?: string } | null }, issue: number): boolean {
  for (const m of String(p.body ?? "").matchAll(PR_ISSUE)) if (Number(m[1]) === issue) return true;
  const b = String(p.head?.ref ?? "").match(/issue-(\d+)/);
  return !!b && Number(b[1]) === issue;
}

/** The events GitHub's own record gives for one start, oldest first: builder comments (heard), a pull request or a close (finished). */
export function eventsFrom(f: IssueFacts, since: number): Array<{ event: DispatchEvent; routeAt: number }> {
  const out: Array<{ event: DispatchEvent; routeAt: number }> = [];
  const t = (s: unknown) => { const n = Date.parse(String(s ?? "")); return Number.isFinite(n) ? n : null; };
  for (const c of f.comments) {
    const at = t(c?.created_at);
    if (at !== null && at >= since && isBuilderComment(c)) out.push({ event: { type: "heard", at }, routeAt: at });
  }
  for (const p of f.pulls) {
    const at = t(p?.created_at);
    if (at !== null && pullIsFor(p, f.issue)) out.push({ event: { type: "finished", at }, routeAt: at });
  }
  const closed = t(f.closedAt);
  if (f.state === "closed" && closed !== null) out.push({ event: { type: "finished", at: closed }, routeAt: closed });
  return out.sort((a, b) => a.event.at - b.event.at);
}

type Store = { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> };

export interface TrackerIO {
  store: Store;
  gh(method: string, path: string): Promise<unknown>;
  alert(a: { level: "high" | "normal"; title: string; body: string; url?: string; fyi?: true }): Promise<unknown>;
  say(repo: string, issue: number, text: string): Promise<unknown>;
  /** The issue a card's build was filed as, asked of Harbor's records and then GitHub. `null` = not filed; a throw = could not look. */
  filed(repo: string, item: string): Promise<{ number: number; url: string } | null>;
  isPrivate(repo: string, issue: number | null, item?: string): boolean;
  paused(): Promise<boolean>;
  now(): number;
  random(): number;
}

const locks = new WeakMap<object, Promise<unknown>>();
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Keeps the records. Every public method swallows its own errors (and logs them): it sits beside a message, a build or a post. */
export class Tracker {
  private io: TrackerIO;
  constructor(io: TrackerIO) { this.io = io; }

  /** Read, change, write. One at a time per store, so two events in the same second cannot both read the old book. */
  private async mutate<T>(fn: (b: DispatchBook) => { book?: DispatchBook; out: T }, none: T): Promise<T> {
    const prev = locks.get(this.io.store) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(async () => {
      const book = readBook(await this.io.store.get(BOOK_KEY));
      if (!book) return none; // unreadable: never overwritten
      const r = fn(book);
      if (r.book && r.book !== book) await this.io.store.put(BOOK_KEY, prune(r.book, this.io.now()));
      return r.out;
    });
    locks.set(this.io.store, run);
    return run;
  }
  private fail(what: string, err: unknown): void { console.error(JSON.stringify({ msg: `dispatch ${what} failed`, error: String(err).slice(0, 200) })); }

  /** Save the start BEFORE it is sent. Returns the record's id (a live one is reused), or null when no start may be made. */
  async save(task: string, engine: string, ref: Omit<DispatchRef, "issue" | "url"> & { issue?: number | null; url?: string }): Promise<string | null> {
    try {
      const now = this.io.now();
      return await this.mutate<string | null>((b) => {
        const s = startOnce(b.records, task, engine, now, this.io.random);
        if (!s.record) return { out: null };
        if (!s.created) return { out: s.record.id };
        return { book: { records: s.records, refs: { ...b.refs, [s.record.id]: { issue: null, url: "", ...ref } } }, out: s.record.id };
      }, null);
    } catch (err) { this.fail("save", err); return null; }
  }

  /** The start was sent: the issue it made, and the time. */
  async sent(id: string | null, issue: number, url: string): Promise<void> {
    if (!id) return;
    try {
      const now = this.io.now();
      await this.mutate<void>((b) => {
        const ref = b.refs[id], rec = b.records.find((r) => r.id === id);
        if (!ref || !rec) return { out: undefined };
        const r = applyEvent(b.records, id, { type: "sent", at: now });
        return { book: { records: r.records, refs: { ...b.refs, [id]: { ...ref, issue, url } } }, out: undefined };
      }, undefined);
    } catch (err) { this.fail("sent", err); }
  }

  /** One webhook. Moves the start it belongs to, or saves a start the train made. Never throws. */
  async hook(event: string, repo: string, p: Record<string, any>): Promise<void> {
    try {
      const now = this.io.now();
      const at = (s: unknown) => { const n = Date.parse(String(s ?? "")); return Number.isFinite(n) ? n : now; };
      let issue = 0, ev: DispatchEvent | null = null, routeAt = now, engine: string | null = null;
      if (event === "issue_comment" && p.action === "created" && !p.issue?.pull_request && isBuilderComment(p.comment)) {
        issue = Number(p.issue?.number); ev = { type: "heard", at: at(p.comment?.created_at) }; routeAt = ev.at;
      } else if (event === "workflow_run" && BUILDER.test(String(p.workflow_run?.name ?? ""))) {
        issue = Number(String(p.workflow_run?.head_branch ?? "").match(/issue-(\d+)/)?.[1] ?? 0); ev = { type: "heard", at: now };
      } else if (event === "pull_request") {
        const pr = p.pull_request ?? {};
        const m = String(pr.body ?? "").match(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i)?.[1] ?? String(pr.head?.ref ?? "").match(/issue-(\d+)/)?.[1];
        issue = Number(m ?? 0); ev = { type: "finished", at: now }; routeAt = at(pr.created_at);
      } else if (event === "issues" && p.action === "closed") {
        issue = Number(p.issue?.number); ev = { type: "finished", at: at(p.issue?.closed_at) }; routeAt = ev.at;
      } else if (event === "issues" && p.action === "labeled" && String(p.label?.name ?? "").toLowerCase() === "building" && !p.issue?.pull_request) {
        issue = Number(p.issue?.number);
        const names = (Array.isArray(p.issue?.labels) ? p.issue.labels : []).map((l: any) => String(l?.name ?? l).toLowerCase());
        engine = names.includes("engine:grok") ? "grok" : names.includes("engine:gemini") ? "gemini" : "claude";
      }
      if (!Number.isInteger(issue) || issue <= 0 || (!ev && !engine)) return;
      const priv = this.io.isPrivate(repo, issue);
      const told = await this.mutate<boolean>((b) => {
        const known = taskOf(b, repo, issue);
        if (engine) { // the train started one: on record before it counts, and a second start only when mayRetry allows
          const task = known ?? `${repo}#${issue}`;
          const s = startOnce(b.records, task, engine!, now, this.io.random);
          if (!s.created || !s.record) return { out: false };
          const refs = { ...b.refs, [s.record.id]: { repo, issue, url: String(p.issue?.html_url ?? ""), title: String(p.issue?.title ?? ""), private: priv } };
          const sent = applyEvent(s.records, s.record.id, { type: "sent", at: now });
          return { book: { records: sent.records, refs }, out: false };
        }
        if (!known) return { out: false }; // not on record: nothing is invented for it
        const r = bookEvent(b, known, ev!, routeAt);
        return { book: r.book, out: r.late };
      }, false);
      if (told) await this.io.say(repo, issue, "⏰ Late work from an earlier start arrived. It is kept here and is not a second result; no second pull request is opened.").catch(() => {});
    } catch (err) { this.fail("hook", err); }
  }

  /** The sweep that already runs: settle what GitHub can tell, then ring once for a build that is hung. Never throws. */
  async sweep(): Promise<void> {
    try {
      if (await this.io.paused()) return;
      const book = readBook(await this.io.store.get(BOOK_KEY));
      if (!book) return;
      for (const rec of book.records) {
        if (rec.state !== "planned" && rec.state !== "sent" && rec.state !== "heard") continue;
        await this.one(rec.id).catch((err) => this.fail("sweep", err));
      }
    } catch (err) { this.fail("sweep", err); }
  }

  private async one(id: string): Promise<void> {
    const now = this.io.now();
    const book = readBook(await this.io.store.get(BOOK_KEY));
    const rec = book?.records.find((r) => r.id === id), ref = book?.refs[id];
    if (!book || !rec || !ref) return;
    // Saved but the send is not known: GitHub says whether the issue exists. Never a new start.
    if (ref.issue === null) {
      if (!ref.item) return;
      const f = await this.io.filed(ref.repo, ref.item).catch(() => null); // could not look: stays as it is
      if (f) await this.sent(id, f.number, f.url);
      return;
    }
    const rules = hungRules(rec.engine);
    if (check(rec, now, rules).status === "fine" || check(rec, now, rules).status === "closed") return;
    const base = `/repos/${ref.repo}`;
    let facts: IssueFacts, updatedAt = "", runs: unknown[] | null = null;
    try {
      const i = (await this.io.gh("GET", `${base}/issues/${ref.issue}`)) as Record<string, any>;
      const comments = (await this.io.gh("GET", `${base}/issues/${ref.issue}/comments?per_page=100`)) as IssueFacts["comments"];
      const pulls = (await this.io.gh("GET", `${base}/pulls?state=all&sort=updated&direction=desc&per_page=100`)) as IssueFacts["pulls"];
      if (!i || typeof i !== "object" || !Array.isArray(comments) || !Array.isArray(pulls)) return; // could not look: nothing changes
      updatedAt = String(i.updated_at ?? "");
      facts = { issue: ref.issue, state: i.state, closedAt: i.closed_at, comments, pulls };
    } catch { return; }
    try {
      const a = (await this.io.gh("GET", `${base}/actions/runs?status=queued&per_page=100`)) as { workflow_runs?: unknown[] };
      const b = (await this.io.gh("GET", `${base}/actions/runs?status=in_progress&per_page=100`)) as { workflow_runs?: unknown[] };
      if (Array.isArray(a?.workflow_runs) && Array.isArray(b?.workflow_runs)) runs = [...a.workflow_runs, ...b.workflow_runs];
    } catch { runs = null; }
    const look = lookFor(runs, ref.issue);
    const heard = [...facts.comments].reverse().find((c) => isBuilderComment(c));
    const verdict = await this.mutate<{ hung: boolean; retry: boolean; late: boolean }>((b) => {
      let cur = b;
      for (const e of eventsFrom(facts, rec.plannedAt)) cur = bookEvent(cur, rec.task, e.event, e.routeAt).book;
      const now2 = cur.records.find((r) => r.id === id);
      if (!now2) return { out: { hung: false, retry: false, late: false } };
      const c = check(now2, now, rules, look);
      if (c.status !== "hung" || cur.refs[id]?.hungAt) return { book: cur, out: { hung: false, retry: false, late: false } };
      // Saved before it rings: a crash costs the alert, never a second one.
      const lost = applyEvent(cur.records, id, { type: "lost", at: now });
      const refs = { ...cur.refs, [id]: { ...cur.refs[id], hungAt: now } };
      return { book: { records: lost.records, refs }, out: { hung: true, retry: mayRetry(lost.records, rec.task).ok, late: false } };
    }, { hung: false, retry: false, late: false });
    if (!verdict.hung) return;
    // One build, one alert: the stall alert's own key, so whichever rang first is the only one.
    const key = stallKey(ref.repo, { number: ref.issue, title: ref.title, url: ref.url, updatedAt });
    if (await this.io.store.get(key)) return;
    await this.io.store.put(key, now);
    await this.io.alert(hungAlert({
      number: ref.issue, title: ref.title, url: ref.url, retry: verdict.retry, private: !!ref.private || this.io.isPrivate(ref.repo, ref.issue, ref.item),
      heard: heard ? oneLine(String(heard.body ?? "")) : null, hours: Math.floor((now - (rec.lastWordAt ?? rec.sentAt ?? rec.plannedAt)) / 3_600_000),
    })).catch(() => {});
  }
}
