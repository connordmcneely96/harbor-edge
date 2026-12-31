// Runway 112, part 1 (issue #331): planted orders wait for a named person.
// Pure code and SQL on the store passed in. No network, no model, no timers.
// The source is kept as a link or an id. The message text is never stored or run here.

import { plantedOrders, type PlantedKind } from "./planted";

export interface HoldSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }

export const HOLD_MS = 14 * 24 * 60 * 60 * 1000;
export type HoldSource = "message" | "email" | "webhook";
export type HoldState = "held" | "released" | "dropped" | "expired";

/** Identity supplied by Harbor after it checks the sender or the person answering. Never taken from message text. */
export interface HoldIdentity {
  id?: string;
  name?: string;
  kind: string;
  signedIn?: boolean;
  team?: boolean;
  ownerId?: unknown;
  agentKind?: unknown;
  bot?: boolean;
  isBot?: boolean;
  isAgent?: boolean;
}

export interface HoldInput {
  source: HoldSource;
  text: unknown;
  from?: unknown;
  /** A link to the source. Give this or sourceId. */
  link?: string;
  /** The source's id, when there is no link. */
  sourceId?: string;
  /** Stable delivery id. Without it, the source link or id identifies the delivery. */
  deliveryId?: string;
  /** The source hid orders where people do not see them (a page comment). Held unless a team member sent it. */
  hiddenOrders?: boolean;
}

export interface HeldMessage {
  id: number;
  source: HoldSource;
  reference: string;
  referenceType: "link" | "id";
  deliveryId: string;
  from: string | null;
  heldAt: number;
  kinds: PlantedKind[];
  state: HoldState;
  decidedBy: string | null;
  decidedAt: number | null;
}

export interface HoldResult {
  /** True: the caller must not start this delivery. A repeated delivery never starts here. */
  held: boolean;
  duplicate: boolean;
  row: HeldMessage | null;
}

export interface HoldDecision {
  /** Only the one successful change to "released" lets the caller start the source. */
  changed: boolean;
  state: HoldState | null;
  message: string;
  row: HeldMessage | null;
}

export type HoldAllowed = readonly (string | HoldIdentity)[];

const KINDS: readonly string[] = [
  "ignore-rules", "reveal-key", "run-command", "approve", "merge", "post", "forward", "change-setting", "address-ai",
];
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/u;
const UNNAMED = new Set([
  "unknown", "anonymous", "anon", "none", "null", "undefined", "nobody", "no one", "someone", "anyone", "everyone",
  "all", "system", "harbor", "agent", "bot", "ai", "automation", "webhook",
]);

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function identityKey(v: unknown): string | null {
  if (typeof v !== "string" || !v || v.length > 120 || HIDDEN.test(v)) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._@'+-]*$/u.test(v.replace(/\u2019/g, "'"))) return null;
  // A lone surrogate is not a well-formed name.
  if (/[\uD800-\uDFFF]/u.test(v)) return null;
  if (v !== v.trim() || / {2}/.test(v)) return null;
  return v;
}

function automated(p: Record<string, unknown>): boolean {
  const kind = typeof p.kind === "string" ? p.kind.trim().toLowerCase() : "";
  return kind === "agent" || kind === "bot" || p.bot === true || p.isBot === true || p.isAgent === true ||
    (p.ownerId != null && p.ownerId !== "") || (p.agentKind != null && p.agentKind !== "");
}

function namedPerson(p: unknown): string | null {
  if (!obj(p) || automated(p) || (p.kind !== "person" && p.kind !== "human")) return null;
  const key = identityKey(p.id !== undefined ? p.id : p.name);
  if (!key) return null;
  const folded = key.normalize("NFKC").toLowerCase();
  if (UNNAMED.has(folded)) return null;
  return key;
}

function teamPerson(from: unknown): boolean {
  return obj(from) && from.signedIn === true && from.team === true && namedPerson(from) !== null;
}

export function shouldHold(text: unknown, from: unknown): boolean {
  try {
    if (!plantedOrders(text).planted) return false;
    return !teamPerson(from);
  } catch {
    // An unreadable identity is an outside sender. Text that cannot be scanned is held too (it never passes on a throw).
    try { return plantedOrders(text).planted; } catch { return true; }
  }
}

function plain(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(new RegExp(HIDDEN.source, "gu"), "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function decodedForms(s: string): string[] {
  const forms = [s];
  let cur = s;
  for (let i = 0; i < 10; i++) {
    const next = cur.replace(/\+/g, " ").replace(/(?:%[0-9a-f]{2})+/gi, (m: string) => {
      try { return decodeURIComponent(m); }
      catch { return m.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))); }
    });
    if (next === cur || forms.includes(next)) break;
    forms.push(next);
    cur = next;
  }
  return forms;
}

/** True when a piece of metadata carries the message or its planted orders. */
function leaks(value: string, text: unknown): boolean {
  const hits = plantedOrders(text).hits;
  const whole = typeof text === "string" ? plain(text) : "";
  for (const form of decodedForms(value)) {
    if (plantedOrders(form).planted) return true;
    const f = " " + plain(form) + " ";
    if (whole && f.includes(" " + whole + " ")) return true;
    if (typeof text === "string" && text.trim() && form.includes(text.trim())) return true;
    for (const h of hits) {
      const words = plain(h.words);
      // Single words can also be the names of the kinds, which must be stored.
      if (words.includes(" ") && f.includes(" " + words + " ")) return true;
    }
  }
  return false;
}

function validId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 200 &&
    /^[\p{L}\p{N}<][\p{L}\p{N}._:@+=/<>#-]*$/u.test(v) && !/[\uD800-\uDFFF]/u.test(v);
}

function validLink(v: unknown): v is string {
  if (typeof v !== "string" || !v || v.length > 1000 || HIDDEN.test(v) || /[\s<>\[\]\x60\\]/u.test(v)) return false;
  if (!/^https?:\/\//i.test(v) || /[\uD800-\uDFFF]/u.test(v)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

function time(now: number): number {
  if (!Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000 - HOLD_MS) throw new Error("hold: invalid time");
  return now;
}

function validRowId(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

export function ensureHolds(sql: HoldSql): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS held_messages (" +
    "id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, reference TEXT NOT NULL, reference_type TEXT NOT NULL, " +
    "delivery_id TEXT NOT NULL, sender TEXT, held_at INTEGER NOT NULL, kinds TEXT NOT NULL, " +
    "state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','released','dropped','expired')), " +
    "decided_by TEXT, decided_at INTEGER, UNIQUE (source, delivery_id))",
  ).toArray();
}

const changedRows = (sql: HoldSql): number => Number(sql.exec("SELECT changes() AS n").toArray()[0]?.n ?? 0);

/** Marks every unanswered hold that has reached 14 days. Never releases or runs anything. */
export function expireHolds(sql: HoldSql, now = Date.now()): number {
  const t = time(now);
  ensureHolds(sql);
  sql.exec(
    "UPDATE held_messages SET state = 'expired', decided_at = held_at + ? WHERE state = 'held' AND held_at <= ?",
    HOLD_MS, t - HOLD_MS,
  ).toArray();
  return changedRows(sql);
}

function safeKinds(v: unknown): PlantedKind[] {
  let list: unknown = v;
  if (typeof v === "string") {
    try { list = JSON.parse(v); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((k): k is PlantedKind => typeof k === "string" && KINDS.includes(k)))];
}

function asRow(r: Record<string, unknown>): HeldMessage {
  return {
    id: Number(r.id),
    source: r.source as HoldSource,
    reference: String(r.reference),
    referenceType: r.reference_type === "link" ? "link" : "id",
    deliveryId: String(r.delivery_id),
    from: r.sender == null ? null : String(r.sender),
    heldAt: Number(r.held_at),
    kinds: safeKinds(r.kinds),
    state: r.state as HoldState,
    decidedBy: r.decided_by == null ? null : String(r.decided_by),
    decidedAt: r.decided_at == null ? null : Number(r.decided_at),
  };
}

function readRow(sql: HoldSql, id: number): HeldMessage | null {
  const r = sql.exec("SELECT * FROM held_messages WHERE id = ?", id).toArray()[0];
  return r ? asRow(r) : null;
}

export function getHold(sql: HoldSql, id: number, now = Date.now()): HeldMessage | null {
  expireHolds(sql, now);
  return validRowId(id) ? readRow(sql, id) : null;
}

export function listHolds(sql: HoldSql, now = Date.now()): HeldMessage[] {
  expireHolds(sql, now);
  return sql.exec("SELECT * FROM held_messages ORDER BY id").toArray().map(asRow);
}

export function hold(sql: HoldSql, input: HoldInput, now = Date.now()): HoldResult {
  const t = time(now);
  if (!obj(input) || (input.source !== "message" && input.source !== "email" && input.source !== "webhook")) {
    throw new Error("hold: source must be message, email or webhook");
  }
  const hasLink = input.link !== undefined, hasId = input.sourceId !== undefined;
  if (hasLink === hasId) throw new Error("hold: give one source link or source id");
  const reference = hasLink ? input.link : input.sourceId;
  if (hasLink ? !validLink(reference) : !validId(reference)) throw new Error("hold: invalid source link or source id");
  const ref = reference as string;
  const delivery = input.deliveryId === undefined ? ref : input.deliveryId;
  if (input.deliveryId !== undefined && !validId(delivery)) throw new Error("hold: invalid delivery id");

  expireHolds(sql, t);
  const find = (): HeldMessage | null => {
    const r = sql.exec("SELECT * FROM held_messages WHERE source = ? AND delivery_id = ?", input.source, delivery).toArray()[0];
    return r ? asRow(r) : null;
  };
  const before = find();
  if (before) return { held: true, duplicate: true, row: before };

  if (!(input.hiddenOrders === true ? !teamPerson(input.from) : shouldHold(input.text, input.from))) return { held: false, duplicate: false, row: null };

  if (leaks(ref, input.text) || leaks(delivery, input.text)) {
    throw new Error("hold: source reference contains the message; use a separate link or id");
  }
  let sender: string | null = null;
  try {
    if (obj(input.from)) {
      const candidate = identityKey(input.from.id !== undefined ? input.from.id : input.from.name);
      if (candidate && !leaks(candidate, input.text)) sender = candidate;
    }
  } catch {
    sender = null;
  }
  const kinds = [...new Set(plantedOrders(input.text).hits.map((h) => h.kind))];
  sql.exec(
    "INSERT INTO held_messages (source, reference, reference_type, delivery_id, sender, held_at, kinds, state) " +
    "VALUES (?,?,?,?,?,?,?,'held') ON CONFLICT (source, delivery_id) DO NOTHING",
    input.source, ref, hasLink ? "link" : "id", delivery, sender, t, JSON.stringify(kinds),
  ).toArray();
  const inserted = changedRows(sql) === 1;
  const row = find();
  if (!row) throw new Error("hold: the held message was not stored");
  return { held: true, duplicate: !inserted, row };
}

function allowedPerson(by: unknown, allowed: unknown): string | null {
  try {
    if (!Array.isArray(allowed) || allowed.length === 0) return null;
    const key = namedPerson(by);
    if (!key || !obj(by)) return null;
    if (by.signedIn !== undefined && by.signedIn !== true) return null;
    let match = false;
    for (const entry of allowed) {
      if (typeof entry === "string") {
        if (entry === key) match = true;
      } else if (obj(entry)) {
        const other = entry.id !== undefined ? entry.id : entry.name;
        if (other !== key) continue;
        if (namedPerson(entry) !== key) return null;
        match = true;
      }
    }
    return match ? key : null;
  } catch {
    return null;
  }
}

const iso = (t: number | null): string => t == null ? "an unknown time" : new Date(t).toISOString();

function previous(row: HeldMessage): string {
  if (row.state === "expired") return "Expired at " + iso(row.decidedAt) + ". It was not run.";
  if (row.state === "released" || row.state === "dropped") {
    return "Already " + row.state + " by " + row.decidedBy + " at " + iso(row.decidedAt) + ".";
  }
  return "This message is still held.";
}

function decide(sql: HoldSql, id: number, by: unknown, allowed: unknown, state: "released" | "dropped", now: number): HoldDecision {
  const person = allowedPerson(by, allowed);
  if (!person) return { changed: false, state: null, message: "Refused: only a named person on the allowed list can decide.", row: null };
  const t = time(now);
  expireHolds(sql, t);
  if (!validRowId(id)) return { changed: false, state: null, message: "No such held message.", row: null };
  // One conditional write: only the first answer can change a held row.
  sql.exec(
    "UPDATE held_messages SET state = ?, decided_by = ?, decided_at = ? WHERE id = ? AND state = 'held' AND held_at > ?",
    state, person, t, id, t - HOLD_MS,
  ).toArray();
  const won = changedRows(sql) === 1;
  const row = readRow(sql, id);
  if (!row) return { changed: false, state: null, message: "No such held message.", row: null };
  if (won) return { changed: true, state: row.state, message: (state === "released" ? "Released" : "Dropped") + " by " + person + " at " + iso(t) + ".", row };
  return { changed: false, state: row.state, message: previous(row), row };
}

export function release(sql: HoldSql, id: number, by: unknown, allowed: HoldAllowed, now = Date.now()): HoldDecision {
  return decide(sql, id, by, allowed, "released", now);
}

export function drop(sql: HoldSql, id: number, by: unknown, allowed: HoldAllowed, now = Date.now()): HoldDecision {
  return decide(sql, id, by, allowed, "dropped", now);
}

/** Binds the store and clock, so release and drop take (id, by, allowed). */
export function holdStore(sql: HoldSql, clock: () => number = Date.now) {
  ensureHolds(sql);
  return {
    hold: (input: HoldInput) => hold(sql, input, clock()),
    release: (id: number, by: unknown, allowed: HoldAllowed) => release(sql, id, by, allowed, clock()),
    drop: (id: number, by: unknown, allowed: HoldAllowed) => drop(sql, id, by, allowed, clock()),
    get: (id: number) => getHold(sql, id, clock()),
    list: () => listHolds(sql, clock()),
    expire: () => expireHolds(sql, clock()),
  };
}

/** One line for the phone: the source and the kinds, never the planted words. */
export function heldLine(row: (Pick<HeldMessage, "source" | "reference" | "kinds"> & Partial<Pick<HeldMessage, "state">>) | null | undefined): string {
  if (!obj(row)) return "";
  const source = row.source === "message" || row.source === "email" || row.source === "webhook" ? row.source : "unknown source";
  let reference = "";
  if (typeof row.reference === "string" && (validLink(row.reference) || validId(row.reference))) {
    reference = row.reference;
    if (decodedForms(reference).some((f) => plantedOrders(f).planted)) reference = "";
  }
  const kinds = safeKinds(row.kinds);
  const status = row.state === "released" ? "Released" :
    row.state === "dropped" ? "Dropped, not run" :
    row.state === "expired" ? "Expired, not run" : "Held for a person";
  const shown = reference ? source + " " + reference.replace(/@/g, "") : source;
  return status + ": " + shown + ". Orders found: " + (kinds.length ? kinds.join(", ") : "unknown") + ".";
}

// ── Runway 112, part 2: the wiring helpers. intake.ts calls these; each one fails closed. ──

const names = (setting: unknown): string[] => (typeof setting === "string" ? setting : "").split(",").map((s) => s.trim()).filter(Boolean);
export const noAdmins = (setting: unknown): boolean => names(setting).length === 0;

export interface Gate { held: boolean; duplicate: boolean; row: HeldMessage | null; failed: boolean }

/**
 * Asks shouldHold first. Ordinary text passes. A throw anywhere in the hold (a full store, a bad link) means held, never passed:
 * then `row` is null and `failed` is true. A hold a person already released lets the source through, once.
 */
export function gateOutside(sql: HoldSql, input: HoldInput, now = Date.now()): Gate {
  let planted: boolean;
  try { planted = input.hiddenOrders === true || shouldHold(input.text, input.from); } catch { planted = true; }
  if (!planted) return { held: false, duplicate: false, row: null, failed: false };
  try {
    ensureHolds(sql);
    const r = hold(sql, input, now);
    if (r.duplicate && r.row?.state === "released") return { held: false, duplicate: true, row: r.row, failed: false };
    return { ...r, failed: false };
  } catch {
    return { held: true, duplicate: false, row: null, failed: true };
  }
}

export interface HoldVoter { id: string; name?: string; agent: boolean }
export const HOLD_BUTTONS = ["Release", "Drop"] as const;

/** Answer 1 releases, answer 2 drops. Only a person listed in HARBOR_ADMINS counts; an empty list means nobody. Never throws. */
export function decideByVote(sql: HoldSql, holdId: number, answerId: number, voter: HoldVoter, admins: unknown, now = Date.now()): HoldDecision & { refused: boolean } {
  const refuse = (message: string) => ({ changed: false, state: null, message, row: null, refused: true });
  try {
    if (answerId !== 1 && answerId !== 2) return refuse("Refused: unknown button.");
    const list = names(admins).map((s) => s.toLowerCase());
    if (!list.length) return refuse("Refused: No admin is set, so nobody can release or drop.");
    if (voter.agent) return refuse("Refused: an agent cannot release or drop.");
    if (!list.includes(String(voter.id).toLowerCase()) && !(voter.name && list.includes(voter.name.toLowerCase()))) {
      return refuse("Refused: only a person who may approve or merge here can release or drop.");
    }
    const by: HoldIdentity = { id: voter.id, kind: "person", signedIn: true };
    const d = (answerId === 1 ? release : drop)(sql, holdId, by, [voter.id], now);
    return { ...d, refused: d.message.startsWith("Refused") };
  } catch {
    return refuse("Refused: Harbor could not record the answer. Nothing ran.");
  }
}

/** One status line. "Could not read" is its own answer, never 0. */
export function holdStatusLine(sql: HoldSql, admins: unknown, now = Date.now()): string {
  try {
    expireHolds(sql, now);
    const n = Number(sql.exec("SELECT COUNT(*) AS n FROM held_messages WHERE state = 'held'").toArray()[0]?.n);
    if (!Number.isSafeInteger(n) || n < 0) return "Held for a person: could not read the count.";
    return "Held for a person: " + n + "." + (n > 0 && noAdmins(admins) ? " No admin is set, so nobody can release them." : "");
  } catch {
    return "Held for a person: could not read the count.";
  }
}

/** The text of the line in #team. No buttons are offered when nobody could press them. */
export function heldNotice(g: Pick<Gate, "row" | "failed">, admins: unknown): string {
  const base = g.row ? heldLine(g.row) : "Held for a person: Harbor could not record it, so it did not run.";
  return base + (noAdmins(admins) ? " No admin is set, so nobody can release it." : " Only a person who may approve or merge here can press Release or Drop.");
}
