/**
 * Seat rights (runway 107): what an agent's key may do through the gateway in front of Rowboat.
 *
 * Three rights, in order: `read` < `draft` < `post`. An agent with no record, or whose record names no known right, has `read`.
 * Pure functions: no clock, network or storage. An agent call is classified from its method, path and body, then compared with
 * the agent's right. A path that is new or unknown is refused for an agent. Merge, deploy, delete, members and settings are
 * refused at every level: no right covers them. People are never passed through here.
 */
import { AGENT_RECORDS, answersTo, type AgentRecord } from "./agent-records";

export type Right = "read" | "draft" | "post";
export const RIGHTS: Right[] = ["read", "draft", "post"];
const rank = (r: Right): number => RIGHTS.indexOf(r);

/** What a call needs: a right, or it is never allowed for an agent, or it is not a path we know. */
export type Need = { kind: "right"; right: Right } | { kind: "never"; what: string } | { kind: "unknown" };

export type Verdict =
  | { ok: true; right: Right }
  | { ok: false; reason: string; lacks?: Right; keep?: string };

/** The highest known right a list names; anything unknown counts as `read`. */
export function bestRight(list: unknown): Right {
  let best: Right = "read";
  for (const r of Array.isArray(list) ? list : []) if (typeof r === "string" && (RIGHTS as string[]).includes(r) && rank(r as Right) > rank(best)) best = r as Right;
  return best;
}

/** The right of the agent a display name answers to. No record, or no name: `read`. Two records: the lower right wins. */
export function rightOf(displayName: unknown, records: AgentRecord[] = AGENT_RECORDS): Right {
  if (typeof displayName !== "string" || !displayName.trim()) return "read";
  const hits = records.filter((r) => { try { return answersTo(r, displayName); } catch { return false; } });
  if (!hits.length) return "read";
  return hits.map((r) => bestRight(r.rights)).reduce((a, b) => (rank(b) < rank(a) ? b : a));
}

/** Lowercase, no query, `//` collapsed, no trailing slash. Null when the path hides something (dot segments, encoded slashes, bad escapes). */
export function normalizePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let p = raw.split(/[?#]/)[0]!;
  if (/%(?:2f|5c|2e|00)/i.test(p) || p.includes("\\") || p.includes("\0")) return null;
  try { p = decodeURIComponent(p); } catch { return null; }
  p = p.toLowerCase().replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  if (!p.startsWith("/") || p.split("/").some((s) => s === "." || s === "..")) return null;
  return p;
}

const NEVER = /(?:^|\/)(merge|merges|deploy|deploys|delete|settings|members|member|invites|orgs)(?:\/|$)/;
const ID = "[^/]+";
const GET_PATHS = [
  /^\/v1\/spaces$/, new RegExp(`^/v1/spaces/${ID}$`), new RegExp(`^/v1/spaces/${ID}/(?:messages|stream|threads|assets)(?:/${ID})?$`),
  /^\/v1\/me$/, /^\/v1\/members$/, /^\/api\/v1\/briefing$/, /^\/v1\/agent\/(?:invocations|capabilities)$/, new RegExp(`^/v1/agent/invocations/${ID}$`),
];
const BOOKKEEPING = [/^\/v1\/agent\/capabilities$/, new RegExp(`^/v1/agent/invocations/${ID}/(?:ack|update)$`)];
const READ_TOOL = /^(?:get|list|read|search)_[a-z0-9_]+$/;

function parse(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try { return JSON.parse(body); } catch { return undefined; }
}
const isDraft = (o: unknown): boolean => !!o && typeof o === "object" && String((o as { actingMode?: unknown }).actingMode ?? "").toLowerCase() === "draft";

function mcpNeed(body: unknown): Need {
  const parsed = parse(body);
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  if (!calls.length || parsed === undefined) return { kind: "unknown" };
  let top: Right = "read";
  for (const c of calls) {
    const m = c as { method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null;
    if (!m || typeof m !== "object" || typeof m.method !== "string") return { kind: "unknown" };
    let need: Right;
    if (m.method === "initialize" || m.method === "ping" || m.method === "tools/list" || m.method.startsWith("notifications/")) need = "read";
    else if (m.method === "tools/call") {
      const name = typeof m.params?.name === "string" ? m.params.name.toLowerCase() : "";
      if (name === "post_message") need = isDraft(m.params?.arguments) ? "draft" : "post";
      else if (READ_TOOL.test(name)) need = "read";
      else return { kind: "unknown" };
    } else return { kind: "unknown" };
    if (rank(need) > rank(top)) top = need;
  }
  return { kind: "right", right: top };
}

/** What a call needs. `body` is the raw text or the parsed JSON. */
export function classify(method: unknown, path: unknown, body?: unknown): Need {
  const m = typeof method === "string" ? method.toUpperCase() : "";
  const p = normalizePath(path);
  if (!m || p === null) return { kind: "unknown" };
  if (["DELETE", "PUT", "PATCH"].includes(m)) return { kind: "never", what: `${m} calls` };
  const hit = p.match(NEVER);
  if (hit && !(m === "GET" && hit[1] === "members" && /^\/v1\/members$/.test(p))) return { kind: "never", what: hit[1]! };
  if (m === "GET" || m === "HEAD") return GET_PATHS.some((r) => r.test(p)) ? { kind: "right", right: "read" } : { kind: "unknown" };
  if (m !== "POST") return { kind: "unknown" };
  if (BOOKKEEPING.some((r) => r.test(p))) return { kind: "right", right: "read" };
  if (p === "/mcp") return mcpNeed(body);
  if (new RegExp(`^/v1/spaces/${ID}/messages$`).test(p)) {
    const parsed = parse(body);
    if (parsed === undefined || typeof parsed !== "object" || parsed === null) return { kind: "unknown" };
    return { kind: "right", right: isDraft(parsed) ? "draft" : "post" };
  }
  if (new RegExp(`^/v1/spaces/${ID}/(?:assets|messages/${ID}/poll/votes)$`).test(p)) return { kind: "right", right: "post" };
  return { kind: "unknown" };
}

/** The words a refused post would have said, kept as a draft for a person. */
export function textOf(body: unknown): string {
  const t = (o: unknown): string => (o && typeof o === "object" && typeof (o as { body?: unknown }).body === "string" ? (o as { body: string }).body : "");
  const parsed = parse(body);
  for (const c of Array.isArray(parsed) ? parsed : [parsed]) {
    const direct = t(c);
    if (direct) return direct;
    const viaTool = t((c as { params?: { arguments?: unknown } } | null)?.params?.arguments);
    if (viaTool) return viaTool;
  }
  return "";
}

/** One decision for one call by one agent. A person's call never comes here. */
export function check(i: { who: unknown; method: unknown; path: unknown; body?: unknown; records?: AgentRecord[] }): Verdict {
  const have = rightOf(i.who, i.records);
  const need = classify(i.method, i.path, i.body);
  if (need.kind === "never") return { ok: false, reason: `No agent right covers ${need.what}; it is refused at every level.` };
  if (need.kind === "unknown") return { ok: false, reason: "This path is new or unknown, so it is refused for agents." };
  if (rank(have) >= rank(need.right)) return { ok: true, right: have };
  const keep = need.right === "post" && have === "draft" ? textOf(i.body).slice(0, 4000) : "";
  return { ok: false, lacks: need.right, reason: `This seat lacks the "${need.right}" right (it has "${have}").`, ...(keep ? { keep } : {}) };
}
