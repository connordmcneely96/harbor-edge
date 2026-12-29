/**
 * Loop limit (runway 268, part 1): two agents can't keep waking each other.
 *
 * Pure rules. Given a thread's record so far and the next event, say go or stop, with the reason.
 * The record is plain JSON, so IntakeBrain can save it and a restart keeps the count.
 *
 * What counts: an agent's message that mentions another agent. A person's message sets the count back to zero.
 * Harbor's own posts that start a build do not count. One event is judged once, however many ways it arrives.
 */

/** Agent-to-agent hand-offs allowed in a thread since the last person's message. 1 to 3. Set in code by a person only. */
export const LOOP_LIMIT = 2;

export const loopLimit = (): number => (Number.isInteger(LOOP_LIMIT) && LOOP_LIMIT >= 1 && LOOP_LIMIT <= 3 ? LOOP_LIMIT : 2);

export type LoopRole = "person" | "agent" | "harbor" | "unknown";

/** One message in a thread, as far as the loop cares. Never carries the words. */
export interface LoopEvent {
  /** Unique per mention: the invocation id, or m:<messageId>:<agentId> for a message that mentions an agent. */
  key: string;
  messageId: string;
  /** The message's place in the stream, for order. */
  offset: number;
  at: number;
  authorId: string | null;
  role: LoopRole;
  /** Agents this message mentions (never the author). */
  mentions: string[];
}

export interface LoopHop { key: string; messageId: string; from: string; to: string; offset: number; at: number }

export interface LoopStop {
  from: string;
  to: string;
  messageId: string;
  at: number;
  offset: number;
  reason: string;
  posted: boolean;
}

export interface ThreadLoop {
  hops: LoopHop[];
  seen: string[];
  /** Message ids already judged, so one message is one event even when it arrives with and without an invocation id. */
  messages: string[];
  failures: string[];
  done: string[];
  stopped: LoopStop | null;
  /** Stream offset of the newest message known to be in the thread. */
  lastOffset: number;
}

export interface LoopDecision { action: "go" | "stop"; reason: string; post: boolean; fresh: boolean }

export const emptyThread = (): ThreadLoop => ({ hops: [], seen: [], messages: [], failures: [], done: [], stopped: null, lastOffset: 0 });

const CAP = 200;
const tail = <T>(xs: T[]): T[] => (xs.length > CAP ? xs.slice(xs.length - CAP) : xs);

/** A saved record, or an empty one when missing or damaged. */
export function loadThread(saved: unknown): ThreadLoop {
  const t = emptyThread();
  if (!saved || typeof saved !== "object") return t;
  const s = saved as Partial<ThreadLoop>;
  const arr = <T>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);
  t.hops = arr<LoopHop>(s.hops).filter((h) => h && typeof h.from === "string" && typeof h.to === "string");
  t.seen = arr<string>(s.seen).filter((x) => typeof x === "string");
  t.messages = arr<string>(s.messages).filter((x) => typeof x === "string");
  t.failures = arr<string>(s.failures).filter((x) => typeof x === "string");
  t.done = arr<string>(s.done).filter((x) => typeof x === "string");
  t.stopped = s.stopped && typeof s.stopped === "object" && typeof s.stopped.reason === "string" ? { ...s.stopped, posted: !!s.stopped.posted } : null;
  t.lastOffset = typeof s.lastOffset === "number" && Number.isFinite(s.lastOffset) ? s.lastOffset : 0;
  return t;
}

const reset = (t: ThreadLoop): void => { t.hops = []; t.failures = []; t.done = []; t.stopped = null; };

function stop(t: ThreadLoop, e: LoopEvent, to: string, reason: string): LoopDecision {
  const first = !t.stopped;
  if (first) t.stopped = { from: e.authorId ?? "", to, messageId: e.messageId, at: e.at, offset: e.offset, reason, posted: false };
  return { action: "stop", reason: t.stopped!.reason, post: !t.stopped!.posted, fresh: first };
}

/**
 * Judge one event in its thread. Returns the next record and the decision.
 * `post` is true when the thread must get its one "loop stopped" line now.
 */
export function judge(saved: unknown, e: LoopEvent, limit = loopLimit()): LoopDecision & { thread: ThreadLoop } {
  const t = loadThread(saved);
  const lim = Number.isInteger(limit) && limit >= 1 && limit <= 3 ? limit : loopLimit();
  const done = (d: LoopDecision) => ({ ...d, thread: t });
  if (!e || typeof e.key !== "string" || !e.key) return done({ action: "go", reason: "empty", post: false, fresh: false });

  const msgKey = `m:${e.messageId}`;
  const msgSeen = !!e.messageId && t.messages.includes(msgKey);
  if (typeof e.offset === "number" && Number.isFinite(e.offset) && e.offset > t.lastOffset) t.lastOffset = e.offset;

  // A person's message starts the thread over, once per message.
  if (e.role === "person" || e.role === "unknown") {
    if (t.seen.includes(e.key) || msgSeen) return done({ action: "go", reason: "seen", post: false, fresh: false });
    t.seen = tail([...t.seen, e.key]);
    if (e.messageId) t.messages = tail([...t.messages, msgKey]);
    reset(t);
    return done({ action: "go", reason: e.role === "unknown" ? "author unknown, treated as a person" : "person", post: false, fresh: false });
  }

  if (t.seen.includes(e.key) || msgSeen) {
    if (!t.seen.includes(e.key)) t.seen = tail([...t.seen, e.key]);
    if (t.stopped) return done({ action: "stop", reason: t.stopped.reason, post: !t.stopped.posted, fresh: false });
    return done({ action: "go", reason: "seen", post: false, fresh: false });
  }
  t.seen = tail([...t.seen, e.key]);
  if (e.messageId) t.messages = tail([...t.messages, msgKey]);

  // Harbor's own post that starts a build: not a hand-off, and not a person.
  if (e.role === "harbor") {
    if (t.stopped) return done({ action: "stop", reason: t.stopped.reason, post: !t.stopped.posted, fresh: false });
    return done({ action: "go", reason: "harbor", post: false, fresh: false });
  }

  const from = e.authorId ?? "";
  const targets = (Array.isArray(e.mentions) ? e.mentions : []).filter((m) => typeof m === "string" && m);
  const to = targets.find((m) => m !== from) ?? targets[0] ?? "";

  if (t.stopped) return done(stop(t, e, to, t.stopped.reason));

  // An agent can't hand to itself.
  if (targets.length > 0 && targets.every((m) => m === from)) return done(stop(t, e, from, "an agent handed the task to itself"));

  // An agent that marked the task done is not woken again as its next owner.
  if (to && t.done.includes(to)) return done(stop(t, e, to, "it was handed back to an agent that marked the task done"));

  // The same failure twice in one thread.
  if (t.failures.some((f, i) => t.failures.indexOf(f) !== i)) return done(stop(t, e, to, "the same failure happened twice"));

  // Ping-pong: A to B, B to A, then A to B again.
  const n = t.hops.length;
  if (n >= 2 && to) {
    const a = t.hops[n - 2]!, b = t.hops[n - 1]!;
    if (a.from === b.to && a.to === b.from && a.from !== a.to && from === a.from && to === a.to) return done(stop(t, e, to, "two agents kept handing the task back and forth"));
  }

  // The limit: this many hand-offs go through; the next one stops.
  if (n >= lim) return done(stop(t, e, to, "too many agent hand-offs in a row"));

  if (to) t.hops = tail([...t.hops, { key: e.key, messageId: e.messageId, from, to, offset: e.offset, at: e.at }]);
  return done({ action: "go", reason: "ok", post: false, fresh: false });
}

/** Record a failure an agent reported in the thread. */
export function noteFailure(saved: unknown, failureKey: string, signature: string): ThreadLoop {
  const t = loadThread(saved);
  if (!failureKey || t.seen.includes(`f:${failureKey}`)) return t;
  t.seen = tail([...t.seen, `f:${failureKey}`]);
  t.failures = tail([...t.failures, signature]);
  return t;
}

/** Record an agent that closed the task: it finished its turn and handed it to nobody. */
export function noteDone(saved: unknown, agentId: string): ThreadLoop {
  const t = loadThread(saved);
  if (agentId && !t.done.includes(agentId)) t.done = tail([...t.done, agentId]);
  return t;
}

/** A failure's signature: its error text, trimmed and folded, or "failed" when it gave none. */
export const failureSignature = (error: unknown): string => (typeof error === "string" && error.trim() ? error.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 200) : "failed");

/** The one line posted in the thread when it stops. It never says the limit or how to change it. */
export const stopLine = (reason: string): string => `🔁 Loop stopped: ${reason}. A person should reply in this thread to go on.`;

/** The status line: the count of stopped threads, shown as "Loop stopped". */
export const loopStatusLine = (stopped: number): string => `Loop stopped: ${stopped}`;
