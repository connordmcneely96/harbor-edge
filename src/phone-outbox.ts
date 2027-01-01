// Phone outbox (runway 311): ideas, messages and votes written with no signal are sent once, in order, when it returns.
// Pure code: no network, no model, no clock. The caller passes the time in. Nothing in Harbor calls this yet.
//
// One list is an array of Items. Fields read, and only these names:
//   every item: key (send key), kind ("idea" | "message" | "vote"), thread, at (when put)
//   idea/message: text (the person's words, kept exactly)
//   vote: card, cardVersion (the version the person saw)
// A key is never changed except when an item that was refused is edited; a lost answer keeps its key.
// Items are never dropped by age. "waiting" means waiting to send; "no_answer" waits for its retry time;
// "sending" is in flight; "refused" waits for the person to edit or remove it.
// "Could not read" (bad list or text), "not on record" (no such key) and "nothing" (next has no item) stay apart.

export type Kind = "idea" | "message" | "vote";
type State = "waiting" | "sending" | "no_answer" | "refused";
export type CardVersion = string | number;

export interface NewItem {
  key: string;
  kind: Kind;
  thread: string;
  text?: string;
  card?: string;
  cardVersion?: CardVersion;
}
export interface Item {
  key: string;
  kind: Kind;
  thread: string;
  at: number;
  state: State;
  failures: number;
  dueAt: number;
  text?: string;
  card?: string;
  cardVersion?: CardVersion;
  sendingAt?: number;
  reason?: string;
  baseKey?: string;
  edits?: number;
}
export interface EditChanges { thread?: string; text?: string; card?: string; cardVersion?: CardVersion }
export type Answer =
  | { outcome: "sent" }
  | { outcome: "refused"; reason: string }
  | { outcome: "no answer" }
  | { outcome: "card changed" };

export type PutResult = { ok: true; repeated: boolean; item: Item } | { ok: false; error: string };
export type NextResult = { ok: true; item: Item | null } | { ok: false; error: string };
export type SettleResult =
  | { ok: true; outcome: "sent" }
  | { ok: true; outcome: "refused" | "no answer" | "card changed"; item: Item }
  | { ok: false; error: string };
export type EditResult = { ok: true; item: Item } | { ok: false; error: string };
export type RemoveResult = { ok: true } | { ok: false; error: string };
export type ReadResult = { ok: true; list: Item[] } | { ok: false; error: string };

const UNREADABLE = "Could not read the list.";
const NOT_ON_RECORD = "That item is not on record.";
const BAD_TIME = "The time is not a usable number.";
const SENDING = "It is being sent. Wait for the answer before changing it.";
const MAYBE_SENT = "It may already have been sent. Wait for the answer, or remove it and write a new one.";
/** A send with no word for this long is a lost answer: the thread may not wait for it forever. */
export const LOST_MS = 2 * 60_000;
const RETRY_MS = [5_000, 30_000, 300_000, 1_800_000] as const;
const CHANGED_CARD = "This card changed. Look again";
const KINDS = new Set(["idea", "message", "vote"]);
const STATES = new Set(["waiting", "sending", "no_answer", "refused"]);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.trim().length > 0;
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVersion = (v: unknown): v is CardVersion => isName(v) || (typeof v === "number" && Number.isFinite(v));
const waitFor = (failures: number): number => RETRY_MS[Math.min(Math.max(failures - 1, 0), RETRY_MS.length - 1)]!;

function validItem(v: unknown): v is Item {
  if (!isObj(v)) return false;
  if (!isName(v.key) || typeof v.kind !== "string" || !KINDS.has(v.kind) || !isName(v.thread)) return false;
  if (!isTime(v.at) || typeof v.state !== "string" || !STATES.has(v.state)) return false;
  if (!Number.isInteger(v.failures) || (v.failures as number) < 0 || !isTime(v.dueAt)) return false;
  if (v.kind === "vote") { if (!isName(v.card) || !isVersion(v.cardVersion)) return false; }
  else if (!isName(v.text)) return false;
  if (v.sendingAt !== undefined && !isTime(v.sendingAt)) return false;
  if (v.reason !== undefined && typeof v.reason !== "string") return false;
  if (v.state === "refused" && !isName(v.reason)) return false;
  if (v.state === "sending" && !isTime(v.sendingAt)) return false;
  if (v.baseKey !== undefined && !isName(v.baseKey)) return false;
  if (v.edits !== undefined && (!Number.isInteger(v.edits) || (v.edits as number) < 0)) return false;
  return true;
}
function validList(v: unknown): v is Item[] {
  if (!Array.isArray(v)) return false;
  const keys = new Set<string>();
  for (const it of v) {
    if (!validItem(it) || keys.has(it.key)) return false;
    keys.add(it.key);
  }
  return true;
}
const snapshot = (x: Item): Item => ({ ...x });
const timeOk = (now: unknown): now is number => isTime(now);

/** Add one item. The same key is one item; anything but an idea, a message or a vote is refused in one line. */
export function put(list: Item[], item: NewItem, now: number): PutResult {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const raw: unknown = item;
  if (!isObj(raw)) return { ok: false, error: "Only an idea, a message or a vote can be put." };
  if (typeof raw.kind !== "string" || !KINDS.has(raw.kind)) return { ok: false, error: "Only an idea, a message or a vote can be put." };
  if (!isName(raw.key)) return { ok: false, error: "An item needs its key." };
  if (!isName(raw.thread)) return { ok: false, error: "An item needs its thread." };
  const kind = raw.kind as Kind;
  if (kind === "vote") {
    if (!isName(raw.card)) return { ok: false, error: "A vote needs its card." };
    if (!isVersion(raw.cardVersion)) return { ok: false, error: "A vote needs the card version you saw." };
  } else if (!isName(raw.text)) return { ok: false, error: "An idea or message needs its words." };
  const had = list.find((x) => x.key === raw.key);
  if (had) return { ok: true, repeated: true, item: snapshot(had) };
  const made: Item = { key: raw.key, kind, thread: raw.thread, at: now, state: "waiting", failures: 0, dueAt: now };
  if (kind === "vote") { made.card = raw.card as string; made.cardVersion = raw.cardVersion as CardVersion; }
  else made.text = raw.text as string;
  list.push(made);
  return { ok: true, repeated: false, item: snapshot(made) };
}

/** The one to send now, or null. Oldest first; a thread's oldest item must go first and only one is in flight per thread. */
export function next(list: Item[], now: number): NextResult {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const busy = new Set<string>();
  const head = new Map<string, Item>();
  for (const [i, raw] of list.entries()) {
    let it = raw;
    if (it.state === "sending" && Math.abs(now - it.sendingAt!) >= LOST_MS) { it = noAnswer(it, now); list[i] = it; }
    if (it.state === "refused") continue; // it waits for the person; what was written after it goes on
    if (it.state === "sending") busy.add(it.thread);
    const old = head.get(it.thread);
    if (!old || it.at < old.at) head.set(it.thread, it);
  }
  let pick: Item | null = null;
  let pickAt = 0;
  for (const it of list) {
    if (head.get(it.thread) !== it || busy.has(it.thread)) continue;
    if (it.state !== "waiting" && it.state !== "no_answer") continue;
    if (it.dueAt > now) continue;
    if (!pick || it.at < pickAt) { pick = it; pickAt = it.at; }
  }
  if (!pick) return { ok: true, item: null };
  const at = list.indexOf(pick);
  const sending: Item = { ...pick, state: "sending", sendingAt: now };
  list[at] = sending;
  return { ok: true, item: snapshot(sending) };
}

/** The same item and the same key, to be tried again later. */
function noAnswer(it: Item, now: number): Item {
  const failures = it.failures + 1;
  const kept: Item = { ...it, state: "no_answer", failures, dueAt: now + waitFor(failures) };
  delete kept.sendingAt; delete kept.reason;
  return kept;
}
function find(list: Item[], key: string): number { return list.findIndex((x) => x.key === key); }

/** Take an answer for an item. sent removes it; refused and a changed card wait for the person; no answer keeps the key. */
export function settle(list: Item[], key: string, answer: Answer, now: number): SettleResult {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const i = find(list, key);
  if (i < 0) return { ok: false, error: NOT_ON_RECORD };
  const a: unknown = answer;
  if (!isObj(a) || typeof a.outcome !== "string") return { ok: false, error: "That answer cannot be read." };
  const it = list[i]!;
  if (a.outcome === "sent") { list.splice(i, 1); return { ok: true, outcome: "sent" }; }
  if (a.outcome === "no answer") {
    const kept = noAnswer(it, now);
    list[i] = kept;
    return { ok: true, outcome: "no answer", item: snapshot(kept) };
  }
  if (a.outcome === "refused") {
    if (!isName(a.reason)) return { ok: false, error: "A refusal needs its reason." };
    const kept: Item = { ...it, state: "refused", reason: a.reason, dueAt: now };
    delete kept.sendingAt;
    list[i] = kept;
    return { ok: true, outcome: "refused", item: snapshot(kept) };
  }
  if (a.outcome === "card changed") {
    if (it.kind !== "vote") return { ok: false, error: "Only a vote can come back as a changed card." };
    const kept: Item = { ...it, state: "refused", reason: CHANGED_CARD, dueAt: now };
    delete kept.sendingAt;
    list[i] = kept;
    return { ok: true, outcome: "card changed", item: snapshot(kept) };
  }
  return { ok: false, error: "That answer cannot be read." };
}

/** Change an item that was not sent yet, or was refused. A refused item gets a new key. */
export function edit(list: Item[], key: string, changes: EditChanges, now: number): EditResult {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const i = find(list, key);
  if (i < 0) return { ok: false, error: NOT_ON_RECORD };
  const it = list[i]!;
  if (it.state === "sending") return { ok: false, error: SENDING };
  // The server may hold the first words under this key and would take the new ones for a repeat.
  if (it.state === "no_answer") return { ok: false, error: MAYBE_SENT };
  const raw: unknown = changes;
  if (!isObj(raw)) return { ok: false, error: "There is nothing to change." };
  const allowed = new Set(it.kind === "vote" ? ["thread", "card", "cardVersion"] : ["thread", "text"]);
  const keys = Object.keys(raw);
  if (keys.length === 0) return { ok: false, error: "There is nothing to change." };
  for (const k of keys) if (!allowed.has(k)) return { ok: false, error: "That field can not be edited." };
  const changed: Item = { ...it };
  if (raw.thread !== undefined) { if (!isName(raw.thread)) return { ok: false, error: "A thread needs a name." }; changed.thread = raw.thread; }
  if (raw.text !== undefined) { if (!isName(raw.text)) return { ok: false, error: "An idea or message needs its words." }; changed.text = raw.text; }
  if (raw.card !== undefined) { if (!isName(raw.card)) return { ok: false, error: "A vote needs its card." }; changed.card = raw.card; }
  if (raw.cardVersion !== undefined) { if (!isVersion(raw.cardVersion)) return { ok: false, error: "A vote needs the card version you saw." }; changed.cardVersion = raw.cardVersion; }
  if (it.state === "refused") {
    const base = it.baseKey ?? it.key;
    let n = (it.edits ?? 0) + 1;
    let fresh = `${base}~${n}`;
    const used = new Set(list.map((x) => x.key));
    while (used.has(fresh)) { n++; fresh = `${base}~${n}`; }
    changed.key = fresh; changed.baseKey = base; changed.edits = n;
  }
  changed.state = "waiting"; changed.failures = 0; changed.dueAt = now;
  delete changed.sendingAt; delete changed.reason;
  list[i] = changed;
  return { ok: true, item: snapshot(changed) };
}

/** Remove an item that is not being sent. */
export function remove(list: Item[], key: string): RemoveResult {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  const i = find(list, key);
  if (i < 0) return { ok: false, error: NOT_ON_RECORD };
  if (list[i]!.state === "sending") return { ok: false, error: SENDING };
  list.splice(i, 1);
  return { ok: true };
}

/** "3 waiting to send", "1 needs you", both, or "Nothing waiting". A bad list says it could not be read. */
export function summary(list: unknown): string {
  if (!validList(list)) return UNREADABLE;
  let waiting = 0, needs = 0;
  for (const it of list) { if (it.state === "refused") needs++; else waiting++; }
  if (!waiting && !needs) return "Nothing waiting";
  const parts: string[] = [];
  if (waiting) parts.push(`${waiting} waiting to send`);
  if (needs) parts.push(needs === 1 ? "1 needs you" : `${needs} need you`);
  return parts.join(", ");
}

/** Save the list as text, including in the middle of a send. */
export function save(list: Item[]): string { return JSON.stringify(list); }

/** Read saved text back. A send that was in flight counts as no answer: same key, one failure, next retry after 5 seconds. */
export function read(text: unknown, now: number): ReadResult {
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  if (typeof text !== "string") return { ok: false, error: UNREADABLE };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { ok: false, error: UNREADABLE }; }
  if (!validList(parsed)) return { ok: false, error: UNREADABLE };
  const list = parsed.map((it) => (it.state === "sending" ? noAnswer(it, now) : { ...it }));
  return { ok: true, list };
}
