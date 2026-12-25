/**
 * T01 · Hand-off notes post themselves into Harbor (runway 67, 88).
 *
 * When a train issue gets the `building` label and carries `engine:grok` or `engine:gemini`, Harbor posts
 * it once in the team Space as a mention of that agent member (Rowboat's link token, see requestText in
 * src/hub.ts). Rowboat turns a mention by an agent member into an invocation for the mentioned agent
 * (apps/harbor/packages/server/src/core/invocations.ts, refused only for a personal agent that is not
 * the author's, no shared space, or past AGENT_HOP_LIMIT). This file holds the pure decisions;
 * IntakeBrain (src/intake.ts) makes the calls and keeps the once-per-issue record.
 */

import { AGENT_RECORDS, assertRecords, type AgentRecord } from "./agent-records";

export type TrainEngine = "grok" | "gemini";

export interface TrainIssue { number: number; title: string; url: string }
export interface TrainMember { id: string; displayName: string; kind?: string; personal?: boolean }

const ENGINES: TrainEngine[] = ["grok", "gemini"];

const labelNames = (labels: unknown): string[] =>
  (Array.isArray(labels) ? labels : []).map((l) => String((l as { name?: unknown })?.name ?? "").toLowerCase());

/** The engine to notify for an `issues` `labeled` webhook, or null. Needs `building` plus exactly one grok/gemini engine label. */
export function trainEngine(payload: Record<string, any>): { engine: TrainEngine; issue: TrainIssue } | null {
  if (payload.action !== "labeled") return null;
  const issue = payload.issue as { number?: number; title?: string; html_url?: string; state?: string; pull_request?: unknown; labels?: unknown } | undefined;
  if (!issue || typeof issue.number !== "number" || issue.pull_request || issue.state === "closed") return null;
  const added = String(payload.label?.name ?? "").toLowerCase();
  if (added !== "building" && !added.startsWith("engine:")) return null;
  const names = labelNames(issue.labels);
  if (!names.includes("building")) return null;
  const engines = ENGINES.filter((e) => names.includes(`engine:${e}`));
  if (engines.length !== 1) return null;
  return { engine: engines[0]!, issue: { number: issue.number, title: String(issue.title ?? ""), url: String(issue.html_url ?? "") } };
}

/**
 * The agent member that builds for an engine: a member whose name contains it (never a person). Gemini has two seats. The
 * Gemini app researches and answers but can't open a repo (23 Dec, #158), so builds go to the Antigravity member when there is one.
 */
export function engineMember(members: TrainMember[], engine: string, records: AgentRecord[] = AGENT_RECORDS): TrainMember | null {
  if (records !== AGENT_RECORDS) assertRecords(records);
  const mine = records.filter((r) => r.engine === engine);
  mine.sort((a, b) => Number(!!b.work?.includes("code")) - Number(!!a.work?.includes("code"))); // the one that takes code first
  const agents = members.filter((m) => m.kind !== "person" && m.kind !== "human");
  for (const r of mine) {
    const hit = agents.find((m) => r.names.some((n) => m.displayName.toLowerCase().includes(n.trim().toLowerCase())));
    if (hit) return hit;
  }
  return null;
}

/**
 * Why Rowboat would refuse Harbor's mention of this member, or null. A personal agent answers only its owner, and Harbor's
 * agent is not the owner, so the post would sit there refused (22 Dec, #157 to #159). Its owner switches it on its page.
 */
export function handoffBlock(m: TrainMember): string | null {
  return m.personal === true ? `${m.displayName} is set to Personal, so only its owner can ask it. Its owner opens Agents, taps ${m.displayName}, and under "Who can use it" picks Channel` : null;
}

/** Rowboat's mention token is a link: [@Name](#member:<id>) (SPEC.md §7 Mentions). */
export function mentionToken(m: TrainMember): string {
  return `[@${m.displayName.replace(/[\[\]]/g, "")}](#member:${m.id})`;
}

/** The post: mention, issue number, title, link and where the patch goes. */
export function trainPost(member: TrainMember, issue: TrainIssue): string {
  const title = issue.title.replace(/\s+/g, " ").trim();
  return `${mentionToken(member)} train issue #${issue.number} is building: **${title}**\n${issue.url}\nConnor approved this batch, so it needs no second yes. Return one patch back in this thread. Harbor's builder opens the pull request with \`Closes #${issue.number}\`; you never push, merge or deploy.`;
}

/** The record that keeps a repeated webhook from posting twice. */
export const trainKey = (repo: string, n: number) => `train:${repo.toLowerCase()}#${n}`;
