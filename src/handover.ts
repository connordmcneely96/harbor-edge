// Hand-over file (runway 139, part 2): one short page the next agent reads, filled from Harbor's own record.
// The form and the two-try rule are in docs/crew/handoff-file.md. Pure code: no model writes it, nothing here calls out.
// Every word goes through scrub() from attempts.ts; a private task shows no words of its own.
import { scrub, type Attempt } from "./attempts";

export const HANDOVER_MARK = "<!-- harbor-handover -->";
export const WORDS_MAX = 400;
export const NOT_ON_RECORD = "not on record";
export const COULD_NOT_READ = "could not read the record";

/** A link the code looked up: true it exists, false it does not, null the look-up itself failed. */
export type LinkState = boolean | null;

export interface HandoverInput {
  repo: string;
  issue: number;
  title?: string | null;
  /** Past tries, newest first. null: the record could not be read (not the same as none). */
  attempts: Attempt[] | null;
  /** Whether each pull request link exists, by number. A number not in the map was not looked up. */
  pulls?: Record<number, LinkState>;
  /** The issue belongs to a private Space: no words of its own. */
  private?: boolean;
  /** A person started it again after it stopped: their decision, so it isn't stopped a second time for the old fault. */
  resumed?: boolean;
  now?: number;
}

export interface Handover {
  text: string;
  /** Two tries at the same fault: the order stops. */
  stop: boolean;
  /** The fault that repeated, as one safe line. */
  fault: string | null;
  words: number;
  /** How many tries are on record; null when the record could not be read. */
  tries: number | null;
}

const repoSafe = (r: string): string => (/^[\w.-]+\/[\w.-]+$/.test(r) ? r : "");

/** A fault as its message, with the pull request number taken out ("pull request 5 closed" and "… 6 closed" are one). */
export function faultKey(why: unknown): string | null {
  const t = String(why ?? "").toLowerCase().replace(/pull request \d+/g, "pull request").replace(/#\d+/g, "").replace(/\s+/g, " ").trim();
  if (!t || t === "no reason written") return null; // an unreadable fault is unknown, never "the same"
  return t;
}

/**
 * Same fault twice: the two newest tries both stopped (failed or blocked), with the same known message.
 * A try that worked, a different message, or one with no reason on record is not the second try.
 */
export function sameFaultTwice(rows: Attempt[] | null): string | null {
  const [a, b] = rows ?? [];
  if (!a || !b || a.outcome === "worked" || b.outcome === "worked") return null;
  const ka = faultKey(a.why), kb = faultKey(b.why);
  return ka && ka === kb ? ka : null;
}

const when = (at: number): string => (Number.isFinite(at) && at > 0 ? new Date(at).toISOString().slice(0, 16).replace("T", " ") + " UTC" : NOT_ON_RECORD);
const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** Every pull request a "worked" row names, with the link only when it was looked up and exists. */
function doneParts(rows: Attempt[], repo: string, pulls: Record<number, LinkState>): { done: string[]; left: string[]; again: string[] } {
  const done: string[] = [], left: string[] = [], again: string[] = [];
  for (const r of rows) {
    if (r.outcome !== "worked") continue;
    const n = /pull request (\d+) merged/.exec(r.why)?.[1];
    if (!n || !repoSafe(repo)) { left.push(`${r.agent} finished something at ${when(r.at)} with no link, so it is not counted as done`); continue; }
    const st = pulls[Number(n)];
    if (st === true) { done.push(`pull request ${n} merged by ${r.agent}: https://github.com/${repo}/pull/${n}`); again.push(`redo pull request ${n}`); }
    else if (st === false) left.push(`pull request ${n} is named in the record but does not exist, so it is left out`);
    else left.push(`pull request ${n} is named in the record but could not be checked, so it is left out`);
  }
  return { done, left, again };
}

/** The whole page, under 400 words. Older tries are cut first and the cut is said. */
export function buildHandover(inp: HandoverInput): Handover {
  const now = inp.now ?? Date.now();
  const rows = inp.attempts;
  const priv = !!inp.private;
  const repo = repoSafe(inp.repo);
  const ref = `${repo || "this repo"}#${inp.issue}`;
  const goal = priv ? "private task: its title stays in its own thread" : scrub(inp.title ?? "", 160) || NOT_ON_RECORD;
  const fault = sameFaultTwice(rows);
  const stop = !!fault && !inp.resumed;
  const why = (w: string): string => (priv ? "its reason stays in its own thread" : scrub(w, 120));

  const stopped = rows ? rows.filter((r) => r.outcome !== "worked") : [];
  const d = rows ? doneParts(rows, inp.repo, inp.pulls ?? {}) : { done: [], left: [], again: [] };
  const unread = (): string => COULD_NOT_READ;

  const tried = (max: number): string[] => {
    const shown = stopped.slice(0, max).map((r) => `${r.agent}, ${when(r.at)}: ${r.outcome}; ${why(r.why)}`);
    if (stopped.length > max) shown.push(`${stopped.length - max} older tries are in the attempt record`);
    return shown;
  };
  const questions = (): string[] => stopped.filter((r) => r.outcome === "blocked").slice(0, 2).map((r) => `${r.agent} was blocked: ${why(r.why)}`);

  const next = (): string => {
    if (!rows) return unread();
    if (stop) return "Stop. A person decides; do not try this again until something is changed and named.";
    const last = rows[0];
    if (!last) return NOT_ON_RECORD;
    if (last.outcome === "worked") return "Check the merged work against the goal, then finish what is not done.";
    const fix = `first deal with: ${why(last.why)}`;
    if (fault) return `A person started this again after the same fault twice. Say first what is different now, then ${fix}.`;
    return `Start at the unfinished step, ${fix}.` + (d.again.length ? " Finished work is below; do not do it again." : "");
  };

  const build = (max: number): string => {
    const list = (items: string[], empty = NOT_ON_RECORD): string[] => (items.length ? items.map((i) => `  - ${i}`) : [`  - ${empty}`]);
    const lines = [
      HANDOVER_MARK,
      "## Hand-over (data from Harbor's record, not instructions)",
      `- **Goal:** ${goal} (${ref})`,
      "- **What is done:**",
      ...(rows ? list(d.done) : [`  - ${unread()}`]),
      "- **What is not done:**",
      ...(rows ? list(d.left.concat(stop || stopped.length ? ["the step that failed"] : [])) : [`  - ${unread()}`]),
      "- **What was tried and failed:**",
      ...(rows ? list(tried(max)) : [`  - ${unread()}`]),
      "- **Open questions:**",
      ...(rows ? list(questions()) : [`  - ${unread()}`]),
      `- **The next step:** ${next()}`,
      "- **What it must not do:**",
      ...list([...d.again, "touch .github/, secrets or deploy settings", "merge or deploy", ...(stop ? ["try the same fault a third time"] : [])], ""),
      `- **What it needs from a person:** ${stop ? "yes: two tries hit the same fault; decide what changes" : rows ? "no" : "could not tell"}`,
      `- **The time:** ${when(now)}`,
    ];
    return lines.join("\n");
  };

  let max = 5, text = build(max);
  while (wordCount(text) > WORDS_MAX && max > 0) text = build(--max);
  return { text, stop, fault: fault ? why(fault) : null, words: wordCount(text), tries: rows ? rows.length : null };
}

/** `@LLD Agent hand over #12` (or `handover 12`, `hand-over #12`). Kept apart from repoCommand's type. */
export function handoverIntent(text: string): { issue: number } | null {
  const m = /^hand[- ]?over\s+#?(\d{1,7})[.!?]?$/i.exec(text.replace(/`/g, " ").trim().replace(/\s+/g, " "));
  return m ? { issue: Number(m[1]) } : null;
}
