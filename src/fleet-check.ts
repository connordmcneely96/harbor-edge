import { SEATED_RECORDS, answersTo, type AgentRecord } from "./agent-records";
import { UNKNOWN, usageWeek, type UsageRow, type UsageSql } from "./usage-week";

// Fleet check: is every agent described, needed and safe to share (runway 173, part 1, #425).
// Pure code: no network, no model, no storage, no clock read. Changes nothing; a person decides.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const UNUSED_DAYS_MS = 30 * DAY_MS;

export interface FleetAgent {
  id?: string;
  name: string;
  description?: string;
  owner?: string;
  tools?: string[];
  output?: string;
  permissions?: string[];
  /** Optional text fields checked for safety before sharing. */
  prompt?: string;
  notes?: string;
  readOnly?: boolean;
}

export interface AgentUsage {
  /** Milliseconds since epoch (UTC) of last recorded run. */
  lastUsed?: number | null;
  usesThisMonth?: number | null;
  costThisMonth?: number | null;
}

export type FindingKind =
  | "no-description"
  | "no-owner"
  | "unused-30-days"
  | "same-job"
  | "maybe-same-job"
  | "over-privileged"
  | "not-safe-to-share";

export interface FleetFinding {
  kind: FindingKind;
  where: string;
  detail: string;
}

export interface FleetRow {
  id: string;
  name: string;
  description: string | "not on record";
  owner: string | "not on record";
  lastUsed: string | "not on record";
  usesThisMonth: number | "not on record";
  costThisMonth: number | "not on record";
  permissions: string[];
  findings: FleetFinding[];
}

export interface FleetReport {
  status: "ok" | "nothing found" | "could not read";
  rows: FleetRow[];
  /** Entries in the list that are not an agent record. */
  unreadable?: number;
  /** False when the usage records themselves could not be read, which is not the same as none on record. */
  usageRead?: boolean;
}

export interface FleetCheckOptions {
  /** People's names that should not appear in shareable agent text. */
  privateNames?: string[];
}

const KEY_RES: RegExp[] = [
  /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g,
  /(?:sk|pk|rk|xai|rbk|crsr|xox[abeprs]|glpat|whsec)[_-][A-Za-z0-9_-]{8,}/g,
  /AIza[A-Za-z0-9_-]{20,}/g,
  /(?:AKIA|ASIA)[A-Z0-9]{12,}/g,
  /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g,
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PRIVATE_ADDR_RE =
  /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|127\.0\.0\.1|localhost)\b/i;
const WRITE_PERMS = new Set(["post", "delete", "write", "merge", "deploy", "spend", "edit", "send"]);
const WRITE_JOB_WORDS = /\b(?:post|delete|edit|write|merge|deploy|send|update|create|modify|reply|comment)\b/i;
const READ_JOB_WORDS =
  /\b(?:read|reads|read-only|watch|monitor|summarize|summary|report|check|digest|list|search|scout)\b/i;

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function cleanName(v: unknown, fallback = "unknown"): string {
  if (typeof v !== "string") return fallback;
  const s = v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function normList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => cleanName(x, "").toLowerCase()).filter(Boolean))].sort();
}

function safeCheck(field: string, value: unknown, privateNames: string[]): FleetFinding[] {
  if (typeof value !== "string" || !value.trim()) return [];
  const findings: FleetFinding[] = [];
  for (const re of KEY_RES) {
    re.lastIndex = 0;
    const m = re.exec(value);
    if (m) {
      // Never print the key itself, not even a part of it: only where it is (part 2: no first characters).
      findings.push({
        kind: "not-safe-to-share",
        where: field,
        detail: `key or token found in ${field}`,
      });
      break;
    }
  }
  if (EMAIL_RE.test(value)) {
    findings.push({ kind: "not-safe-to-share", where: field, detail: `email address found in ${field}` });
  }
  if (PRIVATE_ADDR_RE.test(value)) {
    findings.push({ kind: "not-safe-to-share", where: field, detail: `private address found in ${field}` });
  }
  const lower = value.toLowerCase();
  for (const name of privateNames) {
    const clean = cleanName(name, "").toLowerCase();
    if (clean.length >= 2 && new RegExp(`(?<![\\p{L}\\p{N}])${clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(lower)) { // the whole name: "Al" is not in "all"
      findings.push({
        kind: "not-safe-to-share",
        where: field,
        detail: `private name from caller list found in ${field}`,
      });
      break;
    }
  }
  return findings;
}

function isReadOnlyJob(agent: FleetAgent): boolean {
  if (agent.readOnly === true) return true;
  const desc = typeof agent.description === "string" ? agent.description.trim() : "";
  if (!desc) return false;
  return READ_JOB_WORDS.test(desc) && !WRITE_JOB_WORDS.test(desc);
}

/**
 * Inspect a fleet of agents against usage records at caller-supplied timestamp `now`.
 * Missing usage is always "not on record", never "unused".
 */
export function checkFleet(
  agents: unknown,
  usage: unknown,
  now: number,
  opts: FleetCheckOptions = {},
): FleetReport {
  if (!Array.isArray(agents) || typeof now !== "number" || !Number.isFinite(now)) {
    return { status: "could not read", rows: [] };
  }
  if (agents.length === 0) return { status: "nothing found", rows: [] };

  const usageMap =
    usage && typeof usage === "object" && !Array.isArray(usage) ? (usage as Record<string, AgentUsage>) : {};
  const privateNames = Array.isArray(opts.privateNames) ? opts.privateNames : [];

  const parsed = agents
    .filter((a): a is FleetAgent => Boolean(a && typeof a === "object" && !Array.isArray(a)))
    .map((a, idx) => {
      const id = cleanName(a.id ?? a.name, `agent-${idx + 1}`);
      const name = cleanName(a.name ?? a.id, id);
      const description = typeof a.description === "string" ? a.description.trim() : "";
      const owner = typeof a.owner === "string" ? a.owner.trim() : "";
      const tools = normList(a.tools);
      const output = cleanName(a.output, "").toLowerCase();
      const permissions = normList(a.permissions);
      return { raw: a, id, name, description, owner, tools, output, permissions };
    });
  if (parsed.length === 0) return { status: "could not read", rows: [] };

  const rows: FleetRow[] = parsed.map((entry) => {
    const findings: FleetFinding[] = [];
    if (!entry.description) findings.push({ kind: "no-description", where: "description", detail: "no description" });
    if (!entry.owner) findings.push({ kind: "no-owner", where: "owner", detail: "no owner" });

    const u = own(usageMap, entry.id)
      ? usageMap[entry.id]
      : own(usageMap, entry.name)
        ? usageMap[entry.name]
        : undefined;
    let lastUsed: string | "not on record" = "not on record";
    let usesThisMonth: number | "not on record" = "not on record";
    let costThisMonth: number | "not on record" = "not on record";
    if (u && typeof u === "object") {
      if (typeof u.lastUsed === "number" && Number.isFinite(u.lastUsed) && Math.abs(u.lastUsed) <= 8.64e15) {
        lastUsed = new Date(u.lastUsed).toISOString();
        // Day 30 is allowed; strictly over 30 days is flagged.
        if (now - u.lastUsed > UNUSED_DAYS_MS) {
          findings.push({
            kind: "unused-30-days",
            where: "usage",
            detail: `not used for more than 30 days (last used ${lastUsed})`,
          });
        }
      }
      if (typeof u.usesThisMonth === "number" && Number.isFinite(u.usesThisMonth) && u.usesThisMonth >= 0) {
        usesThisMonth = u.usesThisMonth;
      }
      if (typeof u.costThisMonth === "number" && Number.isFinite(u.costThisMonth) && u.costThisMonth >= 0) {
        costThisMonth = u.costThisMonth;
      }
    }

    if (isReadOnlyJob(entry.raw)) {
      const extra = entry.permissions.filter((p) => WRITE_PERMS.has(p));
      if (extra.length > 0) {
        findings.push({
          kind: "over-privileged",
          where: "permissions",
          detail: `may ${extra.join(", ")} but job only reads`,
        });
      }
    }

    findings.push(...safeCheck("name", entry.raw.name, privateNames));
    findings.push(...safeCheck("description", entry.raw.description, privateNames));
    findings.push(...safeCheck("prompt", entry.raw.prompt, privateNames));
    findings.push(...safeCheck("notes", entry.raw.notes, privateNames));

    return {
      id: entry.id,
      name: entry.name,
      description: entry.description ? cleanName(entry.description, "not on record") : "not on record",
      owner: entry.owner ? cleanName(entry.owner, "not on record") : "not on record",
      lastUsed,
      usesThisMonth,
      costThisMonth,
      permissions: entry.permissions,
      findings,
    };
  });

  // Check for duplicate or maybe-same-job agents across the fleet.
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      const a = parsed[i]!;
      const b = parsed[j]!;
      const descA = a.description.toLowerCase();
      const descB = b.description.toLowerCase();
      if (descA && descA === descB) {
        rows[i]!.findings.push({ kind: "same-job", where: "description", detail: `same job as ${b.name}` });
        rows[j]!.findings.push({ kind: "same-job", where: "description", detail: `same job as ${a.name}` });
      } else if (a.tools.length > 0 && a.tools.join(",") === b.tools.join(",") && a.output && a.output === b.output) {
        rows[i]!.findings.push({ kind: "maybe-same-job", where: "tools/output", detail: `maybe the same job as ${b.name}` });
        rows[j]!.findings.push({ kind: "maybe-same-job", where: "tools/output", detail: `maybe the same job as ${a.name}` });
      }
    }
  }

  return { status: "ok", rows, unreadable: agents.length - parsed.length, usageRead: usage === undefined || (typeof usage === "object" && usage !== null && !Array.isArray(usage)) };
}

// ── "@LLD Agent check fleet" (runway 173, part 2) ─────────────────────────────────────────────────────────────────────────
// Reads agent-records and the week's use; changes nothing, turns nothing off. Three different answers stay different:
// "could not read" (the read failed), "not on record" (the records hold no such fact), "nothing found" (nothing to list).

export const FLEET_MAX_LINES = 14;
const COULD_NOT = "Fleet check: could not read the agent records.";
const WEIGHT: Partial<Record<FindingKind, number>> = { "not-safe-to-share": 100, "over-privileged": 50, "same-job": 20, "maybe-same-job": 10 };

/** Text for a shared screen: any key shape removed, @ broken (no pings), backticks and line breaks gone, shortened. */
export function shown(v: unknown): string {
  let s = typeof v === "string" ? v : "";
  for (const re of KEY_RES) s = s.replace(re, "[key]");
  return s.replace(/[`\r\n]+/g, " ").replace(/@/g, "@\u200b").trim().slice(0, 60);
}

export function recordAgents(records: AgentRecord[]): FleetAgent[] {
  return records.map((r) => ({
    id: r.id,
    name: r.names[0] ?? r.id,
    tools: [...(r.mcp ?? []), ...(r.skills ?? [])],
    permissions: r.rights ?? [],
    // The records hold no description, owner or output: those stay "not on record", never guessed from `work`.
  }));
}

const score = (r: FleetRow): number => r.findings.reduce((n, f) => n + (WEIGHT[f.kind] ?? 0), 0);

/**
 * The reply. `members`: display names of the agents in the room, or null when that list could not be read.
 * `week`: the week's use, or null when it could not be read. Never throws.
 */
export function fleetText(records: AgentRecord[], week: UsageRow[] | null, members: string[] | null, now: number): string {
  try {
    const report = checkFleet(recordAgents(records), {}, now);
    if (report.status === "could not read") return COULD_NOT;
    if (report.status === "nothing found") return "Fleet check: nothing found. No agents are listed.";
    const byId = new Map(records.map((r) => [r.id, r] as const));
    const ranked = report.rows.map((row, i) => ({ row, i, s: score(row) })).sort((a, b) => b.s - a.s || a.i - b.i);
    const none = [...(ranked.every((x) => x.row.owner === "not on record") ? ["owner"] : []), "last use"]; // said once, not on every line
    const head = `Fleet check: ${ranked.length} agent${ranked.length === 1 ? "" : "s"}, worst first. Room members: ${members === null ? "could not read" : `${members.length} agent${members.length === 1 ? "" : "s"}`}. Nothing was changed.${none.length ? ` Not on record for any agent: ${none.join(", ")}.` : ""}`;
    const room = (rec: AgentRecord | undefined): string => {
      if (members === null) return "in room: could not read";
      const hit = rec && members.some((m) => { try { return answersTo(rec, m); } catch { return false; } });
      return hit ? "in room" : "not in the members list";
    };
    const use = (rec: AgentRecord | undefined): string => {
      if (week === null) return "week: could not read";
      const u = rec && week.find((r) => r.agent === rec.engine && r.agent !== UNKNOWN);
      return u ? `week: ${u.runs} run${u.runs === 1 ? "" : "s"} (engine ${shown(rec!.engine)})` : "week: no use on record";
    };
    const lines = ranked.map(({ row }) => {
      const rec = byId.get(row.id);
      const bad = row.findings.filter((f) => (WEIGHT[f.kind] ?? 0) > 0).map((f) => shown(f.detail));
      const tools = rec && ((rec.mcp?.length ?? 0) + (rec.skills?.length ?? 0)) ? `${(rec.mcp?.length ?? 0) + (rec.skills?.length ?? 0)} listed` : "not on record";
      return `• ${shown(row.name)}: ${none.includes("owner") ? "" : `owner ${shown(row.owner)} · `}tools ${tools} · ${use(rec)} · ${room(rec)}${bad.length ? ` · ⚠ ${bad.join("; ")}` : ""}`;
    });
    const room12 = FLEET_MAX_LINES - 2; // the head and the "rest" line
    const out = [head, ...(lines.length > room12 ? lines.slice(0, room12) : lines)];
    if (lines.length > room12) out.push(`…and ${lines.length - room12} more not shown.`);
    return out.slice(0, FLEET_MAX_LINES).join("\n");
  } catch {
    return COULD_NOT;
  }
}

/** For the Worker: reads this week's use from the stored records, then answers. A failed read of the week is "could not read", never 0. */
export function fleetReply(sql: UsageSql, members: string[] | null, now: number): string {
  let week: UsageRow[] | null = null;
  try { sql.exec("SELECT 1 AS n FROM sqlite_master LIMIT 1").toArray(); week = usageWeek(sql, now); } // usageWeek turns a failed read into an empty week, so ask first
  catch { week = null; }
  return fleetText(SEATED_RECORDS, week, Array.isArray(members) ? members.filter((m) => typeof m === "string") : null, now);
}
