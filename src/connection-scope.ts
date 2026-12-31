// Connection scope policy (runway 162, part 1).
// Pure module: no network, no model, caller passes time in.

export const DEFAULT_CONNECTION_TTL_MS = 24 * 60 * 60 * 1000;

export type ConnectionAction = "read" | "write" | "post" | "manage";

export interface SpaceRef {
  id: string;
  name?: string;
  visibility?: "open" | "private" | "direct";
  /** Current members of the Space, if on record. */
  memberIds?: string[];
  /** Explicit flag when the person has left this Space. */
  personLeft?: boolean;
}

export interface ConnectionPicks {
  spaceIds?: string[];
  actions?: ConnectionAction[];
  ttlMs?: number;
  name?: string;
  id?: string;
  seq?: number;
}

export interface Connection {
  id: string;
  name: string;
  personId: string;
  app: string;
  /** Stable Space IDs (so renaming a Space keeps its rule). Empty means nothing seen. */
  spaceIds: string[];
  actions: ConnectionAction[];
  createdAt: number;
  expiresAt: number;
  /** How long one turn lasts. Kept apart from the dates, so renewing never makes it longer. */
  ttlMs: number;
  cutAt: number | null;
  /**
   * "never_used" when genuinely never used,
   * "not_on_record" when usage tracking wasn't recorded,
   * "used" when lastUsedAt holds the timestamp.
   */
  lastUsedStatus: "never_used" | "not_on_record" | "used";
  lastUsedAt: number | null;
}

const KNOWN_ACTIONS: readonly ConnectionAction[] = ["read", "write", "post", "manage"];
let autoSeq = 0;

function uniqueName(app: string, now: number, picks?: ConnectionPicks): { id: string; name: string } {
  const n = typeof picks?.seq === "number" ? picks.seq : (autoSeq += 1);
  const safeApp = String(app || "app").trim().replace(/\s+/g, "-");
  const id = typeof picks?.id === "string" && picks.id.trim() ? picks.id.trim() : `${safeApp}-${now.toString(36)}-${n}`;
  const name = typeof picks?.name === "string" && picks.name.trim() ? picks.name.trim() : `${app} (#${n})`;
  return { id, name };
}

/**
 * Create a new scoped connection.
 * Default is read-only. Nothing picked means nothing seen, never everything.
 */
export function newConnection(
  person: string,
  app: string,
  picks: ConnectionPicks | string[] | null | undefined,
  now: number,
  options?: { lastUsedStatus?: "never_used" | "not_on_record" },
): Connection {
  const opts: ConnectionPicks = Array.isArray(picks)
    ? { spaceIds: picks }
    : picks && typeof picks === "object"
      ? picks
      : {};

  const { id, name } = uniqueName(app, now, opts);
  const rawSpaces = Array.isArray(opts.spaceIds) ? opts.spaceIds : [];
  const spaceIds = [...new Set(rawSpaces.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim()))];

  const rawActions = Array.isArray(opts.actions) && opts.actions.length > 0 ? opts.actions : (["read"] as ConnectionAction[]);
  const actions = [...new Set(rawActions.filter((a) => KNOWN_ACTIONS.includes(a)))];

  const ttlMs =
    typeof opts.ttlMs === "number" && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
      ? opts.ttlMs
      : DEFAULT_CONNECTION_TTL_MS;

  return {
    id,
    name,
    personId: String(person),
    app: String(app),
    spaceIds,
    actions,
    createdAt: now,
    expiresAt: now + ttlMs,
    ttlMs,
    cutAt: null,
    lastUsedStatus: options?.lastUsedStatus === "not_on_record" ? "not_on_record" : "never_used",
    lastUsedAt: null,
  };
}

export interface MaySeeResult {
  allowed: boolean;
  reason: string;
}

/**
 * Decide whether a connection may perform an action on a Space at time `now`.
 * Denies when ended, cut off, the person left the Space, or the Space wasn't picked by ID.
 */
export function maySee(
  connection: Connection | null | undefined,
  space: SpaceRef | null | undefined,
  action: ConnectionAction = "read",
  now: number,
): MaySeeResult {
  if (!connection || typeof connection !== "object") {
    return { allowed: false, reason: "could_not_read" };
  }
  if (!space || typeof space !== "object" || typeof space.id !== "string" || !space.id.trim()) {
    return { allowed: false, reason: "missing_space" };
  }
  if (typeof now !== "number" || !Number.isFinite(now)) {
    return { allowed: false, reason: "invalid_clock" };
  }
  if (connection.cutAt !== null) {
    return { allowed: false, reason: "connection_cut" };
  }
  if (!Number.isFinite(connection.createdAt) || !Number.isFinite(connection.expiresAt) || !Array.isArray(connection.spaceIds) || !Array.isArray(connection.actions)) {
    return { allowed: false, reason: "could_not_read" };
  }
  if (now < connection.createdAt) {
    return { allowed: false, reason: "not_yet_valid" };
  }
  if (now >= connection.expiresAt) { // the end is the end: at the exact moment it is over (part 2 fix, was ">")
    return { allowed: false, reason: "expired" };
  }
  if (connection.spaceIds.length === 0) {
    return { allowed: false, reason: "no_spaces_picked" };
  }
  if (space.personLeft === true) {
    return { allowed: false, reason: "person_left_space" };
  }
  if (Array.isArray(space.memberIds) && !space.memberIds.includes(connection.personId)) {
    return { allowed: false, reason: "person_left_space" };
  }
  if (!connection.spaceIds.includes(space.id)) {
    return {
      allowed: false,
      reason: space.visibility === "private" ? "private_space_not_picked" : "space_not_picked",
    };
  }
  if ((space.visibility === "private" || space.visibility === "direct") && !Array.isArray(space.memberIds)) {
    return { allowed: false, reason: "members_not_known" }; // a private Space is never opened on a guess
  }
  if (!connection.actions.includes(action)) {
    return { allowed: false, reason: "action_not_allowed" };
  }
  return { allowed: true, reason: "ok" };
}

/**
 * Renew a connection for only what is still allowed. It never grows.
 * A cut connection stays cut.
 */
export function renew(
  connection: Connection,
  now: number,
  options?: {
    stillAllowedSpaceIds?: string[];
    stillAllowedActions?: ConnectionAction[];
    ttlMs?: number;
  },
): { ok: boolean; reason: string | null; connection: Connection } {
  if (connection.cutAt !== null) {
    return { ok: false, reason: "connection_cut", connection };
  }
  if (typeof now !== "number" || !Number.isFinite(now) || !Number.isFinite(connection.expiresAt)) {
    return { ok: false, reason: "invalid_clock", connection };
  }
  if (now >= connection.expiresAt) {
    return { ok: false, reason: "ended_ask_a_person", connection };
  }
  if (!Array.isArray(options?.stillAllowedSpaceIds)) {
    return { ok: false, reason: "allowed_spaces_not_known", connection };
  }

  let nextSpaces = [...connection.spaceIds];
  if (Array.isArray(options?.stillAllowedSpaceIds)) {
    const allowedSet = new Set(options.stillAllowedSpaceIds);
    nextSpaces = nextSpaces.filter((id) => allowedSet.has(id));
  }

  let nextActions = [...connection.actions];
  if (Array.isArray(options?.stillAllowedActions)) {
    const allowedActs = new Set(options.stillAllowedActions);
    nextActions = nextActions.filter((a) => allowedActs.has(a));
  }

  const most = Number.isFinite(connection.ttlMs) && connection.ttlMs > 0 ? connection.ttlMs : DEFAULT_CONNECTION_TTL_MS;
  const ttlMs = typeof options?.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? Math.min(options.ttlMs, most) : most;

  return {
    ok: true,
    reason: null,
    connection: {
      ...connection,
      spaceIds: nextSpaces,
      actions: nextActions,
      expiresAt: now + ttlMs,
    },
  };
}

/**
 * Cut off a connection at once. It stays cut.
 */
export function cut(connection: Connection, now: number = Date.now()): Connection {
  return {
    ...connection,
    cutAt: connection.cutAt !== null ? connection.cutAt : now,
  };
}

/**
 * Format connections for a phone: app, what it sees, last used, when it ends.
 * Distinguishes "never used" from "not on record".
 */
export function listText(connections: Connection[] | null | undefined, now?: number): string {
  if (!Array.isArray(connections)) {
    return "Connections: not on record.";
  }
  if (connections.length === 0) {
    return "No connections.";
  }
  return connections
    .map((c) => {
      const sees = c.spaceIds.length === 0 ? "nothing" : `${c.spaceIds.length} Space(s): ${c.spaceIds.join(", ")}`;
      const lastUsed =
        c.lastUsedStatus === "used" && c.lastUsedAt !== null
          ? new Date(c.lastUsedAt).toISOString()
          : c.lastUsedStatus === "not_on_record"
            ? "not on record"
            : "never used";
      const ends = c.cutAt !== null ? "cut off" : typeof now === "number" && now >= c.expiresAt ? "ended" : new Date(c.expiresAt).toISOString();
      return `${c.name} (${c.app}) — sees: ${sees} | last used: ${lastUsed} | ends: ${ends}`;
    })
    .join("\n");
}

// ---------- runway 162, part 2: commands, the record, and the check at the tool call ----------
// Still no clock, network or model in here: the caller passes the time, the spaces and the storage.

/** "Until I cut it" is a very long turn (about 31,000 years), so every date stays a finite number. */
export const UNTIL_CUT_MS = 1e15;
export const MAX_FOR_MS = 365 * 24 * 60 * 60 * 1000;

export type ScopeCommand =
  | { kind: "list" }
  | { kind: "cut"; server: string }
  | { kind: "let"; server: string; space: string; action: "read" | "write"; ttlMs: number; untilCut: boolean }
  | { kind: "usage"; server: string };

const UNIT_MS: Record<string, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 };

/** The words that open or cut a connection. Only a server on the allowlist counts, so ordinary talk ("cut the intro") is left alone. */
export function parseScopeCommand(text: string, serverNames: string[]): ScopeCommand | null {
  const t = String(text ?? "").replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();
  if (/^connections$/i.test(t)) return { kind: "list" };
  const low = t.toLowerCase();
  for (const n of serverNames) {
    const name = n.toLowerCase();
    if (!name) continue;
    if (low === `cut ${name}`) return { kind: "cut", server: n };
    const head = `let ${name} `;
    if (!low.startsWith(head)) continue;
    const rest = t.slice(head.length);
    const m = rest.match(/^(read|change) (.+?) (?:for (\d+) (minute|hour|day|week)s?|until i cut it)$/i);
    if (!m) return { kind: "usage", server: n };
    const untilCut = m[3] === undefined;
    const ttlMs = untilCut ? UNTIL_CUT_MS : Number(m[3]) * UNIT_MS[m[4]!.toLowerCase()]!;
    const space = m[2]!.trim().replace(/^["'“‘]+|["'”’]+$/g, "").replace(/^#/, "").trim();
    if (!space || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || (!untilCut && ttlMs > MAX_FOR_MS)) return { kind: "usage", server: n };
    return { kind: "let", server: n, space, action: m[1]!.toLowerCase() === "change" ? "write" : "read", ttlMs, untilCut };
  }
  return null;
}

export interface SpaceRow { id: string; name: string; kind?: string; members?: unknown; memberIds?: unknown }

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Harbor's space list → what the check needs. Private = a direct message or a name on the private list. Members stay null when not listed. */
export function spaceRefs(rows: unknown, privateNames: string[] = []): (SpaceRef & { name: string })[] | null {
  if (!Array.isArray(rows)) return null;
  const priv = privateNames.map(squash).filter(Boolean);
  const out: (SpaceRef & { name: string })[] = [];
  for (const r of rows as SpaceRow[]) {
    if (!r || typeof r.id !== "string" || !r.id || typeof r.name !== "string") continue;
    const raw = Array.isArray(r.members) ? r.members : Array.isArray(r.memberIds) ? r.memberIds : null;
    const memberIds = raw ? raw.map((x) => (typeof x === "string" ? x : String((x as { memberId?: string; id?: string } | null)?.memberId ?? (x as { id?: string } | null)?.id ?? ""))).filter(Boolean) : undefined;
    const visibility = r.kind === "direct" ? "direct" : priv.includes(squash(r.name)) ? "private" : "open";
    out.push({ id: r.id, name: r.name, visibility, ...(memberIds ? { memberIds } : {}) });
  }
  return out;
}

/** A Space by its words: exact name first, then ignoring case and punctuation. Two matches is no match (never a guess). */
export function findSpace(spaces: (SpaceRef & { name: string })[], words: string): { space: (SpaceRef & { name: string }) | null; why: "ok" | "none" | "several" } {
  const w = String(words ?? "").trim();
  if (!w) return { space: null, why: "none" };
  const hit = (f: (s: SpaceRef & { name: string }) => boolean) => spaces.filter(f);
  for (const found of [hit((s) => s.id === w), hit((s) => s.name === w), hit((s) => !!squash(w) && squash(s.name) === squash(w))]) {
    if (found.length === 1) return { space: found[0]!, why: "ok" };
    if (found.length > 1) return { space: null, why: "several" };
  }
  return { space: null, why: "none" };
}

export interface ScopeEntry { conn: Connection; spaceName: string; priv: boolean }
export interface ScopeTxn { get(k: string): Promise<unknown>; put(k: string, v: unknown): Promise<void> }
/** A Durable Object's `ctx.storage` fits. The transaction is what makes two changes at once both land. */
export interface ScopeStore extends ScopeTxn { transaction<T>(fn: (t: ScopeTxn) => Promise<T>): Promise<T> }

export type ScopeRead = { ok: true; entries: ScopeEntry[] | null } | { ok: false };

/** One key per server, whatever its name holds ("__proto__", "a/b", emoji). */
export const scopeKey = (server: string) => `connscope:v1:${encodeURIComponent(String(server).toLowerCase())}`;

function entryOk(e: unknown): e is ScopeEntry {
  const c = (e as ScopeEntry | null)?.conn;
  return !!c && typeof c === "object" && typeof c.id === "string" && Array.isArray(c.spaceIds) && c.spaceIds.every((x) => typeof x === "string") && Array.isArray(c.actions) && c.actions.every((a) => KNOWN_ACTIONS.includes(a)) &&
    Number.isFinite(c.createdAt) && Number.isFinite(c.expiresAt) && Number.isFinite(c.ttlMs) && (c.cutAt === null || Number.isFinite(c.cutAt)) && typeof c.personId === "string" && typeof (e as ScopeEntry).spaceName === "string" && typeof (e as ScopeEntry).priv === "boolean";
}

/** "none" (no record: entries null), a list, or unreadable. Three answers; a broken record is never "none". */
export async function readScope(store: Pick<ScopeTxn, "get">, server: string): Promise<ScopeRead> {
  let raw: unknown;
  try { raw = await store.get(scopeKey(server)); } catch { return { ok: false }; }
  if (raw === undefined) return { ok: true, entries: null };
  if (!Array.isArray(raw) || !raw.every(entryOk)) return { ok: false };
  return { ok: true, entries: raw as ScopeEntry[] };
}

async function change(store: ScopeStore, server: string, fn: (cur: ScopeEntry[]) => ScopeEntry[]): Promise<boolean> {
  try {
    return await store.transaction(async (t) => {
      const r = await readScope(t, server);
      if (!r.ok) return false; // never write over a record that could not be read
      await t.put(scopeKey(server), fn(r.entries ?? []));
      return true;
    });
  } catch { return false; }
}

const nice = (s: string) => String(s).replace(/[\r\n`*_\[\]<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "(unnamed)";
const dur = (e: ScopeEntry) => (e.conn.ttlMs >= UNTIL_CUT_MS ? "until it is cut" : `until ${new Date(e.conn.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC`);

/** Open one Space for a server. Opening again replaces that Space's entry (never adds up). Only a person listed as admin. */
export async function openConnection(store: ScopeStore, who: { id: string; admin: boolean; agent: boolean }, cmd: Extract<ScopeCommand, { kind: "let" }>, spaces: (SpaceRef & { name: string })[] | null, now: number, sharedScreen: boolean): Promise<string> {
  if (who.agent || !who.admin) return "Only an admin can open a connection. It stays as it is.";
  if (!spaces) return "I could not read the list of Spaces, so nothing was opened. That is not the same as no such Space.";
  const f = findSpace(spaces, cmd.space);
  if (!f.space) return f.why === "several" ? "More than one Space has that name, so nothing was opened. Use the Space's id." : "I found no Space with that name, so nothing was opened.";
  const sp = f.space, priv = sp.visibility !== "open";
  const conn = newConnection(who.id, cmd.server, { spaceIds: [sp.id], actions: cmd.action === "write" ? ["read", "write"] : ["read"], ttlMs: cmd.ttlMs, id: `${cmd.server}:${sp.id}`, name: `${cmd.server} → ${sp.name}` }, now);
  const ok = await change(store, cmd.server, (cur) => [...cur.filter((e) => e.conn.id !== conn.id), { conn, spaceName: sp.name, priv }]);
  if (!ok) return `The record for ${nice(cmd.server)} could not be read or saved, so nothing was opened.`;
  const label = priv && sharedScreen ? "a private Space" : nice(sp.name);
  return `🔓 **${nice(cmd.server)}** may ${cmd.action === "write" ? "read and change" : "read"} **${label}** ${cmd.untilCut ? "until you cut it" : dur({ conn, spaceName: sp.name, priv })}. Every Space that is not opened is closed for it now, shared ones too. Cut it any time with \`@LLD Agent cut ${nice(cmd.server)}\`.`;
}

/** Cut every connection of a server at once. A server with nothing on record says so (not the same as "could not read"). */
export async function cutServer(store: ScopeStore, who: { admin: boolean; agent: boolean }, server: string, now: number): Promise<string> {
  if (who.agent || !who.admin) return "Only an admin can cut a connection. It stays as it is.";
  const r = await readScope(store, server);
  if (!r.ok) return `The record for ${nice(server)} could not be read, so I did not change it. It is refused for now: nothing passes until it can be read.`;
  if (!r.entries || !r.entries.length) return `Nothing is on record for **${nice(server)}**, so there is nothing to cut. Without a record it reaches shared Spaces only.`;
  const ok = await change(store, server, (cur) => cur.map((e) => ({ ...e, conn: cut(e.conn, now) })));
  return ok ? `✂️ **${nice(server)}** is cut off from every Space, at once.` : `The record for ${nice(server)} could not be saved, so it may not be cut. Try again.`;
}

/** The answer to `connections`. A private Space's name is hidden on a shared screen. */
export async function connectionsText(store: Pick<ScopeTxn, "get">, serverNames: string[], now: number, sharedScreen: boolean): Promise<string> {
  const lines: string[] = [];
  for (const n of serverNames) {
    const r = await readScope(store, n);
    if (!r.ok) { lines.push(`⚠️ **${nice(n)}**: the record could not be read, so it is refused everywhere until it can be.`); continue; }
    if (!r.entries || !r.entries.length) { lines.push(`**${nice(n)}**: no entry. Shared Spaces work as usual; a private Space or direct message is refused.`); continue; }
    for (const e of r.entries) {
      const state = e.conn.cutAt !== null ? "cut off" : now >= e.conn.expiresAt ? "ended" : `${e.conn.actions.includes("write") ? "read and change" : "read"}, ${dur(e)}`;
      const used = e.conn.lastUsedStatus === "used" && e.conn.lastUsedAt !== null ? new Date(e.conn.lastUsedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" : e.conn.lastUsedStatus === "not_on_record" ? "not on record" : "never used";
      lines.push(`**${nice(n)}** → ${e.priv && sharedScreen ? "a private Space" : nice(e.spaceName)}: ${state} (last used: ${used})`);
    }
  }
  return lines.length ? lines.join("\n") : "No tool servers are set up.";
}

const REASON: Record<string, string> = {
  connection_cut: "the connection was cut", expired: "the connection has ended", not_yet_valid: "the connection is not valid yet",
  no_spaces_picked: "no Space is opened for it", space_not_picked: "that Space is not opened for it", private_space_not_picked: "that private Space is not opened for it",
  person_left_space: "the person who opened it is no longer in that Space", members_not_known: "I could not tell who is in that Space", action_not_allowed: "it may not do that here",
  invalid_clock: "the clock could not be read", could_not_read: "the record could not be read", missing_space: "I could not tell which Space this is",
};

/**
 * The check, right before a tool call goes out. null = may go; otherwise the words to answer with.
 * The words name the server and the Space and never the question. A server with no entry reaches shared Spaces only.
 */
export async function scopeRefusal(store: Pick<ScopeTxn, "get">, server: string, spaces: (SpaceRef & { name: string })[] | null, spaceId: string, action: ConnectionAction, now: number): Promise<string | null> {
  const sp = spaces?.find((s) => s.id === spaceId) ?? null;
  const name = sp ? nice(sp.name) : "this Space";
  const no = (why: string) => `🔒 **${nice(server)}** may not use **${name}**: ${why}. Nothing was sent.`;
  const r = await readScope(store, server);
  if (!r.ok) return no(REASON.could_not_read!);
  if (!sp) return no(REASON.missing_space!);
  if (!r.entries || !r.entries.length) return sp.visibility === "open" ? null : no("a private Space or direct message needs an opened connection");
  let why = "no_spaces_picked";
  for (const e of r.entries) {
    const res = maySee(e.conn, sp, action, now);
    if (res.allowed) return null;
    if (e.conn.spaceIds.includes(sp.id) || why === "no_spaces_picked") why = res.reason;
  }
  return no(REASON[why] ?? "it is not allowed");
}
