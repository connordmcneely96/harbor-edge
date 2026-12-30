/**
 * The Sunday proposal (runway 36, H3): under the week in numbers, what next week could hold, no more than the team really
 * finished lately. Pure code, no model. It proposes and does nothing else: no issue, no label, no approval.
 */
import type { SprintBuild, SprintEntry, SprintList, SprintState } from "./sprint-list";
import { median, type PullRow } from "./quality";

const DAY = 86_400_000, WEEK = 7 * DAY, MAX_LINES = 12;
export const PROPOSAL_WEEKS = 4;
const at = (s: string | null | undefined) => Date.parse(s ?? "") || 0;

/** Sprint numbers named in a pull request title such as "Loop limit (runway 268, part 1)" or "(runway 67, 88)". */
function runwayOf(title: string | undefined): string[] {
  const m = String(title ?? "").match(/\(runway ([^)]*)\)/i);
  return m ? [...new Set(m[1]!.replace(/part \d+/gi, "").match(/\b\d+[a-z]?\b/g) ?? [])] : [];
}

export interface Capacity {
  /** Different sprints with a merged build in each full week on record, oldest first (Monday to Sunday, UTC). */
  weeks: number[];
  /** How many sprints fit, or null when fewer than two weeks are on record. */
  fit: number | null;
  middle: number | null;
}

/**
 * The middle value of sprint builds merged per full week, over the last four full weeks. A week counts as on record from the
 * first week that has a sprint merge; weeks before that are no data, not zero. A middle that falls between two whole numbers
 * rounds down: a proposal never asks for more than was finished.
 */
export function capacityOf(rows: PullRow[], now: number): Capacity {
  const d = new Date(now), monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ((d.getUTCDay() + 6) % 7) * DAY;
  // Different sprints, not pull requests: one sprint often takes several, and fixes come under the same number.
  const first = monday - PROPOSAL_WEEKS * WEEK, done = Array.from({ length: PROPOSAL_WEEKS }, () => new Set<string>());
  for (const p of rows) {
    const t = at(p?.merged_at);
    if (!t || t < first || t >= monday || !runwayOf(p.title).length) continue;
    for (const n of runwayOf(p.title)) done[Math.floor((t - first) / WEEK)]!.add(n);
  }
  const counts = done.map((s) => s.size), start = counts.findIndex((n) => n > 0), weeks = start < 0 ? [] : counts.slice(start);
  const m = weeks.length >= 2 ? median(weeks) : null;
  return { weeks, fit: m === null ? null : Math.floor(m), middle: m };
}

export interface Pick { id: string; title: string }
export interface Proposal { fit: number | null; capacity: Capacity; picked: Pick[]; waiting: Pick[]; moreWaiting: number }

/** A name safe to post: one line, no mentions, links or markup, short. */
export function safeTitle(s: unknown): string {
  const t = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").replace(/[`*_~<>[\]()|\\]/g, "").replace(/@/g, "").replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  return [...t].slice(0, 60).join("");
}
const safeId = (s: unknown) => String(s ?? "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 12);

/** Work only a person can do ("Connor", "Kurt"): no engine is named, so it can't be built, only done. */
const byPerson = (s: SprintEntry) => !!String(s.who ?? "").trim() && !/claude|grok|gemini|antigravity/i.test(String(s.who));
/**
 * Harbor MVP sprints to do or part done, in the plan's own order. Not on hold, not being built (the state says so), not
 * already approved, and not named when they belong to a private Space. One that only waits for a person (its build issue is
 * open without `ready` or `building`) is left out and listed apart. Never reordered.
 */
export function proposalOf(list: SprintList, states: Record<string, SprintState>, builds: Record<string, SprintBuild[]>, rows: PullRow[], now: number, approved: ReadonlySet<string> = new Set()): Proposal {
  const capacity = capacityOf(rows, now), picked: Pick[] = [], waiting: Pick[] = [];
  const open = (s: SprintEntry) => !s.private && !s.privateSpace && !s.space && s.group === "harbor" && !approved.has(s.id) && (states[s.id] === "todo" || states[s.id] === "part");
  for (const s of list.sprints) {
    if (!open(s)) continue;
    const mine = builds[s.id] ?? [];
    if (byPerson(s) || mine.some((b) => b.state === "waiting")) { waiting.push({ id: safeId(s.id), title: safeTitle(s.title) }); continue; }
    if (capacity.fit !== null && picked.length < capacity.fit) picked.push({ id: safeId(s.id), title: safeTitle(s.title) });
  }
  return { fit: capacity.fit, capacity, picked, waiting: waiting.slice(0, 3), moreWaiting: Math.max(0, waiting.length - 3) };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const APPROVE = "A person approves each one on the Sprints screen; nothing is filed or started until then.";

/** At most 12 lines. */
export function proposalMessage(p: Proposal): string {
  const c = p.capacity, lines = ["⚓ **What next week can hold**"];
  if (p.fit === null) {
    lines.push(`- Nothing proposed: ${c.weeks.length ? "only one week" : "no week"} of sprint merges is on record, and two are needed to say what the team really finishes.`, APPROVE);
    return lines.join("\n");
  }
  const m = c.middle!;
  lines.push(`- ${plural(p.fit, "sprint")} fit: the middle of the last ${plural(c.weeks.length, "week")} of sprint merges (${c.weeks.join(", ")}) is ${m}${m === p.fit ? "" : `, rounded down to ${p.fit} so we never ask for more than was finished`}.`);
  if (!p.picked.length) lines.push(p.fit === 0 ? "- Nothing fits: no sprint was merged in the middle week." : "- No sprint is ready to propose: every open one is on hold, being built or waiting for a person.");
  const shown = p.picked.slice(0, 6);
  for (const s of shown) lines.push(`- ${s.id} ${s.title}`.trimEnd());
  if (p.picked.length > shown.length) lines.push(`- and ${p.picked.length - shown.length} more, in the plan's order`);
  if (p.waiting.length) lines.push(`- Left out only because it waits for a person: ${p.waiting.map((s) => s.id).join(", ")}${p.moreWaiting ? ` and ${p.moreWaiting} more` : ""}.`);
  lines.push(APPROVE);
  return lines.join("\n");
}

/** When the list or GitHub can't be read: say which one. Unread is never zero. */
export function proposalUnread(what: string): string {
  return `⚓ **What next week can hold**\n- Nothing proposed: ${what} could not be read. ${APPROVE}`;
}
