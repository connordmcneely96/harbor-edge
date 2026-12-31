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
}

export interface ReviewQueue {
  status: "ok" | "nothing found" | "could not read";
  items: QueueItem[];
  unreadableSources: string[];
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
    return { status: "could not read", items: [], unreadableSources: [], skippedPrivateCount: 0, now: 0 };
  }
  if (sources.length === 0) {
    return { status: "nothing found", items: [], unreadableSources: [], skippedPrivateCount: 0, now };
  }
  const viewerClean = cleanText(viewer ?? "", 100) || null;
  const unreadableSources: string[] = [];
  const byKey = new Map<string, QueueItem>();
  let skippedPrivateCount = 0;

  for (const rawSource of sources) {
    if (!rawSource || typeof rawSource !== "object") {
      unreadableSources.push("unknown source");
      continue;
    }
    const src = rawSource as QueueSource;
    const srcName = cleanText(src.name, 80) || "unnamed source";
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
        if (item.risk === "high") existing.risk = "high";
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
      const whoMayDecide = Array.isArray(item.whoMayDecide)
        ? [...new Set(item.whoMayDecide.map((w) => cleanText(w, 80)).filter(Boolean))]
        : [];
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
    status: items.length === 0 && unreadableSources.length === 0 ? "nothing found" : "ok",
    items,
    unreadableSources: [...new Set(unreadableSources)].sort(),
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
      ? { name: cleanText(who, 80), kind: "person" }
      : { name: cleanText(who?.name, 80), kind: who?.kind, isAgent: who?.isAgent };
  if (!actor.name) return { ok: false, reason: "no person named", queue: list };
  if (actor.kind === "agent" || actor.isAgent === true || /\bagent\b/i.test(actor.name)) {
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

/** Format at most 14 lines for a phone, listing unread sources at the top and how many more wait. */
export function queueText(list: ReviewQueue): string {
  if (!list || list.status === "could not read") return "could not read queue";
  const lines: string[] = [];
  if (list.unreadableSources.length > 0) {
    lines.push(`Could not read: ${list.unreadableSources.join(", ")}`);
  }
  if (list.items.length === 0) {
    lines.push("nothing found waiting for a person.");
    return lines.slice(0, MAX_PHONE_LINES).join("\n");
  }
  lines.push(`Waiting for a person: ${list.items.length}`);
  const reserveFooter = list.items.length > MAX_PHONE_LINES - lines.length ? 1 : 0;
  const maxItems = Math.max(0, MAX_PHONE_LINES - lines.length - reserveFooter);
  const shown = list.items.slice(0, maxItems);
  for (const [idx, item] of shown.entries()) {
    lines.push(
      `${idx + 1}. [${item.placedBy}] ${item.what} (${item.proof}; decide: ${item.whoMayDecide.join("/") || "not on record"})`,
    );
  }
  const remaining = list.items.length - shown.length;
  if (remaining > 0) lines.push(`... and ${remaining} more`);
  return lines.slice(0, MAX_PHONE_LINES).join("\n");
}
