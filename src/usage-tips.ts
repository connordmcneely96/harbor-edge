// Weekly usage tips (runway 142, part 1).
// Pure module: no network, no model, changes nothing, caller passes time in.
// Complements scripts/script-candidates.mjs and src/usage-week.ts without repeating them.

export const TOP_LIMIT = 5;
export const DAY_MS = 86_400_000;
export const IDLE_DAYS_REQUIRED = 7;
export const LONG_CHAT_THRESHOLD = 30;

function readNum(v: any): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function dayKey(ts: any): string | null {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return null;
  return new Date(ts).toISOString().slice(0, 10);
}

function isNothingResult(result: any): boolean {
  if (result === null || result === undefined) return false; // not known is not 'did nothing'
  const s = String(result).trim().toLowerCase();
  return s === '' || s === 'nothing' || s === 'none' || s === 'idle' || s === 'no_change' || s === 'no change' || s === 'empty';
}

function sumKnown(runs: any[], field: string): number | null {
  let total: number | null = null;
  for (const r of runs) {
    const v = readNum(r[field]);
    if (v === null) continue;
    total = (total ?? 0) + v;
  }
  return total;
}

function weightOf(group: any[]) {
  const tokens = sumKnown(group, 'tokens');
  const steps = sumKnown(group, 'steps');
  return {
    tokens,
    steps,
    runs: group.length,
    partTokens: tokens !== null && group.some((r) => readNum(r.tokens) === null),
    partSteps: steps !== null && group.some((r) => readNum(r.steps) === null),
    sortKey: tokens !== null ? 2e15 + Math.min(tokens, 1e15) : steps !== null ? 1e15 + Math.min(steps, 9e14) : group.length, // tokens first, then steps, then runs: never added up
  };
}

function formatSaving(runs: any[], excessCount: number, field: string): number | null {
  if (excessCount <= 0) return null;
  const known = runs.map((r) => readNum(r[field])).filter((v): v is number => v !== null);
  if (known.length === 0 || known.length !== runs.length) return null; // a saving is shown only when every run is on record
  const avg = known.reduce((a, b) => a + b, 0) / known.length;
  return Math.round(avg * excessCount);
}

/**
 * Analyze a run record and return the top five heaviest jobs plus one plain tip per finding.
 * Unknown numbers stay null ("not known"), never 0.
 * Never recommends deleting; says "pause" instead.
 */
export function analyzeUsage(runs: any, options: any = {}): any {
  const now = typeof options?.now === 'function' ? options.now() : (typeof options?.now === 'number' ? options.now : null);

  if (runs === null || runs === undefined) {
    return {
      status: 'not_on_record',
      checkedAt: now,
      heaviest: [],
      tips: [],
      unknownNumbers: 0,
      summary: 'No usage record provided.',
    };
  }
  if (!Array.isArray(runs)) {
    return {
      status: 'could_not_read',
      checkedAt: now,
      heaviest: [],
      tips: [],
      unknownNumbers: 0,
      summary: 'Usage record could not be read.',
    };
  }
  if (runs.length === 0) {
    return {
      status: 'nothing_found',
      checkedAt: now,
      heaviest: [],
      tips: [],
      unknownNumbers: 0,
      summary: 'No record.',
    };
  }

  let unknownNumbers = 0;
  const byRoutine = new Map<string, any[]>();
  const byPage = new Map<string, any[]>();
  const byJobLink = new Map<string, { routine: string; link: string; runs: any[] }>(); // routine and link kept apart: a name may hold any characters
  const usedTools = new Set<string>();
  const messageRunsByRoutine = new Map<string, any[]>();

  for (const r of runs) {
    if (!r || typeof r !== 'object') continue;
    if (readNum(r.tokens) === null && readNum(r.steps) === null) {
      unknownNumbers += 1;
    }

    const routine = String(r.routine ?? 'unknown').trim() || 'unknown';
    if (!byRoutine.has(routine)) byRoutine.set(routine, []);
    byRoutine.get(routine)!.push(r);

    if (r.trigger === 'message') {
      if (!messageRunsByRoutine.has(routine)) messageRunsByRoutine.set(routine, []);
      messageRunsByRoutine.get(routine)!.push(r);
    }

    if (Array.isArray(r.pages)) {
      for (const p of r.pages) {
        if (typeof p === 'string' && p.trim()) {
          const key = p.trim();
          if (!byPage.has(key)) byPage.set(key, []);
          byPage.get(key)!.push(r);
        }
      }
    }

    if (typeof r.link === 'string' && r.link.trim()) {
      const jobKey = JSON.stringify([routine, r.link.trim()]);
      if (!byJobLink.has(jobKey)) byJobLink.set(jobKey, { routine, link: r.link.trim(), runs: [] });
      byJobLink.get(jobKey)!.runs.push(r);
    }

    if (Array.isArray(r.toolsUsed)) {
      for (const t of r.toolsUsed) {
        if (typeof t === 'string' && t.trim()) usedTools.add(t.trim());
      }
    }
  }

  // Five heaviest routines first.
  const heaviest = [...byRoutine.entries()]
    .map(([routine, group]) => {
      const w = weightOf(group);
      return {
        routine,
        runs: w.runs,
        tokens: w.tokens,
        tokensLabel: w.tokens === null ? 'not known' : `${w.partTokens ? 'at least ' : ''}${w.tokens}`,
        steps: w.steps,
        stepsLabel: w.steps === null ? 'not known' : `${w.partSteps ? 'at least ' : ''}${w.steps}`,
        sortKey: w.sortKey,
      };
    })
    .sort((a, b) => b.sortKey - a.sortKey)
    .slice(0, TOP_LIMIT);

  const tips: any[] = [];

  for (const [routine, group] of byRoutine.entries()) {
    const w = weightOf(group);

    // 1. Woke and did nothing seven consecutive days.
    const byDay = new Map<string, any[]>();
    for (const r of group) {
      const dk = dayKey(r.start);
      if (!dk) continue;
      if (!byDay.has(dk)) byDay.set(dk, []);
      byDay.get(dk)!.push(r);
    }
    const sortedDays = [...byDay.keys()].sort();
    let streak = 0;
    let maxStreak = 0;
    let prevDayMs: number | null = null;
    for (const dk of sortedDays) {
      const dayRuns = byDay.get(dk)!;
      const allIdle = dayRuns.every((r) => isNothingResult(r.result));
      const ms = Date.parse(`${dk}T00:00:00Z`);
      if (allIdle) {
        if (prevDayMs !== null && ms - prevDayMs === DAY_MS) {
          streak += 1;
        } else {
          streak = 1;
        }
        maxStreak = Math.max(maxStreak, streak);
      } else {
        streak = 0;
      }
      prevDayMs = ms;
    }

    const foundOnce = group.some((r) => r.result !== null && r.result !== undefined && !isNothingResult(r.result));
    const told = group.filter((r) => r.result !== null && r.result !== undefined);
    if (maxStreak >= IDLE_DAYS_REQUIRED && !foundOnce) {
      const savedTokens = formatSaving(group, group.length, 'tokens');
      tips.push({
        kind: 'idle_seven_days',
        target: routine,
        sortKey: w.sortKey,
        proofRuns: group.length,
        savingTokens: savedTokens,
        savingLabel: savedTokens === null ? 'saving not known' : `up to ~${savedTokens} tokens`,
        tip: `Pause "${routine}" or run it less often: it woke and did nothing for ${maxStreak} days running.`,
      });
    } else if (told.length >= 4) {
      // 2. Runs more often than its results change.
      const distinctResults = new Set(told.map((r) => JSON.stringify(r.result)));
      if (distinctResults.size <= Math.floor(told.length / 2)) {
        const excess = told.length - distinctResults.size;
        const savedTokens = formatSaving(told, excess, 'tokens');
        tips.push({
          kind: 'runs_more_than_changes',
          target: routine,
          sortKey: w.sortKey,
          proofRuns: told.length,
          savingTokens: savedTokens,
          savingLabel: savedTokens === null ? 'saving not known' : `~${savedTokens} tokens`,
          tip: `Space out "${routine}" (it ran ${told.length} times for only ${distinctResults.size} distinct result(s)).`,
        });
      }
    }

    // 3. Long chat carried on where a short hand-off would do.
    const longChats = group.filter(
      (r: any) => (readNum(r.chatLength) ?? 0) >= LONG_CHAT_THRESHOLD || (readNum(r.steps) ?? 0) >= 40,
    );
    if (longChats.length > 0) {
      tips.push({
        kind: 'long_chat',
        target: routine,
        sortKey: w.sortKey,
        proofRuns: longChats.length,
        savingTokens: null,
        savingLabel: 'saving not known',
        tip: `Use a short hand-off for "${routine}" instead of carrying on a long chat (${longChats.length} long run(s)).`,
      });
    }
  }

  // 4. One run per message where a batch would do.
  for (const [routine, msgRuns] of messageRunsByRoutine.entries()) {
    if (msgRuns.length >= 3) {
      const savedRuns = msgRuns.length - 1;
      const savedTokens = formatSaving(msgRuns, savedRuns, 'tokens');
      tips.push({
        kind: 'per_message_run',
        target: routine,
        sortKey: weightOf(msgRuns).sortKey,
        proofRuns: msgRuns.length,
        savingTokens: savedTokens,
        savingLabel: savedTokens === null ? 'saving not known' : `~${savedTokens} tokens`,
        tip: `Batch messages for "${routine}" into one run instead of starting ${msgRuns.length} separate runs.`,
      });
    }
  }

  // 5. Same page read again and again.
  for (const [page, pageRuns] of byPage.entries()) {
    if (pageRuns.length >= 3) {
      tips.push({
        kind: 'reread_same_page',
        target: page,
        sortKey: weightOf(pageRuns).sortKey,
        proofRuns: pageRuns.length,
        savingTokens: null,
        savingLabel: 'saving not known',
        tip: `Save a short note for "${page}" instead of reading it again (${pageRuns.length} reads).`,
      });
    }
  }

  // 6. Same job started over.
  for (const { routine, link, runs: jobRuns } of byJobLink.values()) {
    if (jobRuns.length >= 2) {
      tips.push({
        kind: 'restarted_job',
        target: `${routine} (${link})`,
        sortKey: weightOf(jobRuns).sortKey,
        proofRuns: jobRuns.length,
        savingTokens: null,
        savingLabel: 'saving not known',
        tip: `Check why "${routine}" was started over ${jobRuns.length} times for ${link}, and pause duplicates.`,
      });
    }
  }

  // 7. Tools switched on that nobody used.
  const enabledTools = Array.isArray(options?.enabledTools) ? options.enabledTools : [];
  for (const tool of enabledTools) {
    if (typeof tool === 'string' && tool.trim() && !usedTools.has(tool.trim())) {
      tips.push({
        kind: 'unused_tool',
        target: tool.trim(),
        sortKey: 0,
        proofRuns: 0,
        savingTokens: null,
        savingLabel: 'saving not known',
        tip: `Pause unused tool "${tool.trim()}" (switched on, never used in these runs).`,
      });
    }
  }

  tips.sort((a, b) => b.sortKey - a.sortKey);

  return {
    status: 'ok',
    checkedAt: now,
    heaviest,
    tips,
    unknownNumbers,
    summary: `Analyzed ${runs.length} run(s); ${unknownNumbers} run(s) had numbers not known.`,
  };
}

/** For a phone, at most 14 lines: the heaviest first, then one tip each. */
export function usageText(result: any): string {
  if (!result || result.status !== 'ok') return result?.summary ?? 'Usage: could not be read.';
  const lines: string[] = ['Heaviest jobs:'];
  for (const h of result.heaviest as any[]) lines.push(`- ${h.routine}: ${h.runs} run(s), tokens ${h.tokensLabel}, steps ${h.stepsLabel}`);
  if (result.tips.length) lines.push('Cheaper ways:');
  for (const t of result.tips as any[]) lines.push(`- ${t.tip} (${t.proofRuns} run(s), ${t.savingLabel})`);
  if (result.unknownNumbers) lines.splice(1, 0, `${result.unknownNumbers} run(s) have no numbers on record.`);
  return lines.length > 14 ? [...lines.slice(0, 13), `and ${lines.length - 13} more`].join('\n') : lines.join('\n');
}

// ── Where is the agents' time going? (runway 142, part 2) ──────────────────────────────────────────────────────────────
// Per agent, last seven days: runs, time, pull requests that came back, tries that failed. Pure: the caller reads Harbor's
// own record and passes it in. Not known stays null and is said; it is never idle and never zero. Time in an agent's own
// app is not on record anywhere here.

export const WEEK_MS = 7 * DAY_MS;
export const MIN_RUNS = 5; // no tip from fewer runs
export const MAX_TIPS = 3;
export const OWN_APP_NOTE = "Time spent in the agents' own apps is not known.";

export interface TimeRun { agent?: unknown; id?: unknown; start?: unknown; end?: unknown }
export interface TimeTry { agent?: unknown; at?: unknown; outcome?: unknown }
export interface AgentTimeRow {
  agent: string;
  /** Runs started in the window, each counted once; null when no run of this agent is on record. */
  runs: number | null;
  ended: number;
  /** No end time on record: still open, or not on record. Not zero time, not an idle run. */
  open: number;
  /** An end before the start (or in the future): unreadable, kept out of the time. */
  unreadable: number;
  /** Sum of each ended run's own time (two runs at once both count). Null when no run has an end on record. */
  ms: number | null;
  longestMs: number | null;
  medianMs: number | null;
  /** Tries on record: null when none is. */
  tries: number | null;
  pulls: number | null;
  failed: number | null;
  /** Dollars, only when the caller has them on record. */
  usd: number | null;
}
export interface AgentTime {
  status: "ok" | "could_not_read" | "nothing_found";
  rows: AgentTimeRow[];
  /** Named agents with nothing on record here: seen elsewhere, not idle. */
  notOnRecord: string[];
  tips: { kind: string; agent: string; number: number; tip: string }[];
  partRead: string[];
}

/** An agent as a short lowercase token: any other characters (markup, @, backticks, line breaks) are dropped. */
export function agentToken(s: unknown): string {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "").slice(0, 24) || "unknown";
}
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const span = (ms: number) => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)}h` : `${Math.max(1, Math.round(ms / 60_000))}m`);

export function agentTime(input: { runs: TimeRun[] | null; tries: TimeTry[] | null; known?: string[]; usd?: Record<string, number | null>; now: number }): AgentTime {
  const { runs, tries, now } = input;
  const out: AgentTime = { status: "ok", rows: [], notOnRecord: [], tips: [], partRead: [] };
  if (!Number.isFinite(now) || (!Array.isArray(runs) && !Array.isArray(tries))) return { ...out, status: "could_not_read" };
  if (!Array.isArray(runs)) out.partRead.push("runs");
  if (!Array.isArray(tries)) out.partRead.push("tries");
  const from = now - WEEK_MS;
  const by = new Map<string, { runs: Map<string, { s: number; e: number | null | "bad" }>; worked: number; failed: number; tried: number }>();
  const get = (a: string) => { let r = by.get(a); if (!r) by.set(a, (r = { runs: new Map(), worked: 0, failed: 0, tried: 0 })); return r; };
  for (const r of Array.isArray(runs) ? runs : []) {
    const s = readNum(r?.start);
    if (s === null || s <= from || s > now) continue; // outside the week, or not started yet
    const ev = r?.end, e = ev === null || ev === undefined ? null : readNum(ev);
    const end: number | null | "bad" = ev === null || ev === undefined ? null : e === null || e < s || e > now ? "bad" : e;
    const g = get(agentToken(r?.agent)).runs, id = String(r?.id ?? s), had = g.get(id);
    if (!had || (typeof end === "number" && had.e === null)) g.set(id, { s, e: end }); // a restart replays the same run: it stays one
  }
  for (const t of Array.isArray(tries) ? tries : []) {
    const at = readNum(t?.at);
    if (at === null || at <= from || at > now) continue;
    const g = get(agentToken(t?.agent));
    if (t?.outcome === "worked") { g.worked++; g.tried++; } else if (t?.outcome === "failed" || t?.outcome === "blocked") { g.failed++; g.tried++; }
  }
  for (const [agent, g] of by) {
    const list = [...g.runs.values()], done = list.filter((x) => typeof x.e === "number").map((x) => (x.e as number) - x.s);
    out.rows.push({
      agent, runs: list.length || null, ended: done.length, open: list.filter((x) => x.e === null).length, unreadable: list.filter((x) => x.e === "bad").length,
      ms: done.length ? done.reduce((a, b) => a + b, 0) : null, longestMs: done.length ? Math.max(...done) : null, medianMs: median(done),
      tries: g.tried || null, pulls: g.tried ? g.worked : null, failed: g.tried ? g.failed : null, usd: readNum(input.usd?.[agent]),
    });
  }
  out.rows.sort((x, y) => (x.agent === "unknown" ? 1 : 0) - (y.agent === "unknown" ? 1 : 0) || (y.ms ?? -1) - (x.ms ?? -1) || (y.runs ?? 0) - (x.runs ?? 0) || x.agent.localeCompare(y.agent));
  const seen = new Set(out.rows.map((r) => r.agent));
  out.notOnRecord = [...new Set((input.known ?? []).map(agentToken))].filter((a) => !seen.has(a));
  if (!out.rows.length && !out.partRead.length) out.status = "nothing_found";
  const cand: { rank: number; w: number; kind: string; agent: string; number: number; tip: string }[] = [];
  for (const r of out.rows) {
    if (r.tries !== null && r.tries >= MIN_RUNS && r.failed !== null && r.failed * 5 >= r.tries * 2) cand.push({ rank: 0, w: r.failed, kind: "failing", agent: r.agent, number: r.failed, tip: `Read why ${r.failed} of ${r.tries} tries by ${r.agent} did not come back before starting more.` });
    if (r.runs !== null && r.runs >= MIN_RUNS && r.open >= 2) cand.push({ rank: 1, w: r.open, kind: "no_end", agent: r.agent, number: r.open, tip: `${r.open} of ${r.runs} runs by ${r.agent} have no end on record: check they ended. Their time is not counted.` });
    if (r.ended >= MIN_RUNS && r.longestMs !== null && r.medianMs !== null && r.longestMs >= 3 * r.medianMs && r.longestMs >= 600_000) cand.push({ rank: 2, w: r.longestMs, kind: "long_run", agent: r.agent, number: r.longestMs, tip: `Split the longest ${r.agent} task: one run took ${span(r.longestMs)}, the middle run ${span(r.medianMs)} (${r.ended} runs with an end).` });
  }
  out.tips = cand.sort((a, b) => a.rank - b.rank || b.w - a.w).slice(0, MAX_TIPS).map(({ kind, agent, number, tip }) => ({ kind, agent, number, tip }));
  return out;
}

/** For a phone, at most 14 lines. "Could not read", "not on record" and "nothing found" stay three different answers. */
export function agentTimeText(res: AgentTime): string {
  if (res.status === "could_not_read") return `Could not read Harbor's record of runs and tries. That is not the same as none. ${OWN_APP_NOTE}`;
  const n = (v: number | null, none: string) => (v === null ? none : String(v));
  const lines = ["⏱ Where the agents' time went (last 7 days)"];
  if (res.status === "nothing_found") lines.push("Nothing found in Harbor's record for these 7 days. That does not mean the agents were idle.");
  for (const r of res.rows) {
    lines.push(`- ${r.agent}: ${r.runs === null ? "runs not on record" : `${r.runs} run(s)`}, time ${r.ms === null ? "not on record" : span(r.ms)}${r.ended && r.runs !== null && r.ended < r.runs ? ` (${r.ended} of ${r.runs} have an end)` : ""}, pull requests ${n(r.pulls, "none on record")}, failed ${n(r.failed, "none on record")}${r.open ? `, ${r.open} still open or not on record` : ""}${r.unreadable ? `, ${r.unreadable} unreadable` : ""}${r.usd !== null ? `, $${r.usd.toFixed(2)}` : ""}`);
  }
  if (res.notOnRecord.length) lines.push(`Nothing on record here for ${res.notOnRecord.join(", ")}: not idle, just not seen in Harbor.`);
  if (res.partRead.length) lines.push(`Could not read: ${res.partRead.join(" and ")}. Those numbers are missing, not zero.`);
  lines.push(`${OWN_APP_NOTE} Cost is shown only where it is on record. Private work is not included.`);
  if (res.tips.length) lines.push("One thing to change:", ...res.tips.map((t) => `- ${t.tip}`));
  else if (res.status === "ok" && res.rows.length) lines.push(`No tip: fewer than ${MIN_RUNS} runs behind any pattern.`);
  return lines.length > 14 ? [...lines.slice(0, 13), `and ${lines.length - 13} more`].join("\n") : lines.join("\n");
}

/** One line for the Sunday numbers; the whole list is `agent time`. */
export function agentTimeLine(res: AgentTime): string {
  if (res.status === "could_not_read") return "Agents' time this week: could not be read.";
  if (!res.rows.length) return "Agents' time this week: nothing on record. That does not mean they were idle.";
  const one = (r: AgentTimeRow) => `${r.agent} ${r.ms === null ? "time not on record" : span(r.ms)}${r.runs === null ? "" : `, ${r.runs} run${r.runs === 1 ? "" : "s"}`}${r.failed ? `, ${r.failed} failed` : ""}`;
  return `Agents' time this week: ${res.rows.slice(0, 3).map(one).join(" · ")}${res.rows.length > 3 ? ` · and ${res.rows.length - 3} more` : ""}.${res.tips[0] ? ` ${res.tips[0].tip}` : ""} (\`@LLD Agent agent time\` has the rest.)`;
}
