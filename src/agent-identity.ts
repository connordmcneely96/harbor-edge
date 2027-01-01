// Runway 195 (part 1): ensure each agent has its own identity, narrow key id, owner, and expiry.
// Pure code: no network, no model, no clock (caller passes `now` in ms), no secrets.

export const STALE_KEY_MS = 30 * 86_400_000;
export const ROTATE_SOON_MS = 14 * 86_400_000;
export const MAX_ROTATE_LINES = 10;

export type AgentJob =
  | "mail-read"
  | "mail-send"
  | "calendar-read"
  | "calendar-write"
  | "repo-read"
  | "repo-write"
  | "chat-read"
  | "chat-post";

export interface AgentIdentity {
  agentId: string;
  name?: string;
  keyId: string;
  owner?: string;
  accountKind?: "agent" | "person";
  job?: AgentJob | string;
  scopes: readonly string[];
  expiresAt?: number | null;
  lastUsedAt?: number | null;
  sharedVendorClient?: boolean;
  vendorName?: string;
}

export interface IdentityFault {
  kind:
    | "shared-key"
    | "person-account"
    | "no-owner"
    | "no-end-date"
    | "ended"
    | "scope-too-wide"
    | "stale-key"
    | "real-key-refused"
    | "shared-vendor-client"
    | "could-not-read";
  agents: string[];
  message: string;
}

export interface CheckIdentitiesResult {
  status: "ok" | "faults" | "could not read" | "nothing found";
  faults: IdentityFault[];
  sharedVendorWarnings: string[];
}

export interface NarrowestResult {
  scopes: string[];
  dropped: string[];
  unknown: Array<{ scope: string; status: "not known" }>;
}

export type WhoDidItResult =
  | { status: "one"; agentId: string }
  | { status: "two could have done it"; agents: string[] }
  | { status: "not on record" }
  | { status: "could not read" };

export interface ActionEvidence {
  keyId?: string;
  agentId?: string;
}

const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

// Patterns that look like real secrets/tokens rather than symbolic key ids.
const REAL_KEY_PATTERNS: readonly RegExp[] = [
  /^(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xai|npg|glpat|xoxb|xoxp|xoxa|AKIA|ASIA|AIza)[_-]?[A-Za-z0-9_-]{12,}$/i,
  /^bearer\s+\S+/i,
  /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./,
  /^[A-Za-z0-9+/=_-]{40,}$/,
];

function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").replace(HIDDEN_CHARS, "").replace(/\s+/g, " ").trim();
}

export function looksLikeRealKey(value: unknown): boolean {
  const s = clean(value);
  if (!s) return false;
  return REAL_KEY_PATTERNS.some((re) => re.test(s));
}

const READ_SCOPES_BY_JOB: ReadonlyMap<string, Set<string>> = new Map([
  ["mail-read", new Set(["gmail.readonly", "mail.read"])],
  ["mail-send", new Set(["gmail.send", "mail.send", "gmail.readonly", "mail.read"])],
  ["calendar-read", new Set(["calendar.readonly", "calendar.read"])],
  ["calendar-write", new Set(["calendar.events", "calendar.write", "calendar.readonly", "calendar.read"])],
  ["repo-read", new Set(["repo.read", "contents.read"])],
  ["repo-write", new Set(["repo.write", "contents.write", "repo.read", "contents.read"])],
  ["chat-read", new Set(["chat.read", "messages.read"])],
  ["chat-post", new Set(["chat.post", "chat.write", "chat.read", "messages.read"])],
]);

const KNOWN_ALL_SCOPES = new Set<string>([
  "gmail.readonly",
  "gmail.send",
  "gmail.modify",
  "mail.read",
  "mail.send",
  "calendar.readonly",
  "calendar.read",
  "calendar.events",
  "calendar.write",
  "repo.read",
  "repo.write",
  "contents.read",
  "contents.write",
  "chat.read",
  "chat.post",
  "chat.write",
  "messages.read",
  "admin",
  "delete",
]);

const WRITE_SCOPE_RE = /(?:write|send|modify|delete|admin|post|events)$/i;

function isReadOnlyJob(job: string): boolean {
  return job.endsWith("-read") || job === "read";
}

/**
 * Return the smallest scope set needed for `job`.
 * Read-only scopes win when the job only reads.
 * Unknown scopes are marked "not known", never "safe".
 */
export function narrowest(job: unknown, scopes: readonly string[] | null | undefined): NarrowestResult {
  const jobKey = clean(job).toLowerCase().replace(/[\s_]+/g, "-");
  if (!Array.isArray(scopes)) {
    return { scopes: [], dropped: [], unknown: [] };
  }
  const allowedForJob = READ_SCOPES_BY_JOB.get(jobKey);
  const kept: string[] = [];
  const dropped: string[] = [];
  const unknown: Array<{ scope: string; status: "not known" }> = [];
  const seen = new Set<string>();
  for (const raw of scopes) {
    const s = clean(raw).toLowerCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    if (!KNOWN_ALL_SCOPES.has(s)) {
      const shown = looksLikeRealKey(raw) ? "[redacted]" : s; // a key pasted in the wrong box is never said back
      unknown.push({ scope: shown, status: "not known" });
      dropped.push(shown);
      continue;
    }
    if (isReadOnlyJob(jobKey) && WRITE_SCOPE_RE.test(s)) {
      dropped.push(s);
      continue;
    }
    if (allowedForJob) {
      if (allowedForJob.has(s)) kept.push(s);
      else dropped.push(s);
    } else if (isReadOnlyJob(jobKey)) {
      if (!WRITE_SCOPE_RE.test(s)) kept.push(s);
      else dropped.push(s);
    } else {
      unknown.push({ scope: s, status: "not known" });
      dropped.push(s);
    }
  }
  return { scopes: kept, dropped, unknown };
}

/**
 * Check a list of agent identities for sharing, missing owners/expiry, wide scopes,
 * stale keys (30 days), real keys pasted into keyId, and shared vendor app clients.
 * Values that look like real keys are NEVER repeated back in any fault message.
 */
export function checkIdentities(
  list: readonly AgentIdentity[] | null | undefined,
  now: number,
): CheckIdentitiesResult {
  if (!Array.isArray(list) || !Number.isFinite(now)) {
    return {
      status: "could not read",
      faults: [{ kind: "could-not-read", agents: [], message: "could not read identity list or timestamp." }],
      sharedVendorWarnings: [],
    };
  }
  if (list.length === 0) {
    return { status: "nothing found", faults: [], sharedVendorWarnings: [] };
  }
  const faults: IdentityFault[] = [];
  const sharedVendorWarnings: string[] = [];
  const byKeyId = new Map<string, string[]>();
  for (const rec of list) {
    if (!rec || typeof rec !== "object") {
      faults.push({ kind: "could-not-read", agents: [], message: "could not read an identity entry." });
      continue;
    }
    const agent = clean(rec.agentId) || clean(rec.name) || "unknown-agent";
    const keyId = clean(rec.keyId);
    if (looksLikeRealKey(rec.keyId)) {
      faults.push({
        kind: "real-key-refused",
        agents: [agent],
        message: `${agent}: value looks like a real key and was refused (redacted).`,
      });
    } else if (keyId) {
      const holders = byKeyId.get(keyId) ?? [];
      holders.push(agent);
      byKeyId.set(keyId, holders);
    }
    if (rec.accountKind === "person") {
      faults.push({
        kind: "person-account",
        agents: [agent],
        message: `${agent} is running on a person's account.`,
      });
    }
    if (!clean(rec.owner)) {
      faults.push({ kind: "no-owner", agents: [agent], message: `${agent} has no owner on record.` });
    }
    if (rec.expiresAt === null || rec.expiresAt === undefined || !Number.isFinite(rec.expiresAt)) {
      faults.push({ kind: "no-end-date", agents: [agent], message: `${agent} has no end date on its key.` });
    } else if (now >= rec.expiresAt) {
      faults.push({ kind: "ended", agents: [agent], message: `${agent} key has ended.` });
    }
    if (typeof rec.lastUsedAt === "number" && Number.isFinite(rec.lastUsedAt)) {
      if (now - rec.lastUsedAt >= STALE_KEY_MS) {
        faults.push({
          kind: "stale-key",
          agents: [agent],
          message: `${agent} key has not been used for 30 days.`,
        });
      }
    }
    if (rec.job) {
      const narrowed = narrowest(rec.job, rec.scopes);
      if (narrowed.dropped.length > 0) {
        faults.push({
          kind: "scope-too-wide",
          agents: [agent],
          message: `${agent} key is wider than job "${clean(rec.job)}": ${narrowed.dropped.join(", ")}.`,
        });
      }
    }
    if (rec.sharedVendorClient === true) {
      const vendor = clean(rec.vendorName) || "vendor";
      const msg = `${agent} uses a shared app client from ${vendor}: it can stop for everyone at once.`;
      sharedVendorWarnings.push(msg);
      faults.push({ kind: "shared-vendor-client", agents: [agent], message: msg });
    }
  }
  for (const [keyId, holders] of byKeyId.entries()) {
    const unique = [...new Set(holders)];
    if (unique.length > 1) {
      faults.push({
        kind: "shared-key",
        agents: unique,
        message: `Key id "${keyId}" is shared by multiple agents: ${unique.join(", ")}.`,
      });
    }
  }
  return { status: faults.length > 0 ? "faults" : "ok", faults, sharedVendorWarnings };
}

/**
 * Identify the single agent behind an action.
 * Never returns a raw secret key if accidentally passed.
 */
export function whoDidIt(
  action: ActionEvidence | null | undefined,
  identities: readonly AgentIdentity[] | null | undefined,
): WhoDidItResult {
  if (!action || typeof action !== "object" || !Array.isArray(identities)) {
    return { status: "could not read" };
  }
  const keyId = clean(action.keyId);
  const agentId = clean(action.agentId);
  if (keyId && !looksLikeRealKey(keyId)) {
    const matches = [
      ...new Set(
        identities
          .filter((r) => r && clean(r.keyId) === keyId && !looksLikeRealKey(r.keyId))
          .map((r) => clean(r.agentId) || clean(r.name))
          .filter(Boolean),
      ),
    ];
    if (matches.length === 1) return { status: "one", agentId: matches[0] };
    if (matches.length > 1) return { status: "two could have done it", agents: matches };
  }
  if (agentId) {
    const matches = [
      ...new Set(
        identities
          .filter((r) => r && clean(r.agentId) === agentId)
          .map((r) => clean(r.agentId)),
      ),
    ];
    if (matches.length === 1) return { status: "one", agentId: matches[0] };
    if (matches.length > 1) return { status: "two could have done it", agents: matches };
  }
  return { status: "not on record" };
}

/**
 * List keys that already ended, end within 14 days, or have no date on record (at most 10 lines).
 */
export function rotateList(
  list: readonly AgentIdentity[] | null | undefined,
  now: number,
): string[] {
  if (!Array.isArray(list) || !Number.isFinite(now)) return ["could not read"];
  if (list.length === 0) return ["nothing found"];
  const entries: Array<{ priority: number; sortKey: number; line: string }> = [];
  for (const rec of list) {
    if (!rec || typeof rec !== "object") continue;
    const agent = clean(rec.agentId) || clean(rec.name) || "unknown-agent";
    const keyLabel = looksLikeRealKey(rec.keyId) ? "[redacted-key]" : clean(rec.keyId) || "no-key-id";
    if (rec.expiresAt === null || rec.expiresAt === undefined || !Number.isFinite(rec.expiresAt)) {
      entries.push({ priority: 2, sortKey: 0, line: `[no date] ${agent} (${keyLabel})` });
    } else if (now >= rec.expiresAt) {
      entries.push({ priority: 0, sortKey: rec.expiresAt, line: `[ended] ${agent} (${keyLabel})` });
    } else if (rec.expiresAt - now <= ROTATE_SOON_MS) {
      const daysLeft = Math.ceil((rec.expiresAt - now) / 86_400_000);
      entries.push({ priority: 1, sortKey: rec.expiresAt, line: `[ends in ${daysLeft}d] ${agent} (${keyLabel})` });
    }
  }
  if (entries.length === 0) return ["nothing found"];
  entries.sort((a, b) => a.priority - b.priority || a.sortKey - b.sortKey || a.line.localeCompare(b.line));
  if (entries.length <= MAX_ROTATE_LINES) {
    return entries.map((e) => e.line);
  }
  const omitted = entries.length - (MAX_ROTATE_LINES - 1);
  return [...entries.slice(0, MAX_ROTATE_LINES - 1).map((e) => e.line), `... (${omitted} more)`];
}
