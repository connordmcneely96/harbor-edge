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
  if (now > connection.expiresAt) {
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
  if (now > connection.expiresAt) {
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
      const ends = c.cutAt !== null ? "cut off" : typeof now === "number" && now > c.expiresAt ? "ended" : new Date(c.expiresAt).toISOString();
      return `${c.name} (${c.app}) — sees: ${sees} | last used: ${lastUsed} | ends: ${ends}`;
    })
    .join("\n");
}
