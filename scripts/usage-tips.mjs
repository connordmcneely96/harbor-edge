// Weekly usage tips (runway 142, part 1).
// Pure module: no network, no model, changes nothing, caller passes time in.
// Complements scripts/script-candidates.mjs and src/usage-week.ts without repeating them.

export const TOP_LIMIT = 5;
export const DAY_MS = 86_400_000;
export const IDLE_DAYS_REQUIRED = 7;
export const LONG_CHAT_THRESHOLD = 30;

function readNum(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function dayKey(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return null;
  return new Date(ts).toISOString().slice(0, 10);
}

function isNothingResult(result) {
  if (result === null || result === undefined) return false; // not known is not 'did nothing'
  const s = String(result).trim().toLowerCase();
  return s === '' || s === 'nothing' || s === 'none' || s === 'idle' || s === 'no_change' || s === 'no change' || s === 'empty';
}

function sumKnown(runs, field) {
  let total = null;
  for (const r of runs) {
    const v = readNum(r[field]);
    if (v === null) continue;
    total = (total ?? 0) + v;
  }
  return total;
}

function weightOf(group) {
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

function formatSaving(runs, excessCount, field) {
  if (excessCount <= 0) return null;
  const known = runs.map((r) => readNum(r[field])).filter((v) => v !== null);
  if (known.length === 0 || known.length !== runs.length) return null; // a saving is shown only when every run is on record
  const avg = known.reduce((a, b) => a + b, 0) / known.length;
  return Math.round(avg * excessCount);
}

/**
 * Analyze a run record and return the top five heaviest jobs plus one plain tip per finding.
 * Unknown numbers stay null ("not known"), never 0.
 * Never recommends deleting; says "pause" instead.
 */
export function analyzeUsage(runs, options = {}) {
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
  const byRoutine = new Map();
  const byPage = new Map();
  const byJobLink = new Map();
  const usedTools = new Set();
  const messageRunsByRoutine = new Map();

  for (const r of runs) {
    if (!r || typeof r !== 'object') continue;
    if (readNum(r.tokens) === null && readNum(r.steps) === null) {
      unknownNumbers += 1;
    }

    const routine = String(r.routine ?? 'unknown').trim() || 'unknown';
    if (!byRoutine.has(routine)) byRoutine.set(routine, []);
    byRoutine.get(routine).push(r);

    if (r.trigger === 'message') {
      if (!messageRunsByRoutine.has(routine)) messageRunsByRoutine.set(routine, []);
      messageRunsByRoutine.get(routine).push(r);
    }

    if (Array.isArray(r.pages)) {
      for (const p of r.pages) {
        if (typeof p === 'string' && p.trim()) {
          const key = p.trim();
          if (!byPage.has(key)) byPage.set(key, []);
          byPage.get(key).push(r);
        }
      }
    }

    if (typeof r.link === 'string' && r.link.trim()) {
      const jobKey = `${routine}::${r.link.trim()}`;
      if (!byJobLink.has(jobKey)) byJobLink.set(jobKey, []);
      byJobLink.get(jobKey).push(r);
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

  const tips = [];

  for (const [routine, group] of byRoutine.entries()) {
    const w = weightOf(group);

    // 1. Woke and did nothing seven consecutive days.
    const byDay = new Map();
    for (const r of group) {
      const dk = dayKey(r.start);
      if (!dk) continue;
      if (!byDay.has(dk)) byDay.set(dk, []);
      byDay.get(dk).push(r);
    }
    const sortedDays = [...byDay.keys()].sort();
    let streak = 0;
    let maxStreak = 0;
    let prevDayMs = null;
    for (const dk of sortedDays) {
      const dayRuns = byDay.get(dk);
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
      (r) => (readNum(r.chatLength) ?? 0) >= LONG_CHAT_THRESHOLD || (readNum(r.steps) ?? 0) >= 40,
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
  for (const [jobKey, jobRuns] of byJobLink.entries()) {
    if (jobRuns.length >= 2) {
      const [routine, link] = jobKey.split('::');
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
export function usageText(result) {
  if (!result || result.status !== 'ok') return result?.summary ?? 'Usage: could not be read.';
  const lines = ['Heaviest jobs:'];
  for (const h of result.heaviest) lines.push(`- ${h.routine}: ${h.runs} run(s), tokens ${h.tokensLabel}, steps ${h.stepsLabel}`);
  if (result.tips.length) lines.push('Cheaper ways:');
  for (const t of result.tips) lines.push(`- ${t.tip} (${t.proofRuns} run(s), ${t.savingLabel})`);
  if (result.unknownNumbers) lines.splice(1, 0, `${result.unknownNumbers} run(s) have no numbers on record.`);
  return lines.length > 14 ? [...lines.slice(0, 13), `and ${lines.length - 13} more`].join('\n') : lines.join('\n');
}
