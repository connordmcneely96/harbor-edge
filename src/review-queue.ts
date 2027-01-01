// One list of what waits for a person (runway 181, part 1, #500).
// Pure code: no network, no model, no storage, no clock read. The caller passes `now`.

export const MAX_PHONE_LINES = 14;

export type QueueItemKind =
  | "card"
  | "spec"
  | "pull request"
  | "held message"
  | "question"
  | "expired sign-in";

export type PlacedReason = "stops other work" | "has a deadline" | "high risk" | "age";

export interface RawQueueItem {
  id: string;
  key?: string;
  kind?: QueueItemKind;
  what?: string;
  title?: string;
  yesDoes?: string;
  howToUndo?: string;
  proof?: string | null;
  whoMayDecide?: string[];
  stopsWork?: boolean;
  deadlineAt?: number | null;
  risk?: "low" | "medium" | "high";
  createdAt?: number | null;
  private?: boolean;
  owner?: string;
  /** Where a tap goes (the screen that opens today). A path or an https address; anything else is dropped. */
  link?: string | null;
  /** Why an agent could not settle it. One of WHY_PERSON; anything else is worked out from the kind. */
  whyPerson?: string;
}

export interface QueueSource {
  name: string;
  status?: "ok" | "could not read" | "not on record" | "nothing found";
  error?: string;
  items?: unknown;
}

export interface QueueItem {
  id: string;
  kind: QueueItemKind;
  what: string;
  yesDoes: string;
  howToUndo: string;
  proof: string;
  whoMayDecide: string[];
  stopsWork: boolean;
  deadlineAt: number | null;
  risk: "low" | "medium" | "high";
  createdAt: number | null;
  placedBy: PlacedReason;
  sources: string[];
  private: boolean;
  owner: string | null;
  link: string | null;
  why: WhyPerson;
}

export const WHY_PERSON = ["money", "access", "deploy or settings", "live data", "sending something out", "a choice about the product"] as const;
export type WhyPerson = (typeof WHY_PERSON)[number];

export interface ReviewQueue {
  status: "ok" | "nothing found" | "could not read";
  items: QueueItem[];
  unreadableSources: string[];
  /** Sources that never recorded anything. Not the same as "could not read" and not the same as "nothing found". */
  notOnRecord: string[];
  skippedPrivateCount: number;
  now: number;
}

export interface Actor {
  name: string;
  kind?: "person" | "agent";
  isAgent?: boolean;
}

export interface AgentLimits {
  agent: string;
  alone: string;
  ask: string;
  never: string;
}

const KNOWN_AGENT_LIMITS: Record<string, { alone: string; ask: string; never: string }> = {
  "gemini agent": {
    alone: "May read public issues and draft new code and test files in chat or #team.",
    ask: "Must ask before touching anything outside the issue scope, and asking is the default for anything not named.",
    never: "Never merges, deploys, changes existing files when restricted, or writes secrets into code.",
  },
  claude: {
    alone: "May run checks, read diffs, and prepare pull requests for review.",
    ask: "Must ask before merging, deploying, or changing settings, and asking is the default for anything not named.",
    never: "Never skips failing checks or publishes private Space messages.",
  },
};

const VALID_KINDS = new Set<QueueItemKind>([
  "card",
  "spec",
  "pull request",
  "held message",
  "question",
  "expired sign-in",
]);

function cleanText(v: unknown, maxLen = 180): string {
  if (typeof v !== "string") return "";
  return v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function namesOf(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.map((w) => cleanText(w, 80)).filter(Boolean))] : [];
}

function placedReasonOf(item: Pick<QueueItem, "stopsWork" | "deadlineAt" | "risk">): PlacedReason {
  if (item.stopsWork) return "stops other work";
  if (item.deadlineAt !== null) return "has a deadline";
  if (item.risk === "high") return "high risk";
  return "age";
}

function priorityRank(item: QueueItem): number {
  if (item.stopsWork) return 0;
  if (item.deadlineAt !== null) return 1;
  if (item.risk === "high") return 2;
  return 3;
}

/** A tap goes to a path in this app or an https address. Anything else (javascript:, data:, a bare word) is no link. */
function linkOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return /^https:\/\/[^\s<>"']{1,300}$/.test(s) || /^\/[^\s<>"'/][^\s<>"']{0,299}$/.test(s) ? s : null;
}

/** Why an agent could not settle this, in a few words. A stated reason wins; else the kind decides; else the words of the line. */
function whyOf(kind: QueueItemKind, stated: unknown, text: string): WhyPerson {
  if (typeof stated === "string" && (WHY_PERSON as readonly string[]).includes(stated)) return stated as WhyPerson;
  if (kind === "pull request") return "deploy or settings";
  if (kind === "held message") return "sending something out";
  if (kind === "expired sign-in") return "access";
  if (kind === "question") {
    const t = text.toLowerCase();
    if (/\b(pay|paid|money|cost|price|budget|invoice|refund)\b/.test(t)) return "money";
    if (/\b(token|key|password|login|log in|sign in|access|permission)\b/.test(t)) return "access";
    if (/\b(deploy|setting|settings|config|secret|workflow)\b/.test(t)) return "deploy or settings";
    if (/\b(live|production|prod|real data|database)\b/.test(t)) return "live data";
    if (/\b(send|email|post|publish|announce|tweet)\b/.test(t)) return "sending something out";
  }
  return "a choice about the product";
}

function canView(item: RawQueueItem, viewer: string | null): boolean {
  if (item.private !== true) return true;
  if (!viewer) return false;
  const owner = cleanText(item.owner, 100).toLowerCase();
  if (!owner) return false;
  return owner === viewer.toLowerCase();
}

/**
 * Merge items from multiple sources into one deduplicated, deterministically ordered queue.
 * Unreadable sources are named in `unreadableSources` and never treated as empty.
 */
export function merge(sources: unknown, now: number, viewer?: string | null): ReviewQueue {
  if (!Array.isArray(sources) || typeof now !== "number" || !Number.isFinite(now)) {
    return { status: "could not read", items: [], unreadableSources: [], notOnRecord: [], skippedPrivateCount: 0, now: 0 };
  }
  if (sources.length === 0) {
    return { status: "nothing found", items: [], unreadableSources: [], notOnRecord: [], skippedPrivateCount: 0, now };
  }
  const viewerClean = cleanText(viewer ?? "", 100) || null;
  const unreadableSources: string[] = [];
  const notOnRecord: string[] = [];
  const byKey = new Map<string, QueueItem>();
  let skippedPrivateCount = 0;

  for (const rawSource of sources) {
    if (!rawSource || typeof rawSource !== "object") {
      unreadableSources.push("unknown source");
      continue;
    }
    const src = rawSource as QueueSource;
    const srcName = cleanText(src.name, 80) || "unnamed source";
    if (src.status === "nothing found" && !src.error && src.items === undefined) continue;
    // Fault in part 1: "not on record" fell through to "could not read". They are different answers.
    if (src.status === "not on record" && !src.error && src.items === undefined) {
      notOnRecord.push(srcName);
      continue;
    }
    if (src.status === "could not read" || src.error || !Array.isArray(src.items)) {
      unreadableSources.push(srcName);
      continue;
    }
    for (const rawItem of src.items) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const item = rawItem as RawQueueItem;
      if (!canView(item, viewerClean)) {
        skippedPrivateCount += 1;
        continue;
      }
      const key = cleanText(item.key ?? item.id, 140).toLowerCase();
      const id = cleanText(item.id, 140) || key;
      if (!key) continue;

      const existing = byKey.get(key);
      if (existing) {
        if (!existing.sources.includes(srcName)) existing.sources.push(srcName);
        if (item.stopsWork) existing.stopsWork = true;
        if (typeof item.deadlineAt === "number" && Number.isFinite(item.deadlineAt)) {
          existing.deadlineAt =
            existing.deadlineAt === null ? item.deadlineAt : Math.min(existing.deadlineAt, item.deadlineAt);
        }
        if (item.risk === "high" || (item.risk === "medium" && existing.risk === "low")) existing.risk = item.risk;
        if (typeof item.createdAt === "number" && Number.isFinite(item.createdAt)) {
          existing.createdAt = existing.createdAt === null ? item.createdAt : Math.min(existing.createdAt, item.createdAt);
        }
        if (!existing.link) existing.link = linkOf(item.link);
        if (existing.yesDoes === "not on record") existing.yesDoes = cleanText(item.yesDoes, 160) || "not on record";
        if (existing.howToUndo === "not on record") existing.howToUndo = cleanText(item.howToUndo, 160) || "not on record";
        const may = namesOf(item.whoMayDecide);
        // Two sources that disagree on who may decide: only the people both name.
        if (existing.whoMayDecide.length === 0) existing.whoMayDecide = may;
        else if (may.length > 0) {
          const low = new Set(may.map((m) => m.toLowerCase()));
          existing.whoMayDecide = existing.whoMayDecide.filter((w) => low.has(w.toLowerCase()));
        }
        if (existing.proof === "no proof given" && typeof item.proof === "string" && item.proof.trim()) {
          existing.proof = cleanText(item.proof, 200);
        }
        existing.placedBy = placedReasonOf(existing);
        continue;
      }

      const kind: QueueItemKind = item.kind && VALID_KINDS.has(item.kind) ? item.kind : "card";
      const risk: "low" | "medium" | "high" =
        item.risk === "high" || item.risk === "medium" ? item.risk : "low";
      const deadlineAt =
        typeof item.deadlineAt === "number" && Number.isFinite(item.deadlineAt) ? item.deadlineAt : null;
      const createdAt =
        typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : null;
      const proof =
        typeof item.proof === "string" && item.proof.trim() ? cleanText(item.proof, 200) : "no proof given";
      const whoMayDecide = namesOf(item.whoMayDecide);
      const stopsWork = item.stopsWork === true;
      const normalized: QueueItem = {
        id,
        kind,
        what: cleanText(item.what ?? item.title, 140) || id,
        yesDoes: cleanText(item.yesDoes, 160) || "not on record",
        howToUndo: cleanText(item.howToUndo, 160) || "not on record",
        proof,
        whoMayDecide,
        stopsWork,
        deadlineAt,
        risk,
        createdAt,
        placedBy: placedReasonOf({ stopsWork, deadlineAt, risk }),
        sources: [srcName],
        private: item.private === true,
        owner: item.private === true ? cleanText(item.owner, 80) || null : null,
        link: linkOf(item.link),
        why: whyOf(kind, item.whyPerson, `${item.what ?? item.title ?? ""}`),
      };
      byKey.set(key, normalized);
    }
  }

  const items = [...byKey.values()].sort((a, b) => {
    const ra = priorityRank(a);
    const rb = priorityRank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1 && a.deadlineAt !== null && b.deadlineAt !== null && a.deadlineAt !== b.deadlineAt) {
      return a.deadlineAt - b.deadlineAt;
    }
    const ta = a.createdAt ?? Number.MAX_SAFE_INTEGER;
    const tb = b.createdAt ?? Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  return {
    status: items.length > 0 ? "ok" : unreadableSources.length > 0 ? "could not read" : "nothing found",
    items,
    unreadableSources: [...new Set(unreadableSources)].sort(),
    notOnRecord: [...new Set(notOnRecord)].sort(),
    skippedPrivateCount,
    now,
  };
}

/** Return one plain sentence each for what an agent may do alone, must ask, and never does. */
export function limits(agent: string): AgentLimits {
  const name = cleanText(agent, 80) || "unknown";
  const known = KNOWN_AGENT_LIMITS[name.toLowerCase()];
  if (known) return { agent: name, ...known };
  return {
    agent: name,
    alone: "May read allowed records and prepare notes only.",
    ask: "Must ask a person before acting, and asking is the default for anything not named.",
    never: "Never merges, deploys, spends money, or accesses private records without approval.",
  };
}

/** Only a person may clear a line, and only a person listed in `whoMayDecide`. */
export function clear(
  list: ReviewQueue,
  id: string,
  who: Actor | string | null | undefined,
): { ok: boolean; reason: string; queue: ReviewQueue } {
  if (!list || !Array.isArray(list.items)) {
    return { ok: false, reason: "could not read queue", queue: list };
  }
  const actor: Actor =
    typeof who === "string"
      ? { name: cleanText(who, 80) } // a bare name does not say who is asking
      : { name: cleanText(who?.name, 80), kind: who?.kind, isAgent: who?.isAgent };
  if (!actor.name) return { ok: false, reason: "no person named", queue: list };
  if (actor.kind !== "person" || actor.isAgent === true || /\bagent\b/i.test(actor.name)) {
    return { ok: false, reason: "only a person may clear a line", queue: list };
  }
  const target = list.items.find((i) => i.id === id);
  if (!target) return { ok: false, reason: "nothing found: item not in queue", queue: list };
  const allowed = target.whoMayDecide.map((w) => w.toLowerCase());
  if (allowed.length === 0 || !allowed.includes(actor.name.toLowerCase())) {
    return { ok: false, reason: `${actor.name} may not decide this line`, queue: list };
  }
  return {
    ok: true,
    reason: `cleared by ${actor.name}`,
    queue: { ...list, items: list.items.filter((i) => i.id !== id) },
  };
}

/** How many wait, and whether that is a floor: with an unreadable source the true number can only be higher. */
export function countOf(list: ReviewQueue | null | undefined): { n: number; atLeast: boolean } | null {
  if (!list || !Array.isArray(list.items)) return null; // could not read: never 0
  return { n: list.items.length, atLeast: list.unreadableSources.length > 0 };
}
export function countWord(list: ReviewQueue | null | undefined): string {
  const c = countOf(list);
  return c ? `${c.atLeast ? "at least " : ""}${c.n}` : "could not read";
}

/** What one person put off stays out until it is due: `later` maps an item's id to the time it comes back. */
export function applyLater(list: ReviewQueue, later: unknown, now: number): ReviewQueue {
  if (!list || !Array.isArray(list.items) || !later || typeof later !== "object" || !Number.isFinite(now)) return list;
  const map = later as Record<string, unknown>;
  const off = (id: string) => Object.prototype.hasOwnProperty.call(map, id) && typeof map[id] === "number" && (map[id] as number) > now;
  const items = list.items.filter((i) => !off(i.id));
  return items.length === list.items.length ? list : { ...list, items, status: items.length ? "ok" : list.unreadableSources.length ? "could not read" : "nothing found" };
}

type Reader = () => unknown[] | null | undefined | Promise<unknown[] | null | undefined>;
/**
 * Run each reader on its own. A throw is "could not read" for that source only; null/undefined is "not on record";
 * an empty array is "nothing found". One failing reader never stops the others, and nothing here throws.
 */
export async function collect(readers: Record<string, Reader>): Promise<QueueSource[]> {
  const out: QueueSource[] = [];
  for (const [name, read] of Object.entries(readers ?? {})) {
    try {
      const got = await read();
      if (got === null || got === undefined) out.push({ name, status: "not on record" });
      else if (!Array.isArray(got)) out.push({ name, status: "could not read", error: "not a list" });
      else out.push({ name, status: got.length ? "ok" : "nothing found", items: got });
    } catch (e) {
      out.push({ name, status: "could not read", error: cleanText(e instanceof Error ? e.message : String(e), 80) || "error" });
    }
  }
  return out;
}

const waited = (since: unknown) => (typeof since === "number" && Number.isFinite(since) && since > 0 ? since : null);
/** Cards and specs Harbor already has (the Bridge's Decide rows). Private ones carry no owner, so no one else sees them. */
export function cardItems(rows: unknown, isPrivate: (r: Record<string, unknown>) => boolean = () => false): RawQueueItem[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object").map((r) => {
    const spec = r.kind === "spec";
    return {
      id: String(r.id ?? ""), kind: spec ? "spec" : "card", what: String(r.title || "(untitled)"), link: typeof r.link === "string" ? r.link : null,
      yesDoes: spec ? "Files the build issue; a builder starts." : "Drafts a spec for you to check; nothing is built yet.",
      howToUndo: spec ? "Close the issue on GitHub." : "Skip the draft.",
      createdAt: waited(r.since), private: isPrivate(r), whyPerson: "a choice about the product",
    };
  });
}
/** Open pull requests whose checks are green: ready for a person to merge. */
export function pullItems(rows: unknown): RawQueueItem[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && r.state === "open" && /^(success|passed|green)$/i.test(String(r.checks ?? ""))).map((r) => ({
    id: `pr:${String(r.repo)}#${Number(r.pr)}`, kind: "pull request", what: `Pull request #${Number(r.pr)} in ${String(r.repo).split("/").pop()}`, link: typeof r.url === "string" ? r.url : null,
    yesDoes: "Merges it into main. Nothing is deployed.", howToUndo: "Revert the merge on GitHub; a deploy is a separate step.",
    proof: "checks passed", createdAt: waited(r.updated_at), risk: r.risk === "high" || r.risk === "low" ? r.risk : "medium", // unknown or could not compare is never "low"
  }));
}
/** Held messages: what is held and where from. The sender, the words and the address never go in the line. */
export function holdItems(rows: unknown): RawQueueItem[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && r.state === "held").map((r) => ({
    id: `hold:${Number(r.id)}`, kind: "held message", what: `A ${String(r.source ?? "message")} was held back`, deadlineAt: typeof r.heldAt === "number" ? r.heldAt + 14 * 86_400_000 : null,
    yesDoes: "Releases it so Harbor reads it.", howToUndo: "Drop keeps it out; once released it can't be called back.", createdAt: waited(r.heldAt), risk: "high",
  }));
}
/** Builders that stopped with a question. A private build's question is never carried. */
export function questionItems(rows: unknown): RawQueueItem[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !!r.blocked).map((r) => {
    const b = r.blocked as { private?: boolean; question?: string | null; at?: string | null };
    const priv = b.private === true;
    return {
      id: `ask:${String(r.id)}`, kind: "question", what: priv ? "A builder asks a question" : String(b.question || r.title || "A builder asks a question"),
      link: typeof r.issue === "string" ? r.issue : null, yesDoes: "Your answer lets the builder go on.", howToUndo: "Comment again to change the answer.",
      stopsWork: true, createdAt: b.at ? Date.parse(b.at) || null : null, private: priv,
    } as RawQueueItem;
  });
}
/** Requests from agents that wait for a yes (runway 21, part 2). Rows come from `waitingAsks`. A private Space's request is not named: it carries no words of its own. */
export function askItems(rows: unknown): RawQueueItem[] {
  if (!Array.isArray(rows)) return [];
  const WHY: Record<string, WhyPerson> = { spend: "money", pay: "money", deploy: "deploy or settings", "change-setting": "deploy or settings", send: "sending something out", publish: "sending something out", delete: "live data" };
  return rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && typeof r.id === "string").map((r) => {
    const priv = r.private !== false;
    return {
      id: `bigask:${String(r.id)}`, kind: "question", what: priv ? "An agent asks for a yes" : `${cleanText(r.agent, 40)} asks to ${cleanText(r.action, 40)} on ${cleanText(r.target, 80)}`,
      link: priv ? null : linkOf(r.link), yesDoes: "Lets that one action run once, on that target.", howToUndo: "A no, or letting it run out in 24 hours, keeps it from running.",
      stopsWork: true, deadlineAt: typeof r.expiresAt === "number" ? r.expiresAt : null, createdAt: typeof r.createdAt === "number" ? r.createdAt : null,
      risk: "high", private: priv, whyPerson: WHY[String(r.action)] ?? "a choice about the product",
    } as RawQueueItem;
  });
}
/** A sign-in that ran out: one line each. `names` is what ran out ("GitHub", "Nexus Sprints"). */
export function signInItems(names: unknown): RawQueueItem[] {
  if (!Array.isArray(names)) return [];
  return names.filter((n): n is string => typeof n === "string" && !!n.trim()).map((n) => ({
    id: `signin:${cleanText(n, 40).toLowerCase()}`, kind: "expired sign-in", what: `${cleanText(n, 40)} sign-in ran out`,
    yesDoes: "Signing in again lets Harbor read it.", howToUndo: "Sign out there to cut Harbor off.", stopsWork: true, risk: "medium",
  }));
}

/** The list as the Bridge carries it: no private item, no owner, plain data only. */
export function bridgeView(list: ReviewQueue): { status: ReviewQueue["status"]; items: QueueItem[]; unreadable: string[]; notOnRecord: string[]; hidden: number } {
  const items = list.items.filter((i) => !i.private); // `hidden` says how many private ones wait, and nothing else about them
  return { status: list.status, items, unreadable: list.unreadableSources, notOnRecord: list.notOnRecord, hidden: list.skippedPrivateCount + list.items.length - items.length };
}

/**
 * `@LLD Agent my list`. A person gets their own list (what they put off stays out). An agent gets the list with no private
 * item. This only reads: there is no way to clear a line from here. Never throws.
 */
export function myListText(sources: unknown, now: number, asker: Actor & { later?: unknown }): string {
  try {
    const agent = asker.kind === "agent" || asker.isAgent === true || /\bagent\b/i.test(asker.name ?? "");
    const base = merge(sources, now, agent ? null : asker.name);
    return queueText(agent ? base : applyLater(base, asker.later, now));
  } catch {
    return "Could not read the list. That is not the same as nothing waiting.";
  }
}

/** Format at most 14 lines for a phone, listing unread sources at the top and how many more wait. */
export function queueText(list: ReviewQueue): string {
  if (!list || !Array.isArray(list.items) || (list.status === "could not read" && list.unreadableSources.length === 0 && list.items.length === 0)) return "could not read queue";
  const lines: string[] = [];
  if (list.unreadableSources.length > 0) {
    lines.push(`Could not read: ${list.unreadableSources.join(", ")}`);
  }
  if ((list.notOnRecord ?? []).length > 0) lines.push(`Not on record: ${list.notOnRecord.join(", ")}`);
  if (list.skippedPrivateCount > 0) lines.push(`${list.skippedPrivateCount} more in a private Space, not shown here.`);
  if (list.items.length === 0) {
    if (!list.skippedPrivateCount) lines.push(list.unreadableSources.length > 0 ? "Nothing in the rest. The list is not complete." : "nothing found waiting for a person.");
    return lines.slice(0, MAX_PHONE_LINES).join("\n");
  }
  lines.push(`Waiting for a person: ${countWord(list)}`);
  const reserveFooter = list.items.length > MAX_PHONE_LINES - lines.length ? 1 : 0;
  const maxItems = Math.max(0, MAX_PHONE_LINES - lines.length - reserveFooter);
  const shown = list.items.slice(0, maxItems);
  for (const [idx, item] of shown.entries()) {
    lines.push(
      `${idx + 1}. [${item.placedBy}] ${item.what}: ${item.why}. Yes: ${item.yesDoes}. Undo: ${item.howToUndo}. (${item.proof}; decide: ${item.whoMayDecide.join("/") || "not on record"})`,
    );
  }
  const remaining = list.items.length - shown.length;
  if (remaining > 0) lines.push(`... and ${remaining} more`);
  return lines.slice(0, MAX_PHONE_LINES).join("\n");
}
