/**
 * T20 · Stage ladder (runway 90).
 *
 * A build's stage: Working, Watching 1/3 to 3/3, Ready for review, Blocked, Done.
 * Pure: no I/O, no clock. Each step takes a stage and returns a new one.
 * Three clean checks in a row reach Ready for review; one failed check returns to Working.
 * Blocked carries a question. Done means merged by a person: `checkResult` can never produce it.
 */

export const CLEAN_CHECKS_NEEDED = 3;

export type Stage =
  | { kind: "working" }
  | { kind: "watching"; clean: number }
  | { kind: "ready" }
  | { kind: "blocked"; question: string; from: Exclude<Stage, { kind: "blocked" }> }
  | { kind: "done"; mergedBy: string };

export const START: Stage = { kind: "working" };

/** Human label, as shown on the board. */
export function stageLabel(s: Stage): string {
  switch (s.kind) {
    case "working": return "Working";
    case "watching": return `Watching ${s.clean}/${CLEAN_CHECKS_NEEDED}`;
    case "ready": return "Ready for review";
    case "blocked": return "Blocked";
    case "done": return "Done";
  }
}

/** One check result. Blocked and Done ignore it; Ready stays Ready on a clean one. */
export function checkResult(s: Stage, passed: boolean): Stage {
  if (s.kind === "blocked" || s.kind === "done") return s;
  if (passed !== true) return START; // a word like "failure" is not a pass
  const clean = (s.kind === "watching" ? s.clean : s.kind === "ready" ? CLEAN_CHECKS_NEEDED : 0) + 1;
  return clean >= CLEAN_CHECKS_NEEDED ? { kind: "ready" } : { kind: "watching", clean };
}

/** Block a build with the question a person must answer. An empty question is refused. */
export function block(s: Stage, question: string): Stage {
  const q = typeof question === "string" ? question.trim() : "";
  if (!q) throw new Error("A blocked build must carry a question");
  if (s.kind === "done") throw new Error("A merged build cannot be blocked");
  return { kind: "blocked", question: q, from: s.kind === "blocked" ? s.from : s };
}

/** The question was answered: back to Working, and the checks start over. */
export function unblock(s: Stage): Stage {
  return s.kind === "blocked" ? START : s;
}

/**
 * The only way to Done: a person merged it. A person can merge from any stage, so a merge is recorded as it
 * happened; refusing one would leave a merged build on the board. A bot's name is refused. The first merge stands.
 */
export function markMerged(s: Stage, mergedBy: string): Stage {
  const who = typeof mergedBy === "string" ? mergedBy.trim() : "";
  if (!who) throw new Error("Done needs the person who merged it");
  if (/\[bot\]$/i.test(who)) throw new Error("Done needs a person, not a bot");
  return s.kind === "done" ? s : { kind: "done", mergedBy: who };
}
