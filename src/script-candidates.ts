// Routines that could be a plain script (runway 171). Pure code: no network, no model. Writes no script, turns nothing off.
// One set of rules: scripts/script-candidates.mjs imports this file. Steps are kinds and tool names, never words.

export const MIN_RUNS = 10;
export const MIN_ALIKE_RATIO = 0.9;
export const MAX_SHOWN = 7;

export interface CandidateRun {
  id?: unknown; routine?: unknown; steps?: unknown; tools?: unknown; result?: unknown; input?: unknown; cost?: unknown;
  /** The private Space this run belongs to. Absent or null: a public run. */
  space?: string | null;
}
export interface Reader { space?: string | null }
export interface RoutineReport {
  routine: string; status: "candidate" | "too few" | "not alike enough" | "not enough on record"; runs: number; unreadableRuns: number; matchingRuns: number;
  alikeRatio: number; alikeText: string; toolsOnRecord: boolean; costKnown: boolean; costPerMonth: string; steps: string[]; tools: string[];
  ruleCheck: string; different: { id: string; steps: string[]; tools: string[] }[];
}
export interface CandidateReport {
  status: "ok" | "could not read" | "nothing found" | "not on record";
  routines: RoutineReport[]; unreadableRuns?: number; unnamedRuns?: number;
}

function cleanName(v: unknown, fallback = "unknown"): string {
  if (typeof v !== "string") return fallback;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  return s || fallback;
}
const list = (v: unknown): string[] | null => (Array.isArray(v) ? v.map((s) => String(s ?? "").trim()).filter(Boolean) : null);
function readCost(run: CandidateRun): number | null {
  const c = run?.cost;
  return typeof c === "number" && Number.isFinite(c) && c >= 0 ? c : null;
}
const keyOf = (v: unknown): string => (typeof v === "string" ? v.trim() : JSON.stringify(v));

function ruleAssessment(matching: { result?: unknown; input?: unknown }[]): string {
  const withResult = matching.filter((r) => r.result !== undefined && r.result !== null && String(r.result).trim() !== "");
  if (withResult.length === 0) return "can't tell";
  const byInput = new Map<string, string>();
  let repeated = false;
  for (const r of withResult) {
    const res = keyOf(r.result);
    if (r.input !== undefined && r.input !== null) {
      const inp = keyOf(r.input);
      if (byInput.has(inp)) { repeated = true; if (byInput.get(inp) !== res) return "can't tell"; }
      else byInput.set(inp, res);
    }
  }
  if (repeated) return "looks rule-based";
  return new Set(withResult.map((r) => keyOf(r.result))).size === 1 ? "looks rule-based" : "can't tell";
}

function monthlyCostText(runs: { cost: number | null }[], windowDays: number): string {
  const priced = runs.map((r) => r.cost).filter((c): c is number => c !== null);
  if (priced.length === 0) return "cost not known";
  const projected = (priced.reduce((a, b) => a + b, 0) / windowDays) * 30;
  const missing = runs.length - priced.length;
  return `$${projected.toFixed(2)}/month${missing ? ` (${missing} run(s) cost not known)` : ""}`;
}

/** A run of a private Space is seen only by a reader in that Space; for anyone else it is not there, and not counted. */
export const visibleTo = (run: CandidateRun, reader?: Reader): boolean => {
  const sp = run?.space;
  if (sp === undefined || sp === null) return true;
  return typeof sp === "string" && !!sp && typeof reader?.space === "string" && reader.space === sp;
};

export function findCandidates(runs: unknown, opts: { windowDays?: number; reader?: Reader } = {}): CandidateReport {
  if (!Array.isArray(runs)) return { status: "could not read", routines: [] };
  if (runs.length === 0) return { status: "nothing found", routines: [] };
  const windowDays = typeof opts?.windowDays === "number" && Number.isFinite(opts.windowDays) && opts.windowDays > 0 ? opts.windowDays : 30;
  type Seen = { id: string; steps: string[]; tools: string[]; toolsKnown: boolean; blind: boolean; sig: string; result: unknown; input: unknown; cost: number | null };
  const groups = new Map<string, Seen[]>();
  const unreadable = new Map<string, number>(); // a routine whose steps are not there: counted, never left out in silence
  let lost = 0, unnamed = 0, seen = 0;
  for (const [i, raw] of runs.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { lost++; continue; }
    const run = raw as CandidateRun;
    if (!visibleTo(run, opts?.reader)) continue; // not here for this reader: not in any count
    seen++;
    if (typeof run.routine !== "string" || !cleanName(run.routine, "")) { unnamed++; continue; } // no name on record: never grouped as one routine
    const routine = cleanName(run.routine);
    const steps = list(run.steps);
    if (!steps) { unreadable.set(routine, (unreadable.get(routine) ?? 0) + 1); continue; }
    const toolList = list(run.tools); // null: not on record, which is not the same as no tools
    const tools = toolList ?? [];
    if (!groups.has(routine)) groups.set(routine, []);
    groups.get(routine)!.push({ id: run.id !== undefined ? cleanName(String(run.id), `run-${i + 1}`) : `run-${i + 1}`, steps, tools, toolsKnown: toolList !== null, blind: run.tools === null,
      sig: JSON.stringify({ steps, tools: toolList }), result: run.result, input: run.input, cost: readCost(run) });
  }
  const loose = lost + [...unreadable.values()].reduce((a, b) => a + b, 0);
  if (seen === 0 && lost === 0) return { status: "nothing found", routines: [] };
  if (groups.size === 0) return { status: "not on record", routines: [], unreadableRuns: loose, unnamedRuns: unnamed };

  const routines: RoutineReport[] = [];
  for (const [routine, runsOf] of [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const counts = new Map<string, Seen[]>();
    for (const r of runsOf) { if (!counts.has(r.sig)) counts.set(r.sig, []); counts.get(r.sig)!.push(r); }
    const top = [...counts.values()].sort((a, b) => b.length - a.length)[0]!;
    const unread = unreadable.get(routine) ?? 0;
    const ratio = top.length / (runsOf.length + unread); // a run nobody can read is not a run that was alike
    const priced = runsOf.filter((r) => r.cost !== null).length;
    routines.push({
      routine, status: runsOf.length < MIN_RUNS ? "too few" : top[0]!.blind ? "not enough on record" : ratio >= MIN_ALIKE_RATIO ? "candidate" : "not alike enough",
      runs: runsOf.length, unreadableRuns: unread, matchingRuns: top.length, alikeRatio: ratio,
      toolsOnRecord: top[0]!.toolsKnown, alikeText: `${top.length}/${runsOf.length + unread} (${Math.floor(ratio * 100)}%)`,
      costKnown: priced > 0, costPerMonth: monthlyCostText(runsOf, windowDays), steps: top[0]!.steps, tools: top[0]!.tools,
      ruleCheck: ruleAssessment(top), different: runsOf.filter((r) => r.sig !== top[0]!.sig).map((d) => ({ id: d.id, steps: d.steps, tools: d.tools })),
    });
  }
  return { status: "ok", routines, unreadableRuns: loose, unnamedRuns: unnamed };
}

export function formatReport(report: CandidateReport | null | undefined): string {
  if (!report || report.status === "could not read") return "could not read\n";
  if (report.status === "nothing found") return "nothing found\n";
  if (report.status === "not on record") return "not on record\n";
  const lines: string[] = [];
  for (const r of report.routines) {
    lines.push(`${r.routine} [${r.status}]`,
      `  runs: ${r.runs}${r.unreadableRuns ? ` (and ${r.unreadableRuns} that could not be read)` : ""}, alike: ${r.alikeText}, cost: ${r.costPerMonth}, rule: ${r.ruleCheck}`,
      `  steps: ${r.steps.join(" -> ")}`);
    lines.push(r.different.length ? `  different (${r.different.length}): ${r.different.map((d) => `${d.id} [${d.steps.join(" -> ")}]`).join("; ")}` : "  different: none");
  }
  return lines.join("\n") + "\n";
}

/** "@LLD Agent could be scripts". The message must be just the command. */
export function scriptCandidatesIntent(text: string): boolean {
  const t = String(text ?? "").replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]$/, "");
  return /^(?:what |which routines? )?(?:could|can) (?:be )?(?:a )?(?:plain )?scripts?$/i.test(t) || /^(?:routines? that )?could be (?:a )?(?:plain )?scripts?$/i.test(t);
}

const plain = (s: string): string => s.replace(/[^\p{L}\p{N}\p{M} ._-]+/gu, " ").replace(/\s+/g, " ").trim() || "unknown";

/** For a phone: at most seven routines. "Could not read", "not on record", "nothing found" and "none found" stay four answers. */
export function candidatesText(report: CandidateReport | null | undefined, opts: { note?: string } = {}): string {
  const head = "🧾 Routines that could be a plain script";
  const tail = "This lists them. It writes no script and turns nothing off.";
  if (!report || report.status === "could not read") return `${head}\nCould not read the record of runs. That is not the same as none found. ${tail}`;
  if (report.status === "nothing found") return `${head}\nNothing found: no runs in the record. ${tail}`;
  if (report.status === "not on record") {
    const n = report.unnamedRuns ?? 0;
    return `${head}\nNot on record${opts.note ? `: ${opts.note}` : n ? `: ${n} run(s) have no routine name on record` : ": no run has its steps on record"}. That is not the same as none found. ${tail}`;
  }
  const total = report.routines.reduce((a, r) => a + r.runs, 0);
  const lines = [head];
  const cands = report.routines.filter((r) => r.status === "candidate").sort((a, b) => b.runs - a.runs || (a.routine < b.routine ? -1 : 1));
  for (const r of cands.slice(0, MAX_SHOWN)) {
    const odd = r.different.length ? `; different: ${r.different.slice(0, 3).map((d) => plain(d.id)).join(", ")}${r.different.length > 3 ? ` and ${r.different.length - 3} more` : ""}` : "; none different";
    const tools = r.toolsOnRecord ? (r.tools.length ? r.tools.map(plain).join(", ") : "none") : "not on record";
    lines.push(`- ${plain(r.routine)}: ${r.runs} runs, alike ${r.alikeText}, tools ${tools}, ${r.costPerMonth}${odd}`);
  }
  if (cands.length > MAX_SHOWN) lines.push(`and ${cands.length - MAX_SHOWN} more`);
  const few = report.routines.filter((r) => r.status === "too few");
  if (few.length) lines.push(`Too few runs to say: ${few.slice(0, 5).map((r) => `${plain(r.routine)} (${r.runs} of ${MIN_RUNS})`).join(", ")}${few.length > 5 ? ` and ${few.length - 5} more` : ""}`);
  const blind = report.routines.filter((r) => r.status === "not enough on record");
  for (const r of blind.slice(0, MAX_SHOWN)) lines.push(`- ${plain(r.routine)}: ${r.runs} runs. Only that it started and ended is on record, not what it did, so I can't say if a script could do it.`);
  const mixed = report.routines.filter((r) => r.status === "not alike enough").length;
  if (mixed) lines.push(`${mixed} routine(s) are not alike enough.`);
  if (!cands.length && !few.length && !mixed && !blind.length) lines.push("None found.");
  else if (!cands.length && total < MIN_RUNS) lines.push(`Too few runs in all: ${total} of ${MIN_RUNS}.`);
  if (report.unreadableRuns) lines.push(`${report.unreadableRuns} run(s) could not be read; they count against "alike".`);
  lines.push(tail);
  return lines.join("\n");
}
