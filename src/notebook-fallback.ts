// When the notebook is down, use the plain document (runway 45, part 1, #494).
// Pure code: no network, no model, no storage, no clock read. The caller passes `now`.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MIN_FAILS_FOR_DOWN = 3;
export const RECOVERY_SUCCESSES = 2;

export type NotebookState = "working" | "shaky" | "down" | "never set up";
export type NotebookRoute = "notebook" | "document feed";

export interface BridgeEvent {
  at: number;
  ok: boolean;
}
export interface BridgeHistory {
  configured?: boolean;
  events: BridgeEvent[];
}
export interface SourceInput {
  title?: string;
  link?: string;
  url?: string;
  date?: string | number;
  lines?: string[];
  summary?: string;
  private?: boolean;
}
export interface FeedEntry {
  key: string;
  title: string;
  link: string;
  date: string;
  lines: [string, string, string];
}

function cleanText(v: unknown, maxLen = 200): string {
  if (typeof v !== "string") return "";
  return v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeKey(raw: string): string {
  const t = cleanText(raw, 400);
  // Only the site's name ignores case: in a path it counts (two videos can differ by one capital letter).
  const s = t.replace(/^([a-z][a-z0-9+.-]*:\/\/)?([^/?#]+)/i, (m) => m.toLowerCase());
  return s.replace(/\/+$/, "");
}

function validEvents(events: unknown, now: number): BridgeEvent[] {
  if (!Array.isArray(events)) return [];
  return events
    .filter(
      (e): e is BridgeEvent =>
        Boolean(e && typeof e === "object" && typeof e.at === "number" && Number.isFinite(e.at) && e.at >= 0 && e.at <= now && typeof e.ok === "boolean"),
    )
    .slice()
    .sort((a, b) => a.at - b.at);
}

/**
 * Determine notebook bridge state at caller-supplied timestamp `now`.
 * Never turns "never set up" into "down".
 * One bad answer changes nothing; down requires >= 24h without success AND >= 3 tries.
 * Coming back from down requires 2 good answers in a row.
 */
export function state(history: BridgeHistory | BridgeEvent[] | null | undefined, now: number): NotebookState {
  if (typeof now !== "number" || !Number.isFinite(now)) return "never set up";
  if (!history || typeof history !== "object") return "never set up";
  const configured = Array.isArray(history) ? true : history.configured !== false;
  const rawEvents = Array.isArray(history) ? history : history.events;
  if (!configured || !Array.isArray(rawEvents) || rawEvents.length === 0) return "never set up";
  const events = validEvents(rawEvents, now);
  if (events.length === 0) return "never set up";

  // Walk chronologically to know if the bridge had ever gone down prior to a recovery streak.
  let wasDown = false;
  let lastSuccessAt: number | null = null;
  let failSinceSuccess = 0;
  let firstFailAt: number | null = null;
  let okStreak = 0;
  for (const ev of events) {
    if (ev.ok) {
      okStreak += 1;
      failSinceSuccess = 0;
      firstFailAt = null;
      lastSuccessAt = ev.at;
      if (wasDown && okStreak >= RECOVERY_SUCCESSES) {
        wasDown = false;
      }
    } else {
      okStreak = 0;
      failSinceSuccess += 1;
      if (firstFailAt === null) firstFailAt = ev.at;
      const refTime: number = lastSuccessAt ?? firstFailAt;
      if (ev.at - refTime >= DAY_MS && failSinceSuccess >= MIN_FAILS_FOR_DOWN) {
        wasDown = true;
      }
    }
  }

  const last = events[events.length - 1]!;
  if (last.ok) {
    // Only return to "working" after two good answers in a row when recovering from down.
    if (wasDown && okStreak < RECOVERY_SUCCESSES) return "shaky";
    return "working";
  }
  const refTime: number = lastSuccessAt ?? firstFailAt ?? last.at;
  const elapsed = now - refTime;
  if (elapsed >= DAY_MS && failSinceSuccess >= MIN_FAILS_FOR_DOWN) {
    return "down";
  }
  if (failSinceSuccess === 1 && elapsed < DAY_MS) {
    return "working";
  }
  return "shaky";
}

/** Status-preserving wrapper keeping "could not read", "not on record", and "nothing found" distinct. */
export function stateWithStatus(
  history: unknown,
  now: number,
): { status: "ok" | "could not read" | "not on record" | "nothing found"; state: NotebookState | null } {
  if (typeof now !== "number" || !Number.isFinite(now)) return { status: "could not read", state: null };
  if (history === null || history === undefined) return { status: "not on record", state: null };
  if (typeof history !== "object") return { status: "could not read", state: null };
  const rawEvents = Array.isArray(history) ? history : (history as BridgeHistory).events;
  if (!Array.isArray(rawEvents)) return { status: "could not read", state: null };
  if (rawEvents.length === 0) return { status: "nothing found", state: "never set up" };
  return { status: "ok", state: state(history as BridgeHistory | BridgeEvent[], now) };
}

/**
 * Where questions go. `current` is where they go now. Shaky changes nothing: before it is down the notebook keeps its turn, and
 * on the way back the document keeps its turn until two good answers in a row.
 */
export function route(currentState: NotebookState, current: NotebookRoute = "notebook"): NotebookRoute {
  if (currentState === "shaky") return current;
  return currentState === "working" ? "notebook" : "document feed";
}

/** One line for #team when questions start going somewhere else, and null when they don't. `current` is where they went until now. */
export function say(before: NotebookState, after: NotebookState, current: NotebookRoute = before === "down" || before === "never set up" ? "document feed" : "notebook"): string | null {
  if (before === after || route(after, current) === current) return null;
  if (after === "down") {
    return "Notebook bridge is down; using the plain document feed (questions answered from the document, no audio).";
  }
  if (after === "working") {
    return "Notebook bridge is working again; routing back to the notebook (audio available).";
  }
  return "Notebook bridge is not set up; using the plain document feed (questions answered from the document, no audio).";
}

/** Build a plain three-line document entry. Private sources return null and never go to the shared document. */
export function feedEntry(source: SourceInput | null | undefined): FeedEntry | null {
  if (!source || typeof source !== "object") return null;
  if (source.private === true) return null;
  const title = cleanText(source.title, 120) || "Untitled";
  const link = cleanText(source.link ?? source.url, 300);
  if (!link) return null;
  const date =
    typeof source.date === "number" && Number.isFinite(source.date)
      ? new Date(source.date).toISOString().slice(0, 10)
      : cleanText(source.date, 40) || "not on record";
  const rawLines = Array.isArray(source.lines)
    ? source.lines.map((l) => cleanText(l, 180)).filter(Boolean)
    : cleanText(source.summary, 500)
        .split(/(?<=[.!?])\s+/)
        .map((l) => l.trim())
        .filter(Boolean);
  const lines: [string, string, string] = [rawLines[0] ?? "not on record", rawLines[1] ?? "", rawLines[2] ?? ""];
  return { key: normalizeKey(link), title, link, date, lines };
}

/** Append a source to a shared feed, deduplicating so the same source twice is one entry. */
export function appendFeed(feed: FeedEntry[], source: SourceInput): { feed: FeedEntry[]; added: boolean } {
  const entry = feedEntry(source);
  if (!entry) return { feed: [...feed], added: false };
  if (feed.some((existing) => existing.key === entry.key)) {
    return { feed: [...feed], added: false };
  }
  return { feed: [...feed, entry], added: true };
}

/** Return feed entries missing from the notebook so they can be added back after recovery. */
export function missing(notebookSources: Array<{ link?: string; url?: string; key?: string }>, feed: FeedEntry[]): FeedEntry[] {
  const have = new Set(
    (Array.isArray(notebookSources) ? notebookSources : [])
      .map((s) => normalizeKey(String(s?.key ?? s?.link ?? s?.url ?? "")))
      .filter(Boolean),
  );
  return (Array.isArray(feed) ? feed : []).filter((entry) => entry && !have.has(entry.key));
}

// ── part 2 (#554): history, sorting of failures, the notes answer, and the desk that ties them to Harbor ─────────────
// Still no network and no clock of its own: everything outside comes in through `DeskIO`.

export type FailKind = "no answer in time" | "broken" | "server error" | "bad question" | "not found" | "rate limit" | "sign-in needed";
/** Only these three say the notebook itself is not answering. The other four say something about the one request. */
export const COUNTS_TOWARD_DOWN: ReadonlySet<FailKind> = new Set<FailKind>(["no answer in time", "broken", "server error"]);
export const HISTORY_KEEP = 50;
export const ASK_TIMEOUT_MS = 10 * 60 * 1000;
export const PROBE_EVERY_MS = 30 * 60 * 1000;
export const PROBE_SHAKY_MS = 5 * 60 * 1000;
const KEY = "notebook-bridge";
const MAX_PENDING = 100;
const MARK_MS = DAY_MS;

export interface Rec {
  at: number;
  ok: boolean;
  kind?: FailKind;
  op?: string;
}
/** A question sent and not yet answered (or answered by the document, kept a day so a late answer is dropped). */
export interface Pending {
  key: string;
  at: number;
  question: string;
  spaceId: string;
  rootId: string;
  fallback?: boolean;
}
export interface Saved {
  events: Rec[];
  route: NotebookRoute;
  feed: FeedEntry[];
  sent: string[];
  pending: Pending[];
  probeAt: number;
}
export const emptySaved = (): Saved => ({ events: [], route: "notebook", feed: [], sent: [], pending: [], probeAt: 0 });

const KINDS: readonly FailKind[] = ["no answer in time", "broken", "server error", "bad question", "not found", "rate limit", "sign-in needed"];

/** Sort one failure. Order matters: a rate limit or a sign-in is never mistaken for "broken". */
export function classifyFailure(i: { status?: number; auth?: boolean; text?: string; timedOut?: boolean }): FailKind {
  const t = typeof i.text === "string" ? i.text.toLowerCase() : "";
  const s = typeof i.status === "number" ? i.status : 0;
  if (i.timedOut) return "no answer in time";
  if (i.auth || s === 401 || s === 403 && !/rate|abuse|secondary/.test(t) || /\bsign[ -]?in\b|\blog[ -]?in\b|unauthori[sz]ed|auth(entication)? (failed|expired)|cookie/.test(t)) return "sign-in needed";
  if (s === 429 || /rate.?limit|too many requests|quota|throttl/.test(t)) return "rate limit";
  if (s === 404 || /not found|no such notebook|no notebook/.test(t)) return "not found";
  if (s === 400 || s === 422 || /bad question|invalid (question|request)|empty question|question (is )?(too long|empty)/.test(t)) return "bad question";
  if (s >= 500 || /server error|internal error|bad gateway|service unavailable|\b5\d\d\b/.test(t)) return "server error";
  if (/timed? ?out|timeout|no answer|deadline/.test(t)) return "no answer in time";
  return "broken";
}

/** The status code in Harbor's own GitHub error text ("GitHub POST /x → 404 …"), or undefined. */
export function statusFromError(err: unknown): number | undefined {
  const m = /→ (\d{3})\b/.exec(String(err));
  return m ? Number(m[1]) : undefined;
}

function counts(e: Rec): boolean {
  return e.ok || !e.kind || COUNTS_TOWARD_DOWN.has(e.kind);
}

/** The state, from `state` and the history only. Failures that are about one request are kept on record but not passed on. */
export function judge(s: Saved, now: number): NotebookState {
  return state({ configured: true, events: s.events.filter(counts).map((e) => ({ at: e.at, ok: e.ok })) }, now);
}

function cleanRec(e: unknown): Rec | null {
  if (!e || typeof e !== "object") return null;
  const r = e as Record<string, unknown>;
  if (typeof r.at !== "number" || !Number.isFinite(r.at) || typeof r.ok !== "boolean") return null;
  const kind = KINDS.find((k) => k === r.kind);
  return { at: r.at, ok: r.ok, ...(kind && !r.ok ? { kind } : {}), ...(typeof r.op === "string" ? { op: r.op.slice(0, 20) } : {}) };
}

/** Read what was saved. "not on record" (nothing there) and "could not read" (there, but wrong) stay different. */
export function readSaved(raw: unknown): { saved: Saved; status: "ok" | "not on record" | "could not read" } {
  if (raw === undefined || raw === null) return { saved: emptySaved(), status: "not on record" };
  if (typeof raw !== "object" || !Array.isArray((raw as Saved).events)) return { saved: emptySaved(), status: "could not read" };
  const r = raw as Partial<Saved>;
  const events = (r.events ?? []).map(cleanRec).filter((e): e is Rec => e !== null).sort((a, b) => a.at - b.at).slice(-HISTORY_KEEP);
  const pending = (Array.isArray(r.pending) ? r.pending : []).filter(
    (p): p is Pending => !!p && typeof p.key === "string" && typeof p.at === "number" && typeof p.question === "string" && typeof p.spaceId === "string" && typeof p.rootId === "string",
  );
  return {
    saved: {
      events,
      route: r.route === "document feed" ? "document feed" : "notebook",
      feed: (Array.isArray(r.feed) ? r.feed : []).filter((e): e is FeedEntry => !!e && typeof e.key === "string" && typeof e.link === "string"),
      sent: (Array.isArray(r.sent) ? r.sent : []).filter((k): k is string => typeof k === "string").slice(-200),
      pending: pending.slice(-MAX_PENDING),
      probeAt: typeof r.probeAt === "number" && Number.isFinite(r.probeAt) ? r.probeAt : 0,
    },
    status: "ok",
  };
}

export const pendingKey = (spaceId: string, rootId: string): string => `${spaceId}\u0000${rootId}`;

// ── the answer from the notes ──
const STOP = new Set("the and for are but not you your what when where which who how why did does with from that this have has had was were will would could should about into than then them they there their can any all our out use using used ask tell please notebook".split(" "));

/** Notes whose name shares words with the question first, then the newest: only so many are read. */
export function pickNotes(paths: string[], question: string, max: number): string[] {
  const ts = terms(question), score = (p: string) => ts.filter((t) => p.toLowerCase().includes(t)).length;
  return [...paths].sort((a, b) => score(b) - score(a) || b.localeCompare(a)).slice(0, max);
}

function terms(q: string): string[] {
  const words = q.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set(words)].slice(0, 12);
}
const safe = (s: string): string => s.replace(/@/g, "@​").replace(/`/g, "'");

/**
 * Answer from notes Harbor has already read, with no model. Says where it came from and that the notebook is down.
 * `nothing found` is its own answer: never an invented one.
 */
export function answerFromNotes(question: string, notes: Array<{ path: string; text: string }>, unread = 0): { found: boolean; text: string } {
  const head = "📄 The notebook is down, so this comes from the notes in `knowledge/` (not from the notebook; no audio).";
  const ts = terms(typeof question === "string" ? question : "");
  const hits: Array<{ path: string; score: number; lines: string[] }> = [];
  if (ts.length) {
    for (const n of Array.isArray(notes) ? notes : []) {
      if (!n || typeof n.text !== "string" || typeof n.path !== "string") continue;
      const lines = n.text.split(/\r?\n/);
      const lower = n.text.toLowerCase();
      const score = ts.filter((t) => lower.includes(t)).length;
      if (!score) continue;
      const picked = lines.filter((l) => ts.some((t) => l.toLowerCase().includes(t))).map((l) => cleanText(l, 240)).filter(Boolean).slice(0, 3);
      hits.push({ path: n.path, score, lines: picked });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const top = hits.filter((h) => h.score >= Math.min(2, ts.length)).slice(0, 3);
  if (!top.length) return { found: false, text: `${head}\n${unread > 0 ? `I read ${notes.length} notes and ${unread} more were left unread. Nothing in the ones I read` : "Nothing in the notes"} matches that question, so I have no answer. I won't guess.` };
  return { found: true, text: `${head}\n${top.map((h) => `- \`${safe(h.path)}\`:\n${h.lines.map((l) => `  > ${safe(l)}`).join("\n")}`).join("\n")}` };
}

// ── the desk ──
export interface KV {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}
export interface DeskIO {
  kv: KV;
  now(): number;
  configured(): boolean;
  title: string;
  dispatch(op: "ping" | "add" | "ask", payload: Record<string, unknown>): Promise<boolean>;
  readNotes(question: string): Promise<Array<{ path: string; text: string }> & { unread?: number }>;
  tell(spaceId: string, rootId: string, text: string): Promise<void>;
  team(text: string): Promise<void>;
}
export interface ResultIn {
  op: string;
  ok: boolean;
  auth?: boolean;
  text?: string;
  reply?: { spaceId: string; rootId: string } | null;
}

export class NotebookDesk {
  private chain: Promise<unknown> = Promise.resolve();
  private io: DeskIO;
  constructor(io: DeskIO) {
    this.io = io;
  }

  /** One thing at a time: two events at once never write over each other. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private async load(): Promise<{ s: Saved; writable: boolean }> {
    const raw = await this.io.kv.get(KEY), r = readSaved(raw);
    // Unreadable is kept beside it for a person, and a new history starts. Otherwise nothing would ever be recorded again.
    if (r.status === "could not read") await this.io.kv.put(`${KEY}:unreadable`, raw);
    return { s: r.saved, writable: true };
  }
  private async save(s: Saved, writable: boolean): Promise<void> {
    if (writable) await this.io.kv.put(KEY, s);
  }

  /** Put an answer on record (or just let time pass) and see whether questions now go somewhere else. */
  private note(s: Saved, rec: Rec | null, now: number): { s: Saved; msg: string | null; after: NotebookState; flipped: boolean } {
    const before = judge(s, now);
    let n = rec ? { ...s, events: [...s.events, rec].slice(-HISTORY_KEEP) } : s;
    const after = judge(n, now);
    // "never set up" (nothing counted yet) moves nothing: it is not "down".
    const msg = after === "never set up" ? null : say(before, after, n.route);
    const next = after === "never set up" ? n.route : route(after, n.route);
    const flipped = next !== n.route;
    n = { ...n, route: next };
    return { s: n, msg, after, flipped };
  }

  private async fallbackText(question: string): Promise<string> {
    let notes: Array<{ path: string; text: string }> & { unread?: number };
    try {
      notes = await this.io.readNotes(question);
    } catch (err) {
      return `📄 The notebook is down and I could not read the notes in \`knowledge/\` either (${cleanText(String(err), 120)}). Nothing to answer from.`;
    }
    return answerFromNotes(question, notes, notes.unread ?? 0).text;
  }

  private async announce(msg: string | null, flipped: boolean, s: Saved): Promise<Saved> {
    if (msg) await this.io.team(msg).catch(() => undefined);
    if (flipped && s.route === "notebook" && s.feed.length) return this.catchUp(s);
    return s;
  }

  /** Back again: send what waited in the feed list (only what the notebook has not been sent). */
  private async catchUp(s: Saved): Promise<Saved> {
    const todo = missing(s.sent.map((key) => ({ key })), s.feed);
    if (!todo.length) return { ...s, feed: [] };
    const items = [
      ...todo.map((e) => ({ url: e.link })),
      { title: `Harbor feed while the notebook was down — ${todo.length} source(s)`, content: todo.map((e) => `## ${e.title}\nSource: ${e.link} (${e.date})\n${e.lines.filter(Boolean).join("\n")}`).join("\n\n") },
    ];
    const ok = await this.io.dispatch("add", { items }).catch(() => false);
    if (!ok) return s; // stays in the list; tried again on the next tick
    return { ...s, feed: [], sent: [...s.sent, ...todo.map((e) => e.key)].slice(-200) };
  }

  /** "Ask the notebook". Returns the words for the thread. */
  ask(question: string, spaceId: string, rootId: string, who: string): Promise<string> {
    let sent = false;
    const plain = async (): Promise<string> => {
      await this.io.dispatch("ask", { question: question.slice(0, 2000), who, reply: { spaceId, rootId } });
      return `📚 Asking the **${this.io.title}** notebook… the answer lands here in about a minute.`;
    };
    return this.lock(async () => {
      try {
        const now = this.io.now();
        const { s, writable } = await this.load();
        if (s.route === "document feed") return await this.fallbackText(question);
        const key = pendingKey(spaceId, rootId);
        try {
          sent = await this.io.dispatch("ask", { question: question.slice(0, 2000), who, reply: { spaceId, rootId } });
        } catch (err) {
          const kind = classifyFailure({ status: statusFromError(err), text: String(err) });
          const r = this.note(s, { at: now, ok: false, kind, op: "ask" }, now);
          const s2 = await this.announce(r.msg, r.flipped, r.s);
          await this.save(s2, writable);
          if (s2.route === "document feed" && COUNTS_TOWARD_DOWN.has(kind)) return await this.fallbackText(question);
          return `📚 The notebook bridge didn't take that question: ${kind}.${kind === "rate limit" ? " It waits; try again in a few minutes." : ""}`;
        }
        const pending = [...s.pending.filter((p) => p.key !== key), { key, at: now, question: question.slice(0, 2000), spaceId, rootId }].slice(-MAX_PENDING);
        await this.save({ ...s, pending }, writable);
        return `📚 Asking the **${this.io.title}** notebook… the answer lands here in about a minute.`;
      } catch (err) {
        if (sent) return `📚 Asking the **${this.io.title}** notebook… the answer lands here in about a minute.`;
        console.error(JSON.stringify({ msg: "notebook desk failed; asking plainly", error: String(err).slice(0, 200) }));
        return await plain();
      }
    });
  }

  /** The bridge reported. Always recorded. `post: false` means the thread already has its answer. */
  result(r: ResultIn): Promise<{ post: boolean; text?: string }> {
    return this.lock(async () => {
      const now = this.io.now();
      const { s, writable } = await this.load();
      const key = r.reply?.spaceId && r.reply.rootId ? pendingKey(r.reply.spaceId, r.reply.rootId) : null;
      const mine = key ? s.pending.find((p) => p.key === key) : undefined;
      const probe = !key && r.op === "ping" ? s.pending.find((p) => p.key === "probe") : undefined;
      const kind = r.ok ? undefined : classifyFailure({ auth: r.auth, text: r.text });
      const rec: Rec = { at: now, ok: r.ok, ...(kind ? { kind } : {}), op: String(r.op).slice(0, 20) };
      const n = this.note(s, rec, now);
      let cur: Saved = { ...n.s, pending: n.s.pending.filter((p) => p !== mine && p !== probe) };
      cur = await this.announce(n.msg, n.flipped, cur);
      await this.save(cur, writable);
      if (probe) return { post: false };
      if (mine?.fallback) return { post: false }; // the document already answered this one: not twice
      if (r.ok) return { post: true };
      const detail = cleanText(r.text, 300);
      if (kind === "rate limit") return { post: true, text: `⏳ Notebook bridge (${r.op}): rate limit. It waits; nothing is switched to the document. ${detail}`.trim() };
      if (mine && kind && COUNTS_TOWARD_DOWN.has(kind) && cur.route === "document feed") {
        const text = await this.fallbackText(mine.question);
        await this.save({ ...cur, pending: [...cur.pending, { ...mine, fallback: true, at: now }] }, writable);
        await this.io.tell(mine.spaceId, mine.rootId, text).catch(() => undefined);
        return { post: false };
      }
      return { post: true, text: `⚠️ Notebook bridge (${r.op}) failed: ${kind}. ${detail}`.trim() };
    });
  }

  /** Every few minutes: questions with no answer in time, a probe while it is down, time itself. Never throws. */
  tick(): Promise<void> {
    return this.lock(async () => {
      if (!this.io.configured()) return;
      const now = this.io.now();
      const { s: s0, writable } = await this.load();
      if (!s0.events.length && !s0.pending.length && !s0.feed.length) return;
      let s: Saved = { ...s0, pending: s0.pending.filter((p) => !p.fallback || now - p.at < MARK_MS) };
      const late = s.pending.filter((p) => !p.fallback && now - p.at >= ASK_TIMEOUT_MS);
      s = { ...s, pending: s.pending.filter((p) => !late.includes(p)) };
      let msg: string | null = null;
      let flipped = false;
      for (const p of late) {
        const r = this.note(s, { at: now, ok: false, kind: "no answer in time", op: p.key === "probe" ? "ping" : "ask" }, now);
        s = r.s;
        msg = msg ?? r.msg;
        flipped = flipped || r.flipped;
      }
      const r0 = this.note(s, null, now); // time alone can make it down
      s = r0.s;
      msg = msg ?? r0.msg;
      flipped = flipped || r0.flipped;
      const answered: Array<{ p: Pending; text: string }> = [];
      for (const p of late) {
        if (p.key === "probe") continue;
        if (s.route === "document feed") {
          answered.push({ p, text: await this.fallbackText(p.question) });
          s = { ...s, pending: [...s.pending, { ...p, fallback: true, at: now }] };
        } else answered.push({ p, text: "📚 The notebook gave no answer in time. I'll try the document if it is down; ask again in a few minutes." });
      }
      if (s.route === "document feed" && !s.pending.some((p) => p.key === "probe") && now - s.probeAt >= (judge(s, now) === "shaky" ? PROBE_SHAKY_MS : PROBE_EVERY_MS)) {
        s = { ...s, probeAt: now };
        if (await this.io.dispatch("ping", {}).catch(() => false)) s = { ...s, pending: [...s.pending, { key: "probe", at: now, question: "", spaceId: "", rootId: "" }] };
      }
      s = await this.announce(msg, flipped, s);
      if (s.route === "notebook" && s.feed.length && !flipped) s = await this.catchUp(s);
      await this.save(s, writable);
      for (const a of answered) await this.io.tell(a.p.spaceId, a.p.rootId, a.text).catch(() => undefined);
    }).catch((err) => console.error(JSON.stringify({ msg: "notebook tick failed", error: String(err).slice(0, 200) })));
  }

  /** New shared sources while down wait in the feed list (private ones never do). True = hold them back from the notebook. */
  hold(sources: SourceInput[]): Promise<boolean> {
    return this.lock(async () => {
      const { s, writable } = await this.load();
      if (s.route !== "document feed") return false;
      let feed = s.feed;
      for (const src of sources) feed = appendFeed(feed, { ...src, private: src.private === true }).feed;
      await this.save({ ...s, feed }, writable);
      return true;
    });
  }

  async isDown(): Promise<boolean> {
    try {
      return (await this.load()).s.route === "document feed";
    } catch {
      return false;
    }
  }
}
