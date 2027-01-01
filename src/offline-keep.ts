/**
 * Offline keep rules (runway 310, part 1).
 *
 * Pure code: no network, no model, no clock (the caller passes now in ms).
 * Nothing in Harbor calls this yet.
 *
 * Fields on an item, one name each:
 *   id, kind ("waiting" | "spec" | "thread" | "map"), owner, private,
 *   size (bytes), lastReadAt, copiedAt, secret, keepOffline
 * Times are milliseconds since 1970 UTC. lastReadAt may be missing or null.
 *
 * plan(person, items, limits, now) -> { keep, drop }, each entry { id, reason }.
 * Order: waiting for this person, then marked keepOffline, then newest (latest of
 * lastReadAt and copiedAt). Stop at limits.maxBytes; never cut an item in half.
 * Private items only for their owner; secret items never; older than seven days
 * never unless marked keepOffline.
 *
 * onSignOut(copies, person) returns the copies to delete. A copy says for whom it was
 * kept (keptFor), which is not the owner of the card: a teammate's card kept for me goes
 * when I sign out. No keptFor: deleted too. A list that can't be read gives null, and
 * then the caller deletes everything.
 *
 * ageWords(copiedAt, now, tz) gives "now", "12 minutes ago", "yesterday at
 * 14:05", "3 days ago"; future or missing time is "time not known".
 *
 * mayAct(kind): with no signal "read", "write-idea", "write-message" and "vote"
 * are allowed. "merge", "deploy", "spending", "sign-in" and "settings" are not,
 * each with one plain line. Anything else is not allowed.
 */

export type OfflineKind = "waiting" | "spec" | "thread" | "map";

export interface OfflineItem {
  id: string;
  kind: OfflineKind;
  owner: string;
  private: boolean;
  size: number;
  lastReadAt?: number | null;
  copiedAt: number;
  secret?: boolean;
  keepOffline?: boolean;
}

export interface OfflineLimits {
  maxBytes: number;
}

export interface OfflineDecision {
  id: string;
  reason: string;
}

export interface OfflinePlan {
  keep: OfflineDecision[];
  drop: OfflineDecision[];
}

export interface OfflineCopy {
  id: string;
  /** The person who was signed in when it was kept. Not the owner of the card. */
  keptFor?: string | null;
}

export type OfflineAct =
  | "read"
  | "write-idea"
  | "write-message"
  | "vote"
  | "merge"
  | "deploy"
  | "spending"
  | "sign-in"
  | "settings";

export type ActAnswer = { allowed: true } | { allowed: false; line: string };

const DAY_MS = 86_400_000;
const KEEP_MS = 7 * DAY_MS;
const KINDS: readonly OfflineKind[] = ["waiting", "spec", "thread", "map"];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function plan(
  person: string,
  items: readonly OfflineItem[],
  limits: OfflineLimits,
  now: number,
): OfflinePlan {
  const keep: OfflineDecision[] = [];
  const drop: OfflineDecision[] = [];
  if (!Array.isArray(items)) {
    drop.push({ id: "", reason: "could not read items" });
    return { keep, drop };
  }
  type Row = { item: OfflineItem; rank: number; recency: number };
  const rows: Row[] = [];
  const nowOk = isNum(now);
  for (const raw of items as unknown[]) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      drop.push({ id: "", reason: "could not read item" });
      continue;
    }
    const it = raw as Partial<OfflineItem>;
    if (typeof it.id !== "string" || it.id.length === 0) {
      drop.push({ id: "", reason: "id not on record" });
      continue;
    }
    const id = it.id;
    const bad = (reason: string) => drop.push({ id, reason });
    if (!KINDS.includes(it.kind as OfflineKind)) {
      bad(typeof it.kind === "string" ? "unknown kind" : "kind not on record");
      continue;
    }
    if (typeof it.owner !== "string" || it.owner.length === 0) {
      bad("owner not on record");
      continue;
    }
    if (typeof it.private !== "boolean") {
      bad("private mark not on record");
      continue;
    }
    if (!isNum(it.size) || it.size < 0) {
      bad("size not on record");
      continue;
    }
    if (!isNum(it.copiedAt)) {
      bad("copy time not on record");
      continue;
    }
    if (!nowOk) {
      bad("time not known");
      continue;
    }
    if (it.copiedAt > now) {
      bad("copy time is in the future");
      continue;
    }
    if (it.secret === true) {
      bad("holds a secret");
      continue;
    }
    if (it.private && it.owner !== person) {
      bad("private to another person");
      continue;
    }
    const marked = it.keepOffline === true;
    if (!marked && now - it.copiedAt > KEEP_MS) {
      bad("older than seven days");
      continue;
    }
    const last = isNum(it.lastReadAt) && it.lastReadAt <= now ? it.lastReadAt : null;
    const recency = Math.max(it.copiedAt, last ?? it.copiedAt);
    const waiting = it.kind === "waiting" && it.owner === person;
    rows.push({ item: it as OfflineItem, rank: waiting ? 0 : marked ? 1 : 2, recency });
  }
  rows.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.recency - a.recency ||
      (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0),
  );
  if (!isNum(limits?.maxBytes) || limits.maxBytes < 0) {
    for (const r of rows) drop.push({ id: r.item.id, reason: "size limit not on record" });
    return { keep, drop };
  }
  let used = 0;
  let full = false;
  for (const r of rows) {
    // One item bigger than the whole limit must not empty the phone.
    if (r.item.size > limits.maxBytes) {
      drop.push({ id: r.item.id, reason: "bigger than the whole limit" });
      continue;
    }
    if (full || r.item.size > limits.maxBytes - used) {
      full = true;
      drop.push({ id: r.item.id, reason: "over the size limit" });
      continue;
    }
    used += r.item.size;
    keep.push({
      id: r.item.id,
      reason: r.rank === 0 ? "waits for this person" : r.rank === 1 ? "marked keep offline" : "newest kept",
    });
  }
  return { keep, drop };
}

export function onSignOut<T extends OfflineCopy>(copies: readonly T[], person: string): T[] | null {
  if (!Array.isArray(copies)) return null;
  const out: T[] = [];
  for (const copy of copies) {
    if (!copy || typeof copy !== "object") continue;
    if (!copy.keptFor || copy.keptFor === person) out.push(copy);
  }
  return out;
}

interface LocalParts {
  hh: string;
  mm: string;
  day: number;
}

function localParts(ms: number, tz: string): LocalParts | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    const y = Number(p.year);
    const mo = Number(p.month);
    const d = Number(p.day);
    if (![y, mo, d].every(Number.isFinite)) return null;
    return {
      hh: String(p.hour).padStart(2, "0"),
      mm: String(p.minute).padStart(2, "0"),
      day: Math.floor(Date.UTC(y, mo - 1, d) / DAY_MS),
    };
  } catch {
    return null;
  }
}

export function ageWords(copiedAt: number | null | undefined, now: number, tz: string): string {
  if (!isNum(copiedAt) || !isNum(now) || copiedAt > now) return "time not known";
  if (typeof tz !== "string" || tz.length === 0) return "time not known";
  const copied = localParts(copiedAt, tz);
  const current = localParts(now, tz);
  if (!copied || !current) return "time not known";
  if (copied.day === current.day) {
    const ms = now - copiedAt;
    if (ms < 60_000) return "now";
    if (ms < 3_600_000) {
      const m = Math.floor(ms / 60_000);
      return `${m} minute${m === 1 ? "" : "s"} ago`;
    }
    const h = Math.floor(ms / 3_600_000);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const days = current.day - copied.day;
  if (days === 1) return `yesterday at ${copied.hh}:${copied.mm}`;
  if (days > 1) return `${days} days ago`;
  return "time not known";
}

const MAY_READ_WRITE = new Set(["read", "write-idea", "write-message", "vote"]);
const REFUSED_LINES: Record<string, string> = {
  merge: "Merge needs a connection.",
  deploy: "Deploy needs a connection.",
  spending: "Spending needs a connection.",
  "sign-in": "Sign-in needs a connection.",
  settings: "Settings needs a connection.",
};

export function mayAct(kind: string): ActAnswer {
  if (MAY_READ_WRITE.has(kind)) return { allowed: true };
  if (Object.prototype.hasOwnProperty.call(REFUSED_LINES, kind)) {
    return { allowed: false, line: REFUSED_LINES[kind]! };
  }
  return { allowed: false, line: "This action is not allowed offline." };
}
