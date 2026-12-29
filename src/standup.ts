// Morning standup from real records (runway 270, #250).
//
// One message a day in #team, after the daily intake job: what waits for Connor, what is blocked and why,
// what is in progress, and what merged since the last standup. Plain code over GitHub issues and pull
// requests and Harbor's own items/pulls tables. No model call. Nothing here writes to GitHub.
// IntakeBrain (src/intake.ts) reads the records, posts the message and keeps the once-a-day marks.

import { KIND_WORDS, type FlagTask } from "./task-flags";

export const STANDUP_MAX_LINES = 10;
export const REVIEW_OLD_MS = 2 * 86_400_000; // in review this long goes first, with its age
export const STALE_MS = 3 * 86_400_000; // in progress with no news this long is stale
const HOUR = 3_600_000;
const DAY = 86_400_000;

// Claims of the day run one at a time inside this instance, so two runs at once cannot both claim it.
let claimChain: Promise<unknown> = Promise.resolve();
export function inClaimOrder<T>(fn: () => Promise<T>): Promise<T> {
  const run = claimChain.then(fn, fn);
  claimChain = run.catch(() => {});
  return run;
}

export interface StandupPull {
  repo: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
  state: "open" | "closed" | "merged";
  /** When the pull request was opened (GitHub created_at), ms. */
  createdAt: number | null;
  mergedAt: number | null;
  /** Checks conclusion when Harbor recorded one ("success", "failure", …); null when not known. */
  checks: string | null;
  issue: number | null;
  private: boolean;
}

export interface StandupIssue {
  repo: string;
  number: number;
  title: string;
  url: string;
  labels: string[];
  createdAt: number | null;
  updatedAt: number | null;
  dueAt: number | null;
  body: string;
  assignees: string[];
  /** Filed from a private Space: only its number may be shown. */
  private?: boolean;
}

/** A Harbor card or spec. */
export interface StandupCard {
  id: string;
  title: string;
  status: string;
  createdAt: number | null;
  private: boolean;
  issue: number | null;
  repo: string | null;
  spaceId: string | null;
  rootId: string | null;
  /** items.build state: failed, blocked, retrying, closed … */
  buildState: string | null;
  buildReason: string | null;
}

export interface StandupInput {
  now: number;
  /** When the last standup was posted, ms; null on the first one (then "since" is the last day). */
  since: number | null;
  pulls: StandupPull[] | null; // null = GitHub could not be read
  issues: StandupIssue[] | null;
  cards: StandupCard[];
  boardUrl: string;
  dateLabel: string;
  /** #251: open task flags (quiet, stuck, finished with no record). Omitted = none. */
  flags?: FlagTask[];
}

export interface StandupNote { key: string; spaceId: string; rootId: string; body: string }

export interface StandupResult {
  text: string;
  notes: StandupNote[];
  fingerprint: string;
  empty: boolean;
  /** How many things wait for Connor, private ones counted. Null when GitHub could not be read. */
  waiting: number | null;
}

/** The Central calendar day, YYYY-MM-DD. One standup per such day, so a clock change never makes two. */
export function centralDay(now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** The hour of the day in Central time, 0 to 23. */
export const centralHour = (now: number): number => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23" }).format(new Date(now)));

export function centralDateLabel(now: number): string {
  return new Date(now).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Chicago" });
}

/** One line of text, safe inside markdown: no line breaks, no link or mention syntax, short. */
export function clean(s: unknown, max = 70): string {
  const t = String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/[\[\]<>`@*_~|]/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

export function age(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  if (ms < 3 * DAY) return `${Math.floor(ms / HOUR)}h`;
  return `${Math.floor(ms / DAY)}d`;
}

const repoName = (repo: string) => repo.split("/")[1] || repo;

/** The agent that owns an issue: its engine label, else an assignee, else the Claude builder (no engine label = Claude). */
export function ownerOf(issue: StandupIssue): string {
  const engines = issue.labels.filter((l) => l.startsWith("engine:")).map((l) => l.slice(7)).filter(Boolean);
  if (engines.length === 1) return engines[0]!;
  if (engines.length > 1) return engines.join("/");
  if (issue.assignees.length) return issue.assignees[0]!;
  return "claude";
}

// A next step is written when the body says so, or still has an unticked box or a "What to build" part (every train issue and GOAL).
const NEXT_STEP = /(^|\n)\s*(?:(?:[-*]\s*)?(?:\*\*)?next(?:\s+steps?)?(?:\*\*)?\s*[:\-–]|[-*]\s*\[ \]\s*\S|#+\s*(?:what to build|next steps?)\b)/i;
const BLOCK_REASON = /(?:blocked(?:\s+by|\s+on)?|waiting\s+(?:for|on)|reason)\s*[:\-–]?\s*([^\n]{3,120})/i;

function issueName(i: { repo: string; number: number; title: string; private?: boolean }): string {
  if (i.private) return `${repoName(i.repo)} #${i.number} (private card)`;
  return `${repoName(i.repo)} #${i.number} ${clean(i.title)}`.trim();
}

interface Line { text: string; key: string }

/** Build the morning message and the per-task notes. Pure: same input, same output. */
export function buildStandup(input: StandupInput): StandupResult {
  const { now } = input;
  const since = input.since ?? now - DAY;
  const pullsKnown = input.pulls !== null;
  const issuesKnown = input.issues !== null;
  const pulls = input.pulls ?? [];
  const cards = input.cards;
  // A private card's issue is private wherever it shows: waiting, blocked or in progress.
  const issues = (input.issues ?? []).map((i) => ({ ...i, private: !!i.private || cards.some((c) => c.private && c.issue === i.number && (c.repo ?? i.repo) === i.repo) }));

  const openPulls = pulls.filter((p) => p.state === "open" && !p.draft);
  const pullForIssue = (repo: string, n: number) => openPulls.find((p) => p.repo === repo && p.issue === n);

  // 1. Waiting for Connor
  const waiting: { line: Line; old: boolean; ageMs: number }[] = [];
  for (const p of openPulls) {
    if (p.private) continue;
    if (p.checks && p.checks !== "success" && p.checks !== "pending") continue; // not green: blocked below
    const ageMs = p.createdAt ? now - p.createdAt : 0;
    const old = !!p.createdAt && ageMs >= REVIEW_OLD_MS;
    const green = p.checks === "success" ? "green, " : p.checks === "pending" ? "checks running, " : "";
    waiting.push({
      old, ageMs,
      line: { key: `pr:${p.repo}#${p.number}`, text: `- PR ${repoName(p.repo)} #${p.number} ${clean(p.title)}: ${green}in review${p.createdAt ? ` ${age(ageMs)}` : ""}${old ? " (2 days or more)" : ""} · ${p.url}` },
    });
  }
  for (const i of issues) {
    if (!i.labels.includes("needs-human")) continue;
    waiting.push({ old: false, ageMs: 0, line: { key: `nh:${i.repo}#${i.number}`, text: `- ${issueName(i)}: needs a person (needs-human)${i.private ? "" : ` · ${i.url}`}` } });
  }
  let privateWaiting = 0;
  for (const c of cards) {
    if (c.status !== "posted" && c.status !== "spec") continue;
    if (c.private) { privateWaiting++; continue; }
    const what = c.status === "spec" ? "spec to approve" : "card to decide";
    waiting.push({ old: false, ageMs: 0, line: { key: `card:${c.id}`, text: `- ${clean(c.title)}: ${what}${c.createdAt ? `, waiting ${age(now - c.createdAt)}` : ""}` } });
  }
  waiting.sort((a, b) => Number(b.old) - Number(a.old) || (a.old && b.old ? b.ageMs - a.ageMs : 0));

  // 2. Blocked, and why
  const blocked: Line[] = [];
  const blockedKeys = new Set<string>();
  for (const p of openPulls) {
    if (p.private || !p.checks || p.checks === "success" || p.checks === "pending") continue;
    blocked.push({ key: `pr:${p.repo}#${p.number}`, text: `- PR ${repoName(p.repo)} #${p.number} ${clean(p.title)}: checks ${clean(p.checks, 20)} · ${p.url}` });
    if (p.issue) blockedKeys.add(`${p.repo}#${p.issue}`);
  }
  for (const c of cards) {
    if (c.status !== "promoted" || (c.buildState !== "failed" && c.buildState !== "blocked")) continue;
    const k = c.repo && c.issue ? `${c.repo}#${c.issue}` : `card:${c.id}`;
    if (blockedKeys.has(k)) continue;
    blockedKeys.add(k);
    const reason = c.private ? "reason kept in its own thread" : c.buildReason ? clean(c.buildReason, 80) : "no reason written";
    const name = c.private ? "A private card's build" : c.issue ? `${repoName(c.repo ?? "")} #${c.issue} ${clean(c.title)}`.trim() : clean(c.title);
    blocked.push({ key: k, text: `- ${name}: builder ${c.buildState}, ${reason}` });
  }
  for (const i of issues) {
    if (!i.labels.includes("blocked") || i.labels.includes("needs-human")) continue;
    const k = `${i.repo}#${i.number}`;
    if (blockedKeys.has(k)) continue;
    blockedKeys.add(k);
    const m = i.body.match(BLOCK_REASON);
    const why = m ? clean(m[1], 80) : "no reason written";
    blocked.push({ key: k, text: i.private ? `- ${issueName(i)}: reason kept in its own thread` : `- ${issueName(i)}: ${why} · ${i.url}` });
  }

  // 3. In progress, stale work, and each agent's state
  const progress: Line[] = [];
  const notes: StandupNote[] = [];
  const agentTasks = new Map<string, { working: number; waiting: number }>();
  const bump = (agent: string, kind: "working" | "waiting") => {
    const a = agentTasks.get(agent) ?? { working: 0, waiting: 0 };
    a[kind]++;
    agentTasks.set(agent, a);
  };
  const cardFor = (repo: string, n: number) => cards.find((c) => c.issue === n && (c.repo ?? repo) === repo);
  for (const i of issues) {
    const agent = ownerOf(i);
    if (i.labels.includes("needs-human")) { bump(agent, "waiting"); continue; }
    if (!i.labels.includes("building")) {
      if (i.labels.includes("ready")) bump(agent, "waiting");
      continue;
    }
    const k = `${i.repo}#${i.number}`;
    if (blockedKeys.has(k) || pullForIssue(i.repo, i.number)) { bump(agent, "waiting"); continue; }
    bump(agent, "working");
    const card = cardFor(i.repo, i.number);
    const missing: string[] = [];
    if (i.updatedAt && now - i.updatedAt >= STALE_MS) missing.push(`no news for ${age(now - i.updatedAt)}`);
    if (!NEXT_STEP.test(i.body)) missing.push("no next step written");
    if (i.dueAt && i.dueAt < now) missing.push(`past its date (${centralDay(i.dueAt)})`);
    const name = issueName(i);
    const howLong = i.createdAt ? `, open ${age(now - i.createdAt)}` : "";
    progress.push({ key: k + (missing.length ? "!" : ""), text: `- ${agent}: ${name}${howLong}${missing.length ? ` · ⚠ ${missing.join(", ")}` : ""}` });
    if (missing.length && card?.spaceId && card.rootId) {
      notes.push({
        key: k, spaceId: card.spaceId, rootId: card.rootId,
        body: `🧭 Standup: ${repoName(i.repo)} #${i.number} is in progress and ${missing.join(", ")}. Please post where it stands and the next step in this thread.`,
      });
    }
  }
  const agents = [...agentTasks.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([a, t]) => `${a} ${t.working ? "working" : t.waiting ? "waiting" : "idle"}`);

  // 4. Done since the last standup
  const done: Line[] = pulls
    .filter((p) => p.state === "merged" && p.mergedAt !== null && p.mergedAt > since && !p.private)
    .sort((a, b) => (b.mergedAt ?? 0) - (a.mergedAt ?? 0))
    .map((p) => ({ key: `pr:${p.repo}#${p.number}`, text: `- ${repoName(p.repo)} #${p.number} ${clean(p.title)} · ${p.url}` }));

  // #251: one line per flagged task, kinds together. A private task shows its number only.
  const flagged: Line[] = (input.flags ?? []).map((t) => ({
    key: `${t.repo}#${t.number}:${[...t.kinds].sort().join("+")}`,
    text: `- ${t.private ? `${repoName(t.repo)} #${t.number} (private card)` : `${repoName(t.repo)} #${t.number} ${clean(t.title)}`.trim()}: ${t.kinds.map((k) => KIND_WORDS[k]).join(", ")}`,
  }));
  const fingerprint = JSON.stringify([
    waiting.map((w) => w.line.key + (w.old ? "!" : "")).sort(), blocked.map((b) => b.key).sort(), progress.map((p) => p.key).sort(), done.map((d) => d.key).sort(),
    privateWaiting, pullsKnown, issuesKnown, ...(flagged.length ? [flagged.map((f) => f.key).sort()] : []),
  ]);

  const head = `🧭 **Morning standup — ${input.dateLabel}**`;
  const nothing = !waiting.length && !privateWaiting && !blocked.length && !progress.length && !done.length && !flagged.length;
  if (nothing && pullsKnown && issuesKnown) {
    return { text: `${head}: nothing changed since yesterday.`, notes: [], fingerprint, empty: true, waiting: 0 };
  }

  // Every section keeps its title and its count. The lines left over are shared out, the first sections first.
  const known = pullsKnown && issuesKnown;
  const sections: { title: string; lines: string[]; unknown: boolean }[] = [
    { title: "Waiting for Connor", unknown: !known, lines: [...waiting.map((w) => w.line.text), ...(privateWaiting ? [`- ${privateWaiting} private card${privateWaiting === 1 ? "" : "s"} waiting (not named here)`] : [])] },
    { title: "Blocked", unknown: !known, lines: blocked.map((l) => l.text) },
    { title: "In progress", unknown: !issuesKnown, lines: progress.map((l) => l.text) },
    { title: "Done since the last standup", unknown: !pullsKnown, lines: done.map((l) => l.text) },
    ...(flagged.length ? [{ title: "Flagged tasks", unknown: false, lines: flagged.map((l) => l.text) }] : []),
  ];
  const agentsLine = agents.length && issuesKnown ? 1 : 0;
  let room = STANDUP_MAX_LINES - 1 - sections.length - agentsLine;
  const show = sections.map(() => 0);
  for (let moved = true; moved && room > 0;) {
    moved = false;
    for (const [i, sec] of sections.entries()) if (room > 0 && !sec.unknown && show[i]! < sec.lines.length) { show[i]!++; room--; moved = true; }
  }
  const body: string[] = [];
  let hidden = 0;
  for (const [i, sec] of sections.entries()) {
    body.push(sec.unknown ? `**${sec.title}:** unknown (GitHub could not be read)` : sec.lines.length ? `**${sec.title}** (${sec.lines.length})` : `**${sec.title}:** none`);
    if (!sec.unknown) { body.push(...sec.lines.slice(0, show[i])); hidden += sec.lines.length - show[i]!; }
  }
  if (agentsLine) body.push(`Agents: ${agents.join(" · ")}`);
  const text = [head, ...body, ...(hidden ? [`… and ${hidden} more · [board](${input.boardUrl})`] : [])].join("\n");
  return { text, notes, fingerprint, empty: false, waiting: known ? waiting.length + privateWaiting : null };
}
