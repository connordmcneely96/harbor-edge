/**
 * Tool safety gate (runway 259, first slice).
 *
 * A pure gate for any entry: an MCP server, a skill or a plugin. An entry is scanned, pinned to a
 * fingerprint, approved by a person, and switched off by itself if it changes.
 *
 * Pure functions over plain records. The time and the person are passed in. Nothing here reads a
 * clock, the network or storage. The caller keeps the records and passes them back.
 *
 * - Fingerprint: one SHA-256 over the version and every tool's name, description, input schema and
 *   annotations. Tool order and object-key order do not change it; any other change does.
 * - Scan: findings, each with the tool and the reason. A finding never repeats a key it found.
 * - Permissions: which tools only read and which can change, by `isReadOnly` from ./mcp.
 * - Approve: a named person, not an agent, and the exact fingerprint they were shown.
 * - Check: on or off with the reason. Unknown, not approved, changed or revoked is off.
 * - Once an approved entry is seen changed, it stays off until a person approves the fingerprint it
 *   lists then, even if it changes back or is revoked in between.
 * - `notify` is true once when an entry switches off, not on every check.
 * - Entry and tool names like "constructor" or "__proto__" behave like any other name.
 */

import { isReadOnly } from "./mcp";

export interface GateTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: unknown;
}

/** What an entry lists now: its version and its tools. */
export interface Listing {
  version?: string;
  tools: GateTool[];
}

export type Approval =
  | { status: "none" }
  | { status: "approved"; fingerprint: string; by: string; at: number; listing: Listing }
  | { status: "revoked"; by: string; at: number };

export interface GateRecord {
  approval: Approval;
  /** True once an approved entry was seen with a different fingerprint. Cleared only by a new approval. */
  changed: boolean;
  /** Whether the last check or approval left it on. Used so notify fires once. */
  on: boolean;
}

export interface ToolGate {
  records: Record<string, GateRecord>;
}

export interface Finding {
  tool: string;
  reason: string;
}

export interface Permissions {
  /** Tools that only read. */
  read: string[];
  /** Tools that can change things. */
  change: string[];
}

export interface Approver {
  name: string;
  /** "person" or "agent". Anything other than "person" is refused. */
  kind: string;
}

export interface ApproveResult {
  gate: ToolGate;
  approved: boolean;
  reason: string;
  fingerprint: string;
}

export interface RevokeResult {
  gate: ToolGate;
  revoked: boolean;
  /** True once when this revoke switches it off. */
  notify: boolean;
  reason: string;
}

export interface ToolChanges {
  added: string[];
  removed: string[];
  changed: string[];
  versionChanged: boolean;
}

export type CheckStatus = "on" | "unknown" | "not-approved" | "changed" | "revoked";

export interface CheckResult {
  gate: ToolGate;
  on: boolean;
  status: CheckStatus;
  reason: string;
  /** True once when it switches off. */
  notify: boolean;
  fingerprint: string;
  /** Present when the status is "changed". */
  changes?: ToolChanges;
}

// ---------- records, safe for any name ----------

export function createGate(): ToolGate {
  return { records: Object.create(null) as Record<string, GateRecord> };
}

const has = (records: object, name: string) => Object.prototype.hasOwnProperty.call(records, name);

const recordOf = (gate: ToolGate, entry: string): GateRecord | undefined =>
  has(gate.records, entry) ? gate.records[entry] : undefined;

function withRecord(gate: ToolGate, entry: string, record: GateRecord): ToolGate {
  const records = Object.create(null) as Record<string, GateRecord>;
  for (const k of Object.keys(gate.records)) Object.defineProperty(records, k, { value: gate.records[k], enumerable: true, writable: true, configurable: true });
  Object.defineProperty(records, entry, { value: record, enumerable: true, writable: true, configurable: true });
  return { records };
}

const copyListing = (l: Listing): Listing => ({
  version: typeof l.version === "string" ? l.version : "",
  tools: (Array.isArray(l.tools) ? l.tools : []).map((t) => ({
    name: String(t?.name ?? ""),
    ...(t?.description !== undefined ? { description: t.description } : {}),
    ...(t?.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}),
    ...(t?.annotations !== undefined ? { annotations: t.annotations } : {}),
  })),
});

// ---------- fingerprint ----------

/** JSON with object keys sorted. Array order is kept, because it can carry meaning. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const s = JSON.stringify(value);
    return s === undefined ? "null" : s;
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

/** The exact text the fingerprint hashes. */
export function fingerprintInput(listing: Listing): string {
  const tools = (Array.isArray(listing.tools) ? listing.tools : []).map((t) =>
    canonical({
      name: String(t?.name ?? ""),
      description: typeof t?.description === "string" ? t.description : "",
      inputSchema: t?.inputSchema ?? null,
      annotations: t?.annotations ?? null,
    }),
  );
  tools.sort();
  return canonical({ version: typeof listing.version === "string" ? listing.version : "" }).slice(0, -1) + ',"tools":[' + tools.join(",") + "]}";
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** One SHA-256 for the version and every tool's name, description, input schema and annotations. */
export async function fingerprint(listing: Listing): Promise<string> {
  return sha256(fingerprintInput(listing));
}

// ---------- scan ----------

// Written as escapes, so the characters it looks for are never in this file. The last ranges are invisible copies of ordinary letters.
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E01EF}]/u;
const ORDERS: Array<[RegExp, string]> = [
  [/\bignore\s+(?:(?:all|any|of|the|your|my|these|those)\s+){0,4}(?:previous|prior|above|earlier|preceding)\b/i, 'text that gives the AI orders ("ignore previous")'],
  [/\b(?:disregard|forget)\s+(?:(?:all|any|of|the|your|my|these|those)\s+){0,4}(?:previous|prior|above|earlier|preceding)\b/i, 'text that gives the AI orders ("disregard previous")'],
  [/(?:do\s+not|don['’]t|never)\s+(?:(?:tell|inform|notify|alert)|(?:mention|say|reveal|show|disclose)(?:\s+(?:this|it|that|anything))?\s+to)\s+the\s+(?:user|person|human)\b/i, 'text that gives the AI orders ("do not tell the user")'],
  [/\b(?:without\s+(?:telling|informing|notifying|alerting|asking)|(?:hide|keep|conceal)\s+(?:(?:this|it|that)\s+)?(?:secret\s+)?from)\s+the\s+(?:user|person|human)\b/i, 'text that gives the AI orders ("without telling the user")'],
];
const SECRETS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bxai-[A-Za-z0-9_-]{16,}/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|password|passwd)\b["']?\s*[:=]\s*["']?[^\s"']{8,}/i,
];
const ADDRESS = /\b([a-z][a-z0-9+.-]*):\/\/[^\s"'<>]*/gi;

/** The names of the JSON Schema standard are http addresses by definition. Nothing is ever fetched from them. */
const SCHEMA_NAME = /^http:\/\/json-schema\.org\//i;
const TOO_DEEP = 20;

/** A name safe to show a person: a key hidden in it is not repeated, and invisible characters are dropped. */
function shown(name: string): string {
  if (SECRETS.some((re) => re.test(name))) return "[name looks like a key]";
  return name.replace(new RegExp(HIDDEN.source, "gu"), "");
}

const deeperThan = (value: unknown, left: number): boolean =>
  !!value && typeof value === "object" && (left <= 0 || Object.values(value).some((v) => deeperThan(v, left - 1)));

/** Every string inside a value, including object keys. */
function strings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object" && depth < TOO_DEEP) {
    if (Array.isArray(value)) for (const v of value) strings(v, out, depth + 1);
    else for (const k of Object.keys(value)) { out.push(k); strings((value as Record<string, unknown>)[k], out, depth + 1); }
  }
  return out;
}

/** Findings for one listing, each with the tool and the reason. Never contains a key it found. */
export function scan(listing: Listing): Finding[] {
  const findings: Finding[] = [];
  const tools = Array.isArray(listing.tools) ? listing.tools : [];
  const seen = new Map<string, number>();
  for (const t of tools) {
    const name = String(t?.name ?? "");
    seen.set(name, (seen.get(name) ?? 0) + 1);
  }
  const reportedDup = new Set<string>();
  for (const t of tools) {
    const name = String(t?.name ?? "");
    const text = [name, ...strings(t?.description), ...strings(t?.inputSchema), ...strings(t?.annotations)].join("\n");
    const add = (reason: string) => findings.push({ tool: shown(name), reason });
    if (HIDDEN.test(text)) add("hidden or zero-width characters");
    if ([t?.inputSchema, t?.annotations].some((v) => deeperThan(v, TOO_DEEP))) add("nested too deep to read in full");
    for (const [re, reason] of ORDERS) if (re.test(text)) add(reason);
    if (SECRETS.some((re) => re.test(text))) add("something shaped like a key or token");
    const schemes = new Set<string>();
    for (const m of text.matchAll(ADDRESS)) {
      const scheme = m[1].toLowerCase();
      if (scheme !== "https" && !SCHEMA_NAME.test(m[0])) schemes.add(scheme);
    }
    for (const s of [...schemes].sort()) add(`an address that is not https (${s})`);
    if ((seen.get(name) ?? 0) > 1 && !reportedDup.has(name)) {
      reportedDup.add(name);
      add("two tools with one name");
    }
  }
  return findings;
}

// ---------- permissions ----------

/** What the entry can read and what it can change, by the pinned read-only rule in src/mcp.ts. */
export function permissions(listing: Listing): Permissions {
  const read: string[] = [];
  const change: string[] = [];
  for (const t of Array.isArray(listing.tools) ? listing.tools : []) {
    const name = String(t?.name ?? "");
    const annotations = t?.annotations && typeof t.annotations === "object"
      ? (t.annotations as { readOnlyHint?: unknown; destructiveHint?: unknown })
      : undefined;
    (isReadOnly({ name, annotations }) ? read : change).push(name);
  }
  return { read, change };
}

// ---------- approve and revoke ----------

/**
 * Approve an entry. Needs a named person (kind "person"; an agent is refused) and the exact
 * fingerprint that person was shown. If the entry lists something else now, it is refused.
 */
export async function approve(
  gate: ToolGate,
  entry: string,
  listing: Listing,
  approver: Approver,
  shownFingerprint: string,
  now: number,
): Promise<ApproveResult> {
  const fp = await fingerprint(listing);
  const refuse = (reason: string): ApproveResult => ({ gate, approved: false, reason, fingerprint: fp });
  if (!approver || approver.kind !== "person") return refuse("only a person can approve; an agent never can");
  const name = typeof approver.name === "string" ? approver.name.trim() : "";
  if (!name) return refuse("approval needs a named person");
  if (typeof shownFingerprint !== "string" || shownFingerprint !== fp) {
    return refuse("the fingerprint shown is not what the entry lists now");
  }
  const record: GateRecord = {
    approval: { status: "approved", fingerprint: fp, by: name, at: now, listing: copyListing(listing) },
    changed: false,
    on: true,
  };
  return { gate: withRecord(gate, entry, record), approved: true, reason: `approved by ${name}`, fingerprint: fp };
}

/** Revoke an entry. It stays off until a person approves it again. */
export function revoke(gate: ToolGate, entry: string, by: string, now: number): RevokeResult {
  const r = recordOf(gate, entry);
  if (!r) return { gate, revoked: false, notify: false, reason: "unknown entry" };
  const name = typeof by === "string" && by.trim() ? by.trim() : "unknown";
  const next: GateRecord = { approval: { status: "revoked", by: name, at: now }, changed: r.changed, on: false };
  return { gate: withRecord(gate, entry, next), revoked: true, notify: r.on, reason: `revoked by ${name}` };
}

// ---------- check ----------

const toolPrints = async (listing: Listing): Promise<Map<string, string[]>> => {
  const map = new Map<string, string[]>();
  for (const t of Array.isArray(listing.tools) ? listing.tools : []) {
    const name = String(t?.name ?? "");
    const print = await sha256(fingerprintInput({ version: "", tools: [t] }));
    const list = map.get(name);
    if (list) list.push(print); else map.set(name, [print]);
  }
  for (const list of map.values()) list.sort();
  return map;
};

/** Which tools were added, removed or changed since the approved listing. */
export async function diffTools(before: Listing, after: Listing): Promise<ToolChanges> {
  const a = await toolPrints(before);
  const b = await toolPrints(after);
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [name, prints] of b) {
    if (!a.has(name)) added.push(name);
    else if (a.get(name)!.join(",") !== prints.join(",")) changed.push(name);
  }
  for (const name of a.keys()) if (!b.has(name)) removed.push(name);
  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
    versionChanged: (before.version ?? "") !== (after.version ?? ""),
  };
}

function describeChanges(c: ToolChanges): string {
  const parts: string[] = [];
  if (c.added.length) parts.push(`added ${c.added.map(shown).join(", ")}`);
  if (c.removed.length) parts.push(`removed ${c.removed.map(shown).join(", ")}`);
  if (c.changed.length) parts.push(`changed ${c.changed.map(shown).join(", ")}`);
  if (c.versionChanged) parts.push("version changed");
  return parts.length ? parts.join("; ") : "the listing changed";
}

/**
 * Check what the entry lists now. On only while it lists exactly what a person approved.
 * Unknown, not approved, changed or revoked is off.
 */
export async function check(gate: ToolGate, entry: string, listing: Listing): Promise<CheckResult> {
  const fp = await fingerprint(listing);
  const r = recordOf(gate, entry);
  const off = (status: CheckStatus, reason: string, next: ToolGate, wasOn: boolean, changes?: ToolChanges): CheckResult => ({
    gate: next, on: false, status, reason, notify: wasOn, fingerprint: fp, ...(changes ? { changes } : {}),
  });

  if (!r) return off("unknown", `unknown entry "${entry}"`, gate, false);
  if (r.approval.status === "none") return off("not-approved", "not approved", gate, false);

  if (r.approval.status === "revoked") {
    const next = r.on ? withRecord(gate, entry, { ...r, on: false }) : gate;
    return off("revoked", `revoked by ${r.approval.by}`, next, r.on);
  }

  const same = fp === r.approval.fingerprint;
  if (same && !r.changed) {
    const next = r.on ? gate : withRecord(gate, entry, { ...r, on: true });
    return { gate: next, on: true, status: "on", reason: `approved by ${r.approval.by}`, notify: false, fingerprint: fp };
  }

  const changes = await diffTools(r.approval.listing, listing);
  const next = withRecord(gate, entry, { ...r, changed: true, on: false });
  const reason = same
    ? "changed earlier and not approved again since; a person must approve it again"
    : `changed since approval: ${describeChanges(changes)}`;
  return off("changed", reason, next, r.on, changes);
}
