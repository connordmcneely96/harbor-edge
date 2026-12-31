// Append-only rounds ledger (runway 180, part 1).
// Pure module: no network, no model, no file writes, caller passes time in.

export const MAX_BRIEF_LINES = 14;
export const CHECKER_SPREAD_LIMIT = 10;

const ROUND_OPEN = '<!-- ROUND_START -->';
const ROUND_CLOSE = '<!-- ROUND_END -->';

/**
 * Parse a rounds ledger string.
 * - "nothing_found": empty/blank ledger
 * - "could_not_read": damaged ledger (never overwrite)
 * - "not_on_record": null/undefined/non-string input
 * - "ok": parsed array of rounds
 */
export function parseLedger(text) {
  if (text === null || text === undefined || typeof text !== 'string') {
    return { status: 'not_on_record', rounds: [], error: 'Ledger input is not a string.' };
  }
  if (!text.trim()) {
    return { status: 'nothing_found', rounds: [], error: null };
  }
  const bad = (error) => ({ status: 'could_not_read', rounds: [], error });
  const rounds = [];
  let cursor = 0;
  while (cursor < text.length) {
    const startIdx = text.indexOf(ROUND_OPEN, cursor);
    if (startIdx === -1) {
      const remainder = text.slice(cursor).trim();
      if (remainder && !(rounds.length === 0 && remainder.startsWith('#'))) {
        return bad('Unexpected non-header content outside round markers.');
      }
      break;
    }
    // Anything between rounds must be blank (a header is allowed before the first round).
    const between = text.slice(cursor, startIdx).trim();
    if (between && !(rounds.length === 0 && between.startsWith('#'))) {
      return bad('Unexpected non-header content outside round markers.');
    }
    const endIdx = text.indexOf(ROUND_CLOSE, startIdx + ROUND_OPEN.length);
    if (endIdx === -1) {
      return bad('Unclosed round block; ledger appears damaged.');
    }
    const block = text.slice(startIdx + ROUND_OPEN.length, endIdx).trim();
    const jsonMatch = /^```json\s*\n([\s\S]*?)\n```$/.exec(block);
    if (!jsonMatch) {
      return bad('Malformed round JSON fence; ledger appears damaged.');
    }
    let obj;
    try {
      obj = JSON.parse(jsonMatch[1]);
    } catch (err) {
      return bad(`Invalid JSON in round block: ${err?.message ?? String(err)}`);
    }
    if (!obj || typeof obj !== 'object' || obj.round !== rounds.length + 1) {
      return bad(`Round ${rounds.length + 1} is missing or out of order.`);
    }
    rounds.push(obj);
    cursor = endIdx + ROUND_CLOSE.length;
  }
  if (rounds.length === 0) {
    return { status: 'nothing_found', rounds: [], error: null };
  }
  return { status: 'ok', rounds, error: null };
}

/**
 * Median score from at least two blind checkers. Builder self-scores are excluded.
 * If checkers differ by more than 10 points out of 100, asks for one more checker.
 */
export function median(scores) {
  if (!Array.isArray(scores)) {
    return {
      status: 'not_on_record',
      value: null,
      needMore: true,
      spread: null,
      reason: 'Checker scores not on record.',
    };
  }
  // The same checker twice is one checker: the last score counts. A score outside 0 to 100 is not a score.
  const named = new Map(scores.map((s, i) => [s && typeof s === 'object' && s.by ? `by:${String(s.by).trim().toLowerCase()}` : `n:${i}`, s]));
  const inRange = (n) => Number.isFinite(n) && n >= 0 && n <= 100;
  const blind = [...named.values()]
    .filter((s) => {
      if (typeof s === 'number') return inRange(s);
      if (!s || typeof s !== 'object') return false;
      if (s.role === 'builder' || s.self === true) return false;
      return typeof s.score === 'number' && inRange(s.score);
    })
    .map((s) => (typeof s === 'number' ? s : s.score))
    .sort((a, b) => a - b);
  if (blind.length < 2) {
    return {
      status: 'not_enough_checkers',
      value: null,
      needMore: true,
      spread: null,
      reason: 'Need at least two blind checkers to compute a median.',
    };
  }
  const mid = Math.floor(blind.length / 2);
  const med = blind.length % 2 === 1 ? blind[mid] : (blind[mid - 1] + blind[mid]) / 2;
  const spread = blind[blind.length - 1] - blind[0];
  // With a third checker the middle one decides; asking again and again would never end.
  if (spread > CHECKER_SPREAD_LIMIT && blind.length < 3) {
    return {
      status: 'disagree',
      value: med,
      needMore: true,
      spread,
      reason: `Checkers differ by ${spread} points (>${CHECKER_SPREAD_LIMIT}); ask for one more checker.`,
    };
  }
  return { status: 'ok', value: med, needMore: false, spread, reason: null };
}

function normalizeMeasurements(measurements) {
  if (!Array.isArray(measurements)) return [];
  return measurements.map((m) => {
    const source = m?.source === 'measured' && String(m?.command ?? '').trim() ? 'measured' : 'by_eye'; // no command, not measured
    return {
      label: String(m?.label ?? ''),
      value: m?.value ?? null,
      source,
      command: source === 'measured' ? String(m?.command ?? '') : null,
    };
  });
}

function normalizeFeedback(feedback) {
  if (!Array.isArray(feedback)) return [];
  return feedback
    .filter((f) => f && typeof f.text === 'string' && f.text.length > 0)
    .map((f) => ({
      text: f.text,
      proof: typeof f.proof === 'string' && f.proof.trim() ? f.proof.trim() : null,
    }));
}

const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

/** Our raw score next to the person's own estimate. Both are kept; a missing or bad number stays null, never 0. */
function normalizeCorrection(c) {
  if (!c || typeof c !== 'object') return null;
  const raw = num(c.raw);
  const estimate = num(c.estimate);
  if (raw === null && estimate === null) return null;
  return { raw, estimate, corrected: num(c.corrected) ?? estimate };
}

/**
 * Append a new round to the bottom of the ledger without rewriting old rounds.
 * Refuses to overwrite a damaged ledger.
 */
export function addRound(text, round, now = null) {
  const existingText = text === undefined || text === null ? '' : text;
  const parsed = parseLedger(existingText);
  if (parsed.status === 'could_not_read' || parsed.status === 'not_on_record') {
    return { ok: false, status: parsed.status, error: parsed.error, text: existingText };
  }
  const nextNum =
    parsed.rounds.length > 0 ? parsed.rounds[parsed.rounds.length - 1].round + 1 : 1;
  const ts = typeof now === 'function' ? now() : typeof now === 'number' ? now : null;
  const record = {
    round: nextNum,
    at: ts,
    workedOn: String(round?.workedOn ?? ''),
    why: String(round?.why ?? ''),
    changed: Array.isArray(round?.changed)
      ? round.changed.map(String)
      : String(round?.changed ?? ''),
    commit: round?.commit ? String(round.commit) : null,
    builderScore: typeof round?.builderScore === 'number' ? round.builderScore : null,
    checkerScores: Array.isArray(round?.checkerScores) ? round.checkerScores : [],
    measurements: normalizeMeasurements(round?.measurements),
    notChecked: Array.isArray(round?.notChecked) ? round.notChecked.map(String) : [],
    decisions: Array.isArray(round?.decisions) ? round.decisions.map((d) => String(d).replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ').trim()).filter(Boolean) : [],
    correction: normalizeCorrection(round?.correction),
    next: String(round?.next ?? ''),
    feedback: normalizeFeedback(round?.feedback),
  };
  const block = `${ROUND_OPEN}\n\`\`\`json\n${JSON.stringify(record, null, 2).replace(/</g, '\\u003c').replace(/`/g, '\\u0060')}\n\`\`\`\n${ROUND_CLOSE}\n`;
  const prefix =
    existingText.trim().length === 0
      ? '# Rounds Ledger\n\n'
      : existingText.endsWith('\n')
        ? `${existingText}\n`
        : `${existingText}\n\n`;
  return { ok: true, status: 'ok', round: record, text: `${prefix}${block}` };
}

/**
 * Best round so far (by blind checker median, never builder self-score).
 * If the latest round is worse than the best, recommend going back or fixing first.
 */
export function best(text) {
  const parsed = parseLedger(text);
  if (parsed.status !== 'ok') {
    return {
      status: parsed.status,
      best: null,
      commit: null,
      latest: null,
      recommendation: null,
      error: parsed.error,
    };
  }
  let bestRound = null;
  let bestScore = -Infinity;
  for (const r of parsed.rounds) {
    const med = median(r.checkerScores);
    if (med.status !== 'ok') continue; // two checkers who disagree have not settled it
    if (med.value > bestScore) {
      bestScore = med.value;
      bestRound = r;
    }
  }
  const latest = parsed.rounds[parsed.rounds.length - 1];
  const latestMed = median(latest.checkerScores);
  if (!bestRound) {
    return {
      status: 'not_enough_checkers',
      best: null,
      commit: null,
      latest,
      recommendation: 'add_checkers',
      error: 'No round has at least two blind checker scores.',
    };
  }
  const worse = latestMed.status === 'ok' && latestMed.value < bestScore;
  return {
    status: 'ok',
    best: bestRound,
    bestScore,
    commit: bestRound.commit,
    latest,
    latestScore: latestMed.value,
    recommendation: worse ? 'go back or fix first' : 'continue',
    error: null,
  };
}

function collectOpenFeedback(rounds) {
  // Old rounds are never rewritten: a note is closed by a later round that repeats its words with a proof.
  const open = [];
  const closed = (text, from) => rounds.slice(from).some((r) => (r.feedback ?? []).some((f) => f?.text === text && f.proof));
  for (const [i, r] of rounds.entries()) {
    const list = Array.isArray(r.feedback) ? r.feedback : [];
    for (const f of list) {
      if (f && typeof f.text === 'string' && !closed(f.text, i) && !open.includes(f.text)) open.push(f.text);
    }
  }
  return open;
}

/**
 * Compact handoff brief for a stranger, at most 14 lines.
 * Open feedback from a person comes first in their exact words.
 */
export function brief(text) {
  const parsed = parseLedger(text);
  if (parsed.status === 'could_not_read') return `Ledger could not be read: ${parsed.error}`;
  if (parsed.status === 'not_on_record') return 'Ledger is not on record.';
  if (parsed.status === 'nothing_found') return 'No rounds recorded yet.';

  const one = (s) => String(s).replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' / ').trim(); // same words, one line
  const notes = collectOpenFeedback(parsed.rounds).map((fb) => `Open feedback: ${one(fb)}`);
  const lines = [];
  const b = best(text);
  if (b.best) {
    lines.push(`Best round: #${b.best.round} (score ${b.bestScore}, commit ${b.commit ?? 'none'})`);
    if (b.recommendation === 'go back or fix first') {
      lines.push(
        `Warning: latest round #${b.latest.round} (${b.latestScore}) is worse -> go back or fix first.`,
      );
    }
  } else {
    lines.push('Best round: not enough blind checker scores yet.');
  }
  const latest = parsed.rounds[parsed.rounds.length - 1];
  lines.push(`Latest round #${latest.round}: ${one(latest.workedOn)}`);
  if (latest.notChecked?.length) lines.push(`Not checked: ${one(latest.notChecked.join('; '))}`);
  const c = latest.correction;
  if (c) lines.push(`Correction: ours ${c.raw ?? 'not on record'}, person's estimate ${c.estimate ?? 'not on record'}, corrected ${c.corrected ?? 'not on record'}`);
  if (Array.isArray(latest.decisions) && latest.decisions.length) lines.push(`Decided without asking (${latest.decisions.length}): ${one(latest.decisions.join('; '))}`);
  if (latest.next) lines.push(`Next: ${one(latest.next)}`);

  // Notes from a person come first, but never push out where the job stands.
  const room = MAX_BRIEF_LINES - lines.length;
  const shown = notes.length <= room ? notes : [...notes.slice(0, room - 1), `... and ${notes.length - (room - 1)} more open notes`];
  return [...shown, ...lines].join('\n');
}
