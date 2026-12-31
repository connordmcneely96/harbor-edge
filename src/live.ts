/**
 * Agents at work (runway 302 / 649T): what each run is doing now, step by step, read from the builder's own progress comment
 * on GitHub. The builder keeps a checklist there and ticks it off; Harbor shows that list and invents nothing.
 *
 * This file holds the pure decisions; IntakeBrain (src/intake.ts) makes the calls.
 */

import { AGENT_RECORDS, looksLikeKey, type AgentRecord } from "./agent-records";

export interface Step { done: boolean; text: string }
export type RunState = "working" | "quiet" | "done" | "failed" | "blocked";
export interface Run { repo: string; number: number; state: RunState; steps: Step[]; took: string | null; run: string | null; startedAt: number; updatedAt: number; title: string | null; link: string; pull: number | null; open: boolean; log?: string }

/** The one GitHub account the builder writes from. The repo is public, so a look-alike name must not count. */
const BUILDER = "claude[bot]";
/** The workflow stops a run at 60 minutes. A "working" note older than this belongs to a run that died without saying so. */
export const RUN_LIMIT_MS = 65 * 60_000;
/** Finished runs stay on the screen this long. */
export const KEEP_DONE_MS = 24 * 3_600_000;

export interface GhComment { user?: { login?: string; type?: string } | null; body?: string | null; created_at?: string; updated_at?: string; issue_url?: string }

const plain = (s: string) => s.replace(/<[^>]*>/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]{1,3}/g, "").replace(/\s+/g, " ").trim();

/** The checklist in a progress comment, in its own order. */
export function stepsOf(body: string): Step[] {
  const out: Step[] = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    const m = fenced ? null : /^\s*[-*] \[([ xX])\] (.+)$/.exec(line);
    const text = m ? plain(m[2]!).slice(0, 200) : "";
    if (text) out.push({ done: m![1] !== " ", text });
    if (out.length === 40) break;
  }
  return out;
}

/** One progress comment as a run, or null when it is not the builder's. */
export function runOf(repo: string, c: GhComment, now: number): Run | null {
  const body = c.body ?? "", number = Number(/\/issues\/(\d+)$/.exec(c.issue_url ?? "")?.[1]);
  if (c.user?.login !== BUILDER || c.user.type !== "Bot" || !number) return null;
  const run = new RegExp(`\\]\\(https://github\\.com/${repo.replace(/[.]/g, "\\.")}/actions/runs/(\\d{1,20})\\)`).exec(body)?.[1] ?? null;
  const head = /^\*\*Claude (encountered an error|finished)/.exec(body);
  if (!head && !run) return null; // some other note, not a run
  const startedAt = Date.parse(c.created_at ?? "") || 0, updatedAt = Date.parse(c.updated_at ?? "") || startedAt;
  return {
    repo, number, run, startedAt, updatedAt, steps: stepsOf(body), took: head ? /(?: in| after) ([0-9hms ]+?)\*\*/.exec(body)?.[1]?.trim() ?? null : null,
    state: head ? (head[1] === "finished" ? "done" : "failed") : now - startedAt > RUN_LIMIT_MS ? "quiet" : "working",
    title: null, link: `https://github.com/${repo}/issues/${number}`, pull: null, open: true,
  };
}

/** The newest run on each issue or pull request: working first, then the ones that stopped, then the last day's finished ones. */
export function newestRuns(runs: Run[], now: number): Run[] {
  const last = new Map<string, Run>();
  for (const r of runs) { const k = `${r.repo}#${r.number}`, had = last.get(k); if (!had || r.startedAt > had.startedAt) last.set(k, r); }
  const rank = (r: Run) => (r.state === "working" ? 0 : r.state === "done" ? 2 : 1);
  return [...last.values()].filter((r) => r.state === "working" || now - r.updatedAt < KEEP_DONE_MS).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

export interface GhIssue { number: number; title?: string; state?: string; html_url?: string; updated_at?: string; labels?: (string | { name?: string })[]; pull_request?: unknown; body?: string | null }

/** Work handed to another engine: an open issue with `building` and one `engine:` label. It has no live steps: that engine works on its own side. */
export function heldBy(repo: string, issues: GhIssue[]): { repo: string; number: number; title: string; engine: string; link: string }[] {
  return issues.flatMap((i) => {
    const names = (i.labels ?? []).map((l) => String(typeof l === "string" ? l : l?.name ?? "").toLowerCase());
    const engines = names.filter((n) => n.startsWith("engine:")).map((n) => n.slice(7));
    return i.state === "open" && !i.pull_request && names.includes("building") && engines.length === 1 && engines[0] !== "claude"
      ? [{ repo, number: i.number, title: String(i.title ?? ""), engine: engines[0]!, link: `https://github.com/${repo}/issues/${i.number}` }] : [];
  });
}

const REACH: Record<AgentRecord["reach"], string> = {
  builder: "Starts when you mention it", webhook: "Woken the moment you mention it", email: "Gets an email when you mention it",
  api: "Looks once an hour, and starts on a mention once its key is set",
  poll: "Looks for work on its own schedule", door: "Comes in by itself",
};
export interface Crew { id: string; names: string[]; engine: string; reach: string; work: string[]; state: "working" | "asked" | "quiet" | "ready" | "unseen"; line: string }

/** Each agent Harbor has a record for, with the state Harbor can prove. "ready" means nothing is known to be wrong, no more; "unseen" means Harbor has no way to tell. */
export function crewOf(runs: Run[], held: { engine: string; number: number }[], seats: { id: string; ok: boolean; line: string }[], records: AgentRecord[] = AGENT_RECORDS): Crew[] {
  return records.map((r) => {
    const base = { id: r.id, names: r.names, engine: r.engine, reach: REACH[r.reach], work: r.work ?? [] };
    if (r.reach === "builder") {
      const on = runs.filter((x) => x.state === "working").length;
      return { ...base, state: on ? "working" : "ready", line: on ? `Building ${on === 1 ? "one thing" : `${on} things`} now` : "Nothing running" };
    }
    // Gemini and Antigravity share an engine label; the label is Antigravity's (docs/delegation.md: code goes there).
    const has = r.work?.includes("code") || !records.some((o) => o !== r && o.engine === r.engine && o.work?.includes("code")) ? held.filter((h) => h.engine === r.engine) : [];
    const seat = seats.find((s) => s.id === r.engine && r.reach !== "poll" && r.reach !== "api");
    const said = seat ? seat.line.replace(/^\w+: /, "").replace(/^./, (c) => c.toUpperCase()) : "Harbor can't see its side";
    if (seat && !seat.ok) return { ...base, state: "quiet", line: said };
    if (has.length) return { ...base, state: "asked", line: `Has ${has.map((h) => `#${h.number}`).join(", ")}. Harbor sees it when the patch comes back` };
    return { ...base, state: !seat ? "unseen" : /waiting for an answer/.test(seat.line) ? "asked" : "ready", line: said };
  });
}

export const SAY_MAX = 1500;
const SECRETS = [/\b(?:gh[pousr]_|github_pat_|sk-|xai-|AIza|xox[abprs]-|rbk_)[A-Za-z0-9_-]{8,}/, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/, /-----BEGIN [A-Z ]*PRIVATE KEY/, /\b(?:password|passwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,}/i];
/** Why a follow-up can't go out, or null. It lands on GitHub, where one repo is public, so anything like a key is refused. */
export function sayProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return "Write what the agent should do.";
  if (t.length > SAY_MAX) return `Keep it under ${SAY_MAX} characters.`;
  const words = t.replace(/https?:\/\/[^\s?#]+/g, " ").split(/\s+/);
  if (SECRETS.some((r) => r.test(t)) || words.some((w) => /[0-9]/.test(w) && /[a-z]/i.test(w) && !w.includes("/") && looksLikeKey(w))) return "That looks like it holds a key or password. Take it out: this goes on GitHub.";
  return null;
}

/** A person's follow-up as a comment. `@claude` starts the builder; the words are quoted, and name nobody else on GitHub. */
export function sayComment(text: string, who: string, onPull: boolean): string {
  const safe = (s: string) => s.replace(/@(?=\w)/g, "").replace(/<!--|-->/g, "");
  const quoted = safe(text.trim()).split(/\r?\n/).map((l) => `> ${l}`).join("\n");
  return `@claude follow-up from ${safe(who).replace(/[\r\n[\]()<>*_\`]/g, "").slice(0, 60) || "a teammate"}, sent from Harbor. Do what it asks, for this ${onPull ? "pull request" : "issue"} only.\n\n${quoted}\n\nFollow AGENTS.md. ${onPull ? "Push to this pull request's own branch; do not open another." : "Open the pull request yourself, with the closing line for this issue in its description."} Never deploy. A person merges.`;
}
/** The open pull request an issue's work is in, so a follow-up lands on its branch. */
export function pullFor(issue: number, pulls: { number: number; body?: string | null; head?: { ref?: string } }[]): number | null {
  if (pulls.some((p) => p.number === issue)) return issue;
  return pulls.find((p) => new RegExp(`^claude/issue-${issue}-`).test(p.head?.ref ?? "") || new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #${issue}\\b`, "i").test(p.body ?? ""))?.number ?? null;
}
