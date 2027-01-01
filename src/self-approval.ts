// Runway 161 (part 1): a yes only counts when a person gave it, never when an agent answered its own question.
// Pure code: no network, no model, no clock (caller passes timestamps in ms), no secrets.

export type AnswerChannel = "tap" | "message" | "connection";
export type AnswererKind = "a person" | "the asking agent" | "another agent" | "could not tell";

export const DEFAULT_TTL_MS = 24 * 3_600_000;
export const MAX_REPLAY_LINES = 12;

export interface ApprovalRequest {
  id: string;
  asker: string;
  askedAt: number;
  what: string;
  expiresAt?: number;
}

export interface ApprovalAnswer {
  id: string;
  requestId?: string;
  sender: string;
  channel: AnswerChannel | string;
  answeredAt: number;
  yes?: boolean;
  /** Optional connection owner identifier when channel is "connection". */
  connectionOwner?: string;
}

export interface PersonRecord {
  id: string;
  name?: string;
  isAgent?: boolean;
}

export type YesVerdict =
  | { counts: true; answerer: "a person"; reason: "Valid yes from a listed person." }
  | { counts: false; answerer: AnswererKind; reason: string };

export type ReachValue = string | "not known";

export interface BlastRadius {
  files: ReachValue;
  spaces: ReachValue;
  repos: ReachValue;
  people: ReachValue;
  money: ReachValue;
  outsideWorld: ReachValue;
}

export type ReplayEventKind = "request" | "answer" | "action" | "restart" | "other";

export interface ReplayEvent {
  at: number;
  kind: ReplayEventKind | string;
  label: string;
  requestId?: string;
  actor?: string;
  yes?: boolean;
  /** Set by the caller from countsAsYes(): a person gave this yes. An agent's "yes" opens nothing. */
  person?: boolean;
}

export interface ReplayLine {
  line: string;
  at: number;
  earlyAction: boolean;
}

// Strip invisible/control characters (including zero-width and bidi overrides) and fold compatibility chars.
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").replace(HIDDEN_CHARS, "").replace(/\s+/g, " ").trim();
}

function normId(value: unknown): string {
  return cleanText(value).toLowerCase();
}

function isFiniteTime(t: unknown): t is number {
  return typeof t === "number" && Number.isFinite(t);
}

function isChannel(value: unknown): value is AnswerChannel {
  const c = normId(value);
  return c === "tap" || c === "message" || c === "connection";
}

function normalizePeople(people: unknown): { readable: boolean; persons: Set<string>; agents: Set<string> } {
  if (!Array.isArray(people)) {
    return { readable: false, persons: new Set(), agents: new Set() };
  }
  const persons = new Set<string>();
  const agents = new Set<string>();
  for (const entry of people) {
    if (typeof entry === "string") {
      const id = normId(entry);
      if (id) persons.add(id);
    } else if (entry && typeof entry === "object") {
      const rec = entry as PersonRecord;
      const id = normId(rec.id);
      // Only the member id says who sent something. A display name can be typed by anyone, so it never makes a person.
      if (rec.isAgent === true) {
        if (id) agents.add(id);
      } else if (id) persons.add(id);
    }
  }
  return { readable: true, persons, agents };
}

/**
 * Determine who actually answered a request.
 * An answer arriving over an agent's own connection is never "a person", even if it carries a person's name.
 */
export function whoAnswered(
  request: ApprovalRequest | null | undefined,
  answer: ApprovalAnswer | null | undefined,
  people: readonly (string | PersonRecord)[] | null | undefined,
): AnswererKind {
  if (!request || typeof request !== "object" || !answer || typeof answer !== "object") {
    return "could not tell";
  }
  const askerId = normId(request.asker);
  const senderId = normId(answer.sender);
  const rawChannel = normId(answer.channel);
  if (!askerId || !senderId || !isChannel(rawChannel)) {
    return "could not tell";
  }
  const directory = normalizePeople(people);
  if (!directory.readable) {
    return "could not tell";
  }
  const connOwner = normId(answer.connectionOwner);
  // Rule: anything arriving through a connection is never "a person".
  if (rawChannel === "connection") {
    if (connOwner && connOwner === askerId) return "the asking agent";
    if (senderId === askerId) return "the asking agent";
    return "another agent";
  }
  if (senderId === askerId) {
    return "the asking agent";
  }
  if (directory.agents.has(senderId)) {
    return "another agent";
  }
  if (directory.persons.has(senderId)) {
    return "a person";
  }
  return "could not tell";
}

/**
 * True only when a listed person answered yes, strictly after the request,
 * for the exact same request id, and strictly before the request ran out.
 */
export function countsAsYes(
  request: ApprovalRequest | null | undefined,
  answer: ApprovalAnswer | null | undefined,
  people: readonly (string | PersonRecord)[] | null | undefined,
): YesVerdict {
  if (!request || typeof request !== "object") {
    return { counts: false, answerer: "could not tell", reason: "could not read the request." };
  }
  if (!answer || typeof answer !== "object") {
    return { counts: false, answerer: "could not tell", reason: "could not read the answer." };
  }
  if (!Array.isArray(people)) {
    return { counts: false, answerer: "could not tell", reason: "could not read the people list." };
  }
  const reqId = cleanText(request.id);
  if (!reqId) {
    return { counts: false, answerer: "could not tell", reason: "Request id is missing." };
  }
  const ansReqId = cleanText(answer.requestId);
  if (!ansReqId) {
    return { counts: false, answerer: whoAnswered(request, answer, people), reason: "Answer has no request id." };
  }
  if (ansReqId !== reqId) {
    return {
      counts: false,
      answerer: whoAnswered(request, answer, people),
      reason: `Answer is for a different request (${ansReqId}).`,
    };
  }
  if (!isFiniteTime(request.askedAt)) {
    return { counts: false, answerer: "could not tell", reason: "Request time is invalid." };
  }
  if (!isFiniteTime(answer.answeredAt)) {
    return { counts: false, answerer: "could not tell", reason: "Answer time is invalid." };
  }
  const answerer = whoAnswered(request, answer, people);
  if (answerer !== "a person") {
    if (normId(answer.channel) === "connection") {
      return { counts: false, answerer, reason: "Answer came through an agent connection, not a person." };
    }
    if (answerer === "the asking agent") {
      return { counts: false, answerer, reason: "The asking agent cannot approve its own request." };
    }
    if (answerer === "another agent") {
      return { counts: false, answerer, reason: "Another agent cannot approve this request." };
    }
    return { counts: false, answerer, reason: "Sender is not a listed person." };
  }
  if (answer.yes !== true) {
    return { counts: false, answerer, reason: "Answer was not a yes." };
  }
  if (answer.answeredAt <= request.askedAt) {
    return { counts: false, answerer, reason: "Answer is not after the request." };
  }
  const expiresAt = isFiniteTime(request.expiresAt) ? request.expiresAt : request.askedAt + DEFAULT_TTL_MS;
  if (answer.answeredAt >= expiresAt) {
    return { counts: false, answerer, reason: "Request had already expired when answered." };
  }
  return { counts: true, answerer: "a person", reason: "Valid yes from a listed person." };
}

const KNOWN_BLAST_RADIUS: ReadonlyMap<string, BlastRadius> = new Map([
  [
    "build", // what Harbor's own code allows: the builder opens one pull request, and only a person merges or deploys
    {
      files: "changes on a new branch",
      spaces: "not known",
      repos: "one pull request in the repo you pick",
      people: "not known",
      money: "not known",
      outsideWorld: "not known",
    },
  ],
  [
    "read",
    {
      files: "read only",
      spaces: "not known",
      repos: "not known",
      people: "not known",
      money: "not known",
      outsideWorld: "not known",
    },
  ],
  [
    "merge",
    {
      files: "repo files on main",
      spaces: "not known",
      repos: "target repository",
      people: "not known",
      money: "not known",
      outsideWorld: "not known",
    },
  ],
  [
    "deploy",
    {
      files: "live bundle",
      spaces: "all connected spaces",
      repos: "source repository",
      people: "all users of the service",
      money: "possible usage cost",
      outsideWorld: "public live service",
    },
  ],
  [
    "pay",
    {
      files: "not known",
      spaces: "not known",
      repos: "not known",
      people: "account holder and payee",
      money: "direct spend",
      outsideWorld: "external payment network",
    },
  ],
  [
    "delete",
    {
      files: "target files removed",
      spaces: "target space if specified",
      repos: "target repo if specified",
      people: "members who rely on target",
      money: "not known",
      outsideWorld: "not known",
    },
  ],
  [
    "publish",
    {
      files: "published content",
      spaces: "not known",
      repos: "not known",
      people: "public audience",
      money: "not known",
      outsideWorld: "public web",
    },
  ],
]);

/**
 * Describe what an action can reach.
 * Unknown reach is always "not known", never "none".
 */
export function blastRadius(action: unknown): BlastRadius {
  const key = normId(action).replace(/[\s_]+/g, "-");
  const found = KNOWN_BLAST_RADIUS.get(key);
  if (found) return { ...found };
  return {
    files: "not known",
    spaces: "not known",
    repos: "not known",
    people: "not known",
    money: "not known",
    outsideWorld: "not known",
  };
}

/**
 * Build a replay in time order, capped at 12 lines.
 * Any action that ran before a yes for its request is put first and marked. A yes counts only when a person gave it.
 */
export function replay(events: readonly ReplayEvent[] | null | undefined): string[] {
  if (!Array.isArray(events)) return ["could not read events"];
  if (events.length === 0) return ["nothing found"];
  const valid = events
    .filter((e): e is ReplayEvent => Boolean(e) && typeof e === "object" && isFiniteTime(e.at))
    .map((e, index) => ({
      event: e,
      index,
      kind: normId(e.kind) || "other",
      reqId: cleanText(e.requestId),
      label: cleanText(e.label) || "(no label)",
      actor: cleanText(e.actor),
    }));
  if (valid.length === 0) return ["could not read any valid event"];
  valid.sort((a, b) => a.event.at - b.event.at || a.index - b.index);

  // Track earliest valid yes per requestId.
  const firstYesAt = new Map<string, number>();
  for (const item of valid) {
    if (item.kind === "answer" && item.event.yes === true && item.event.person === true && item.reqId) {
      if (!firstYesAt.has(item.reqId)) {
        firstYesAt.set(item.reqId, item.event.at);
      }
    }
  }

  const lines: ReplayLine[] = valid.map((item) => {
    const isAction = item.kind === "action";
    const yesTime = item.reqId ? firstYesAt.get(item.reqId) : undefined;
    const earlyAction = isAction && (yesTime === undefined || item.event.at <= yesTime);
    const prefix = !earlyAction ? "" : yesTime === undefined ? "[NO YES ON RECORD] " : "[BEFORE YES] ";
    const who = item.actor ? ` by ${item.actor}` : "";
    const reqPart = item.reqId ? ` [${item.reqId}]` : "";
    return {
      at: item.event.at,
      earlyAction,
      line: `${prefix}${item.event.at} ${item.kind}${reqPart}: ${item.label}${who}`,
    };
  });

  // Put early actions strictly first, keeping chronological order inside each group.
  const early = lines.filter((l) => l.earlyAction);
  const rest = lines.filter((l) => !l.earlyAction);
  const ordered = [...early, ...rest];
  if (ordered.length <= MAX_REPLAY_LINES) {
    return ordered.map((l) => l.line);
  }
  const omitted = ordered.length - (MAX_REPLAY_LINES - 1);
  return [
    ...ordered.slice(0, MAX_REPLAY_LINES - 1).map((l) => l.line),
    `... (${omitted} more events omitted)`,
  ];
}
