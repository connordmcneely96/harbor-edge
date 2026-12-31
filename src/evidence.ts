// Evidence is ranked, and work stops when it stops helping (runway 201).
//
// rankEvidence(records, ctx) says how strong a result's proof is, from what is ON RECORD (runs, diffs, reviews, logs), never from
// the agent's own words: no field here takes a message. evidenceLine() is the one short line shown with a result.
// decideStop(input) is the stop rule: two rounds in a row with nothing new, the round limit, or the budget. The answer names which
// one, and the next step is always a person. "Something new" is a new fact on record (a commit, a finding with a repro, a changed
// check), never a longer message. Pure code: no model, no network, no clock (callers pass times), no state (a restart replays the
// whole history and gets the same answer).
import { plainWords } from "./tape";

export type EvidenceRecord =
  | { kind: "run"; name: string; check: "test" | "types" | "other"; status: "pass" | "fail"; at: number; ref?: string }
  | { kind: "diff"; files: string[]; ref?: string }
  | { kind: "review"; reviewer: string; author: string; verdict: "approve" | "changes"; ref?: string }
  | { kind: "log"; errors: number; ref?: string };

export type EvidenceRank = "red-green" | "verified" | "reviewed" | "no-errors" | "none";
export const RANKS: readonly EvidenceRank[] = ["red-green", "verified", "reviewed", "no-errors", "none"];
export const rankValue = (r: EvidenceRank): number => RANKS.length - 1 - RANKS.indexOf(r); // 4 strongest … 0 none

export interface Evidence { rank: EvidenceRank; basis: string; ref: string }

const RUN_NAME_MAX = 60;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const str = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/** Only an https link is shown; anything else (javascript:, http, spaces, controls) is dropped. */
export function safeLink(ref: unknown): string {
  const s = str(ref);
  if (!/^https:\/\/[^\s<>"'`()\[\]\\\u0000-\u001f\u007f]+$/i.test(s) || s.length > 300) return "";
  try { return new URL(s).protocol === "https:" ? s : ""; } catch { return ""; }
}

/** Is this file inside the allowed list? An entry ending in "/" allows a folder. No "..", no absolute paths, no backslashes. */
export function inAllowed(file: unknown, allowed: readonly string[]): boolean {
  const f = str(file);
  if (!f || f.startsWith("/") || f.includes("\\") || f.includes("\0") || f.split("/").some((p) => p === ".." || p === "." || p === "")) return false;
  return allowed.some((a) => typeof a === "string" && a.trim() && (a.endsWith("/") ? f.startsWith(a.trim()) : f === a.trim()));
}

interface Run { name: string; check: string; status: "pass" | "fail"; at: number; ref: string; order: number }

function runsOf(records: unknown): Run[] {
  const out: Run[] = [];
  if (!Array.isArray(records)) return out;
  records.forEach((r, order) => {
    if (!isObj(r) || r.kind !== "run") return;
    const name = str(r.name);
    if (!name || (r.status !== "pass" && r.status !== "fail") || typeof r.at !== "number" || !Number.isFinite(r.at)) return;
    const check = r.check === "test" || r.check === "types" ? r.check : "other";
    out.push({ name: name.toLowerCase(), check, status: r.status, at: r.at, ref: safeLink(r.ref), order });
  });
  return out.sort((a, b) => a.at - b.at || a.order - b.order);
}

/** Rank the proof. Strongest first. `allowed` is the list of files the change may touch. */
export function rankEvidence(records: unknown, ctx: { allowed: readonly string[] } = { allowed: [] }): Evidence {
  const none: Evidence = { rank: "none", basis: "nothing on record", ref: "" };
  if (!Array.isArray(records) || !records.length) return none;
  const runs = runsOf(records);
  const latest = new Map<string, Run>();
  for (const r of runs) latest.set(`${r.check}:${r.name}`, r);
  const label = (n: string) => plainWords(n).slice(0, RUN_NAME_MAX) || "a check";

  const latestRuns = [...latest.values()];
  const anyRed = latestRuns.some((r) => r.status === "fail");
  if (anyRed) { // whatever else is on record, a result with a failing check is not proven
    const red = latestRuns.find((r) => r.status === "fail")!;
    return { rank: "none", basis: `"${label(red.name)}" is failing`, ref: red.ref };
  }

  // 1. A test that failed before and passes now: a fail strictly earlier than the latest pass (equal times prove no order).
  for (const r of latest.values()) {
    if (r.check !== "test" || r.status !== "pass") continue;
    const red = runs.find((x) => x.check === "test" && x.name === r.name && x.status === "fail" && x.at < r.at);
    if (red) return { rank: "red-green", basis: `test "${label(r.name)}" failed, then passed`, ref: r.ref || red.ref };
  }

  // 2. Tests, types and a change inside the allowed files: all three, nothing failing now.
  const tests = latestRuns.filter((r) => r.check === "test"), types = latestRuns.filter((r) => r.check === "types");
  const diffs = records.filter((r): r is Extract<EvidenceRecord, { kind: "diff" }> => isObj(r) && r.kind === "diff");
  const allowed = Array.isArray(ctx?.allowed) ? ctx.allowed : [];
  const diff = diffs.find((d) => Array.isArray(d.files) && d.files.length > 0 && d.files.every((f) => inAllowed(f, allowed)));
  if (tests.length && types.length && diff && diffs.every((d) => Array.isArray(d.files) && d.files.every((f) => inAllowed(f, allowed)))) {
    return { rank: "verified", basis: `tests and types pass, change inside the allowed files`, ref: tests[tests.length - 1]!.ref || safeLink(diff.ref) };
  }

  // 3. Another agent's review: a different name, approving.
  for (const r of records) {
    if (!isObj(r) || r.kind !== "review" || r.verdict !== "approve") continue;
    const a = str(r.reviewer).toLowerCase(), b = str(r.author).toLowerCase();
    if (a && b && a !== b) return { rank: "reviewed", basis: `reviewed by ${plainWords(str(r.reviewer)) || "another agent"}`, ref: safeLink(r.ref) };
  }

  // 4. No errors seen: a log with zero errors, and nothing failing.
  for (const r of records) {
    if (isObj(r) && r.kind === "log" && r.errors === 0) return { rank: "no-errors", basis: "no errors seen in the log", ref: safeLink(r.ref) };
  }
  return none;
}

/** One short line: the rank, what it rests on, and the link. Plain words only. */
export function evidenceLine(e: Evidence): string {
  const link = safeLink(e.ref);
  return `Evidence: ${e.rank} (${rankValue(e.rank)}/4), ${plainWords(e.basis)}${link ? `, ${link}` : ""}.`;
}

// ---- Stop rule ----

export type StopReason = "no-news" | "round-limit" | "budget";
export type Fact =
  | { kind: "commit"; sha: string }
  | { kind: "finding"; id: string; repro: string }
  | { kind: "check"; name: string; state: string };
export interface Round { facts: readonly Fact[] }
export interface StopInput { rounds: readonly Round[]; maxRounds: number; spent: number; budget: number }
export interface StopAnswer { stop: boolean; reason: StopReason | null; next: "person" | "continue"; dryRounds: number }

/** The new facts in each round, given everything before it. A check counts when its state differs from its last known state. */
export function newFactCounts(rounds: readonly Round[]): number[] {
  const seen = new Set<string>();
  const checks = new Map<string, string>();
  return (Array.isArray(rounds) ? rounds : []).map((round) => {
    let fresh = 0;
    for (const f of Array.isArray(round?.facts) ? round.facts : []) {
      if (!isObj(f)) continue;
      if (f.kind === "commit") {
        const sha = str(f.sha).toLowerCase();
        if (/^[0-9a-f]{7,40}$/.test(sha) && ![...seen].some((s) => s.startsWith("c:") && (s.slice(2).startsWith(sha) || sha.startsWith(s.slice(2))))) { seen.add(`c:${sha}`); fresh++; }
      } else if (f.kind === "finding") {
        const id = str(f.id), repro = str(f.repro);
        if (id && repro && !seen.has(`f:${id}`)) { seen.add(`f:${id}`); fresh++; } // no repro, no finding
      } else if (f.kind === "check") {
        const name = str(f.name).toLowerCase(), state = str(f.state).toLowerCase();
        if (name && state && checks.get(name) !== state) { checks.set(name, state); fresh++; }
      }
    }
    return fresh;
  });
}

/** Stop when the budget is reached (exactly counts), the round limit is reached, or two rounds in a row had nothing new. A bad number stops: it never runs on. */
export function decideStop(input: StopInput): StopAnswer {
  const rounds = Array.isArray(input?.rounds) ? input.rounds : [];
  const counts = newFactCounts(rounds);
  let dry = 0;
  for (let i = counts.length - 1; i >= 0 && counts[i] === 0; i--) dry++;
  const okNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  let reason: StopReason | null = null;
  if (!okNum(input?.spent) || !okNum(input?.budget) || input.spent < 0 || input.spent >= input.budget) reason = "budget";
  else if (!okNum(input?.maxRounds) || input.maxRounds < 1 || rounds.length >= input.maxRounds) reason = "round-limit";
  else if (dry >= 2) reason = "no-news";
  return { stop: reason !== null, reason, next: reason ? "person" : "continue", dryRounds: dry };
}

const WHY: Record<StopReason, string> = { "no-news": "two rounds in a row with nothing new", "round-limit": "the round limit was reached", budget: "the budget was reached" };
/** The line when it stops; a person goes next. */
export const stopWhy = (a: StopAnswer): string => (a.reason ? `Stopped: ${WHY[a.reason]}. A person decides the next step.` : "");
