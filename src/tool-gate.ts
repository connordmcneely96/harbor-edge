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

import { isReadOnly, toolErrorWords, type FullListing } from "./mcp";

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
export function shown(name: string): string {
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

// ---------- wiring: records in the agent's own storage, commands, the call-time check ----------

/** The agent's own storage (a Durable Object's `ctx.storage` fits). */
export interface GateStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

const RECORDS_KEY = "toolgate:records";
const shownKey = (server: string, thread: string) => `toolgate:shown:${server}:${thread}`;

/** Plain JSON for storage. */
export function exportGate(gate: ToolGate): Record<string, GateRecord> {
  const out: Record<string, GateRecord> = {};
  for (const k of Object.keys(gate.records)) Object.defineProperty(out, k, { value: gate.records[k], enumerable: true, writable: true, configurable: true });
  return out;
}

const readableListing = (l: unknown): l is Listing =>
  !!l && typeof l === "object" && Array.isArray((l as Listing).tools) && (l as Listing).tools.every((t) => !!t && typeof t.name === "string");

const readableRecord = (r: unknown): r is GateRecord => {
  if (!r || typeof r !== "object") return false;
  const { approval: a, changed, on } = r as GateRecord;
  if (typeof changed !== "boolean" || typeof on !== "boolean" || !a || typeof a !== "object") return false;
  if (a.status === "none") return true;
  if (a.status === "revoked") return typeof a.by === "string";
  return a.status === "approved" && typeof a.fingerprint === "string" && typeof a.by === "string" && typeof a.at === "number" && readableListing(a.listing);
};

/** Records that cannot be read are dropped, which counts as not approved. */
export function importGate(raw: unknown): ToolGate {
  let gate = createGate();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return gate;
  for (const k of Object.keys(raw)) {
    const r = (raw as Record<string, unknown>)[k];
    if (readableRecord(r)) gate = withRecord(gate, k, r);
  }
  return gate;
}

async function loadGate(store: GateStore): Promise<ToolGate> {
  try { return importGate(await store.get(RECORDS_KEY)); } catch { return createGate(); }
}

const saveGate = (store: GateStore, gate: ToolGate) => store.put(RECORDS_KEY, exportGate(gate));

/** The first line of every listing Harbor posts. The LLD Agent leaves those posts out of what its model reads. */
export const LISTING_START = "Tool server ";
const NAMES_SHOWN = 40;

// One read-change-write at a time per store, so two checks never both switch it off and alert.
const chains = new WeakMap<object, Promise<unknown>>();
function locked<T>(store: GateStore, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(store) ?? Promise.resolve()).then(fn, fn);
  chains.set(store, run.catch(() => undefined));
  return run;
}

/** A tool name or finding as plain text: no links, mentions, formatting or invisible characters. */
export const plainText = (s: string): string => shown(s).replace(/[`\[\]@<>*#|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

export interface Verdict { on: boolean; status: CheckStatus; reason: string }
export type Alerter = (title: string, body: string) => Promise<unknown>;

/** The check at call time. Saves the result, and sends one alert when an approved server switches off. */
export function gateCheck(store: GateStore, server: string, listing: FullListing, alert: Alerter): Promise<Verdict> {
  return locked(store, async () => {
    const before = await loadGate(store);
    const r = await check(before, server, listing);
    if (r.gate !== before) await saveGate(store, r.gate); // nothing changed: nothing written, so a failed read can't wipe the others
    if (r.notify) {
      const c = r.changes;
      const names = c ? [...c.added, ...c.changed, ...c.removed] : [];
      const list = names.length ? names.map(plainText).join(", ") : c?.versionChanged ? "the server's version" : "its tool list";
      await alert(`Tool server ${server} switched off`, `${server} changed (${list}) and is off until a person approves it again: @LLD Agent check ${server}, then approve tool ${server}.`).catch(() => undefined);
    }
    return { on: r.on, status: r.status, reason: r.reason };
  });
}

export async function gateStatus(store: GateStore, server: string): Promise<"approved" | "revoked" | "none"> {
  const r = recordOf(await loadGate(store), server);
  return r ? r.approval.status : "none";
}

/** What the records hold for each server, for a screen to show. "changed" was approved, then listed something else: it is off. */
export async function gateStates(store: GateStore, servers: string[]): Promise<Record<string, "approved" | "changed" | "revoked" | "none">> {
  const gate = await loadGate(store);
  return Object.fromEntries(servers.map((s) => {
    const r = recordOf(gate, s);
    return [s, !r ? "none" : r.approval.status === "approved" && r.changed ? "changed" : r.approval.status];
  }));
}

/** The call-time check as the callback `callTool` and `listGated` take: null when on, else why not. Never the server's own words. */
export const gateFor = (store: GateStore, server: string, alert: Alerter) => async (listing: FullListing): Promise<string | null> => {
  const v = await gateCheck(store, server, listing, alert);
  return v.on ? null : v.status === "changed" ? "changed since approval" : v.status === "revoked" ? "turned off" : "not approved";
};

/** "@LLD Agent check grokbot" / "approve tool grokbot" / "turn off grokbot". Pinned parsing, server names only. */
export function toolGateIntent(text: string, names: string[]): { kind: "check" | "approve" | "off"; server: string } | null {
  const t = text.replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]$/, "");
  for (const n of names) {
    const e = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`^check ${e}$`, "i").test(t)) return { kind: "check", server: n };
    if (new RegExp(`^approve tool ${e}$`, "i").test(t)) return { kind: "approve", server: n };
    if (new RegExp(`^(?:turn|switch) off ${e}$`, "i").test(t)) return { kind: "off", server: n };
  }
  return null;
}

/** What `check <server>` shows: version, what it can read, what it can change, what the scan found. Plain text. */
export async function describeListing(server: string, listing: FullListing, fp: string, state: string): Promise<string> {
  const p = permissions(listing);
  const more = (n: number) => (n > NAMES_SHOWN ? `, and ${n - NAMES_SHOWN} more` : "");
  const names = (l: string[]) => (l.length ? l.slice(0, NAMES_SHOWN).map(plainText).join(", ") + more(l.length) : "nothing");
  const found = scan(listing);
  return [
    `${LISTING_START}${server}: ${state}`,
    `Version: ${plainText(listing.version) || "not given"}`,
    `Can read: ${names(p.read)}`,
    `Can change: ${names(p.change)} (Harbor never runs these)`,
    `Scan: ${found.length ? found.slice(0, NAMES_SHOWN).map((f) => `${plainText(f.tool)}: ${f.reason}`).join("; ") + more(found.length) : "nothing found"}`,
    `Fingerprint: ${fp.slice(0, 16)}`,
    `To allow it, reply in this thread: @LLD Agent approve tool ${server}`,
  ].join("\n");
}

/** `check`: show it, and keep the fingerprint shown in this thread for `approve`. */
export async function checkTool(store: GateStore, server: string, thread: string, listing: FullListing, alert: Alerter): Promise<string> {
  const v = await gateCheck(store, server, listing, alert);
  const fp = await fingerprint(listing);
  await store.put(shownKey(server, thread), fp);
  const state = v.on ? "on (approved, listing unchanged)" : v.status === "changed" ? `changed (off): ${plainText(v.reason)}` : v.status === "revoked" ? "off (turned off)" : "not approved (off)";
  return describeListing(server, listing, fp, state);
}

/** `approve tool`: a person only, in the thread where `check` showed this exact fingerprint. */
export function approveTool(
  store: GateStore, server: string, thread: string, listing: FullListing,
  approver: Approver, alert: Alerter, now: number,
): Promise<string> {
  return locked(store, async () => {
    if (approver.kind !== "person") return "Only a person can approve a tool server. It stays off.";
    const shownFp = await store.get(shownKey(server, thread));
    if (typeof shownFp !== "string" || !shownFp) return `Check it first: reply @LLD Agent check ${server} in this thread, then approve.`;
    const gate = await loadGate(store);
    const r = await approve(gate, server, listing, approver, shownFp, now);
    if (!r.approved) {
      await store.put(shownKey(server, thread), r.fingerprint);
      return await describeListing(server, listing, r.fingerprint, `not approved, ${r.reason}. This is what it lists now`);
    }
    await saveGate(store, r.gate);
    await store.put(shownKey(server, thread), "");
    return `Tool server ${server} is on, approved by ${plainText(approver.name)}. It switches off by itself if its listing changes.`;
  });
}

/** `turn off`: any person may. */
export function turnOff(store: GateStore, server: string, by: string, now: number): Promise<string> {
  return locked(store, async () => {
    const r = revoke(await loadGate(store), server, by, now);
    if (!r.revoked) return `Tool server ${server} was never approved, so it is already off.`;
    await saveGate(store, r.gate);
    return `Tool server ${server} is off. It stays off until a person approves it again.`;
  });
}

// ---------- the catalog screen: the same three commands, by tap (runway 255, second slice) ----------

export type SwitchAction = "check" | "on" | "off";
export interface SwitchRequest {
  server: string;
  action: SwitchAction;
  /** The fingerprint the screen showed. Only "on" uses it. */
  fingerprint?: string;
  memberId: string;
  name: string;
}
export interface SwitchAnswer {
  status: number;
  ok: boolean;
  /** The same words the thread gets, as plain text. */
  text: string;
  /** The full fingerprint a check shows; null when there is nothing to turn on. */
  fingerprint: string | null;
}

/** What a check last showed in a thread, or "" once it was used. Reads only. */
export async function shownFingerprint(store: GateStore, server: string, thread: string): Promise<string> {
  const v = await store.get(shownKey(server, thread));
  return typeof v === "string" ? v : "";
}

/** The check's last line tells a thread what to type. On the screen the Turn on button does that. */
const forScreen = (t: string): string => t.split("\n").filter((l) => !l.startsWith("To allow it, reply in this thread")).join("\n");

/**
 * One tap on the screen. Goes through `checkTool`, `approveTool` and `turnOff` and their one stored gate; there is no
 * second approval path. A check shown on the screen is kept under that person's own key (`screen:<member>`), so it can't
 * be used by anyone else, in a thread or on the screen. The caller has already decided who may turn a server on.
 */
export async function switchTool(
  store: GateStore, req: SwitchRequest, listing: () => Promise<FullListing>, alert: Alerter, now: number,
): Promise<SwitchAnswer> {
  const thread = `screen:${req.memberId}`;
  const { server } = req;
  if (req.action === "off") return { status: 200, ok: true, text: await turnOff(store, server, req.name, now), fingerprint: null };
  let list: FullListing;
  try { list = await listing(); } catch (err) { return { status: 502, ok: false, text: `🔴 ${toolErrorWords(err)}`, fingerprint: null }; }
  if (req.action === "check") {
    const text = forScreen(await checkTool(store, server, thread, list, alert));
    return { status: 200, ok: true, text, fingerprint: (await shownFingerprint(store, server, thread)) || null };
  }
  const shownFp = await shownFingerprint(store, server, thread);
  if (!shownFp) return { status: 409, ok: false, text: "Check it first: tap Check, then Turn on.", fingerprint: null };
  if (typeof req.fingerprint !== "string" || req.fingerprint !== shownFp) {
    return { status: 409, ok: false, text: "What you saw is not what was last checked. Tap Check again. It stays off.", fingerprint: null };
  }
  const said = await approveTool(store, server, thread, list, { name: req.name, kind: "person" }, alert, now);
  const after = await shownFingerprint(store, server, thread);
  if (after === "") return { status: 200, ok: true, text: said, fingerprint: null };
  return { status: 409, ok: false, text: forScreen(said), fingerprint: after };
}
