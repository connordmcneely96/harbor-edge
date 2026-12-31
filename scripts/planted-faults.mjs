// Planted-fault (mutation) tester (runway 190, part 1).
// Pure module: no network, no model, never edits real files, caller passes runner and timeout.

export const MIN_COUNTED_FOR_SCORE = 10;
export const DEFAULT_MAX_FAULTS = 20;
export const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Build a boolean mask marking code characters (true) vs comments/strings (false).
 * Comments and strings are never mutated.
 */
function buildCodeMask(source) {
  const n = source.length;
  const mask = new Uint8Array(n);
  let i = 0;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Regular expression: a quote inside one must not open a string. It starts where a value can start.
    if (ch === '/') {
      const before = source.slice(Math.max(0, i - 40), i).trimEnd();
      if (before === '' || /(?:[=(,:;!&|?{}\[+\-*%<>~^]|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|await|yield))$/.test(before)) {
        let j = i + 1, inClass = false;
        while (j < n && source[j] !== '\n' && (inClass || source[j] !== '/')) {
          if (source[j] === '\\') j += 1;
          else if (source[j] === '[') inClass = true;
          else if (source[j] === ']') inClass = false;
          j += 1;
        }
        if (source[j] === '/') { i = j + 1; continue; }
      }
    }

    // Single, double, or template string literal
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    mask[i] = 1;
    i += 1;
  }

  return mask;
}

function lineNumberAt(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

function spreadEvenly(items, max) {
  if (items.length <= max) return items;
  if (max <= 0) return [];
  if (max === 1) return [items[0]];
  const out = [];
  for (let i = 0; i < max; i += 1) {
    const idx = Math.floor((i * (items.length - 1)) / (max - 1));
    out.push(items[idx]);
  }
  return out;
}

function isInCode(mask, start, end) {
  for (let i = start; i < end; i += 1) {
    if (mask[i] !== 1) return false;
  }
  return true;
}

/**
 * Generate small single-site faults spread over the source file.
 * Comments and strings are never changed.
 */
export function faults(source, options = {}) {
  if (typeof source !== 'string' || !source) return [];
  const file = typeof options?.file === 'string' ? options.file : '(source)';
  const max = typeof options?.max === 'number' && options.max >= 0 ? options.max : DEFAULT_MAX_FAULTS;
  if (max === 0) return [];

  const mask = buildCodeMask(source);
  const candidates = [];

  function pushCandidate(kind, start, end, after) {
    const before = source.slice(start, end);
    if (before === after) return;
    candidates.push({
      file,
      line: lineNumberAt(source, start),
      kind,
      start,
      end,
      before,
      after,
    });
  }

  // 1. Flip comparisons (=== <-> !==, <= <-> <, >= <-> >, > <-> <)
  const cmpPatterns = [
    { re: /===/g, rep: '!==' },
    { re: /!==/g, rep: '===' },
    { re: /<=/g, rep: '<' },
    { re: />=/g, rep: '>' },
  ];
  for (const { re, rep } of cmpPatterns) {
    let m;
    while ((m = re.exec(source)) !== null) {
      if (isInCode(mask, m.index, m.index + m[0].length)) {
        pushCandidate('flip_comparison', m.index, m.index + m[0].length, rep);
      }
    }
  }

  // Single < or > not part of <=, >=, =>, <<, >>, ===, !==
  const singleCmpRe = /(?<![<>=!])([<>])(?![<>=])/g;
  let sm;
  while ((sm = singleCmpRe.exec(source)) !== null) {
    if (isInCode(mask, sm.index, sm.index + 1)) {
      pushCandidate('flip_comparison', sm.index, sm.index + 1, sm[1] === '<' ? '>' : '<');
    }
  }

  // 2. Drop a logical "not" (!)
  const notRe = /!(?![=!])/g;
  let nm;
  while ((nm = notRe.exec(source)) !== null) {
    if (isInCode(mask, nm.index, nm.index + 1)) {
      pushCandidate('drop_not', nm.index, nm.index + 1, '');
    }
  }

  // 3. Swap true and false
  const boolRe = /\b(true|false)\b/g;
  let bm;
  while ((bm = boolRe.exec(source)) !== null) {
    if (isInCode(mask, bm.index, bm.index + bm[0].length)) {
      pushCandidate('swap_bool', bm.index, bm.index + bm[0].length, bm[1] === 'true' ? 'false' : 'true');
    }
  }

  // 4. Move a numeric limit by one (in comparisons like > 10, <= 5)
  const limitRe = /(?:<=|>=|<|>|===|!==)\s*(\d+)\b/g;
  let lm;
  while ((lm = limitRe.exec(source)) !== null) {
    const numStr = lm[1];
    const numStart = lm.index + lm[0].length - numStr.length;
    const numEnd = numStart + numStr.length;
    if (isInCode(mask, numStart, numEnd)) {
      const val = Number(numStr);
      if (Number.isSafeInteger(val)) {
        pushCandidate('move_limit', numStart, numEnd, String(val + 1));
      }
    }
  }

  // 5. Return early / return undefined
  const retRe = /\breturn\s+([^;\n{}]+);/g;
  let rm;
  while ((rm = retRe.exec(source)) !== null) {
    const expr = rm[1].trim();
    if (expr === 'undefined' || expr === 'null') continue;
    const exprStart = rm.index + rm[0].indexOf(rm[1]);
    const exprEnd = exprStart + rm[1].length;
    if (isInCode(mask, rm.index, exprEnd)) {
      pushCandidate('return_early', exprStart, exprEnd, 'undefined');
    }
  }

  // 6. Empty a non-empty array literal
  const arrRe = /\[([^[\]]+)\]/g;
  let am;
  while ((am = arrRe.exec(source)) !== null) {
    const inner = am[1].trim();
    if (!inner || !inner.includes(',')) continue;
    if (isInCode(mask, am.index, am.index + am[0].length)) {
      pushCandidate('empty_list', am.index, am.index + am[0].length, '[]');
    }
  }

  candidates.sort((a, b) => a.start - b.start);
  const chosen = spreadEvenly(candidates, max);

  return chosen.map((c, idx) => ({
    id: `F${idx + 1}`,
    ...c,
    originalSource: source,
    mutatedSource: `${source.slice(0, c.start)}${c.after}${source.slice(c.end)}`,
  }));
}

/**
 * Run one fault against a caller-supplied test runner on a copy (never the real file).
 * Per fault status: "caught", "not_caught", or "did_not_count".
 * "did_not_count" is NEVER counted as "caught".
 */
export async function runOne(fault, runTest, options = {}) {
  if (!fault || typeof fault.originalSource !== 'string' || typeof fault.before !== 'string') {
    return { fault, status: 'did_not_count', reason: 'invalid_fault' };
  }

  const slice = fault.originalSource.slice(fault.start, fault.end);
  if (slice !== fault.before) {
    return { fault, status: 'did_not_count', reason: 'target_missing' };
  }

  if (typeof runTest !== 'function') {
    return { fault, status: 'did_not_count', reason: 'no_runner' };
  }

  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  let timer = null;
  let timedOut = false;
  const stop = new AbortController(); // the runner gets this signal: a test that never ends must be killed, not only left behind

  try {
    const res = await Promise.race([
      Promise.resolve().then(() => runTest(fault.mutatedSource, { ...fault, signal: stop.signal })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          stop.abort();
          reject(new Error('timeout'));
        }, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);

    if (!res || typeof res !== 'object') {
      return { fault, status: 'did_not_count', reason: 'invalid_runner_result' };
    }
    if (res.compileError || res.syntaxError) {
      return { fault, status: 'did_not_count', reason: 'did_not_compile' };
    }
    if (res.timedOut) {
      return { fault, status: 'did_not_count', reason: 'timed_out' };
    }
    if (typeof res.exitCode !== 'number') {
      return { fault, status: 'did_not_count', reason: 'missing_exit_code' };
    }
    if (res.exitCode === 0) {
      return { fault, status: 'not_caught', reason: 'tests_stayed_green' };
    }
    return { fault, status: 'caught', reason: 'tests_failed' };
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (timedOut || err?.code === 'ETIMEDOUT' || /timeout/i.test(err?.message ?? '')) {
      return { fault, status: 'did_not_count', reason: 'timed_out' };
    }
    return { fault, status: 'did_not_count', reason: `runner_error: ${err?.message ?? String(err)}` };
  }
}

/**
 * Plant every fault, one at a time. The untouched source runs first: a test that is already red would "catch" everything.
 */
export async function runAll(source, runTest, options = {}) {
  const list = faults(source, options);
  if (!list.length) return { status: 'nothing_found', results: [] };
  const clean = await runOne({ ...list[0], mutatedSource: source, id: 'clean' }, runTest, options);
  if (clean.status !== 'not_caught') return { status: 'could_not_run', reason: clean.status === 'caught' ? 'the test is red before anything was changed' : clean.reason, results: [] };
  const results = [];
  for (const f of list) results.push(await runOne(f, runTest, options));
  return { status: 'ok', results };
}

/**
 * Summarize planted-fault results: not_caught first, with file, line, before, after.
 * Gives a score only when at least 10 faults counted.
 */
export function report(results) {
  if (!Array.isArray(results)) {
    return {
      status: 'not_on_record',
      caught: 0,
      notCaught: 0,
      didNotCount: 0,
      counted: 0,
      score: null,
      text: 'Planted faults report: not on record.',
    };
  }
  if (results.length === 0) {
    return {
      status: 'nothing_found',
      caught: 0,
      notCaught: 0,
      didNotCount: 0,
      counted: 0,
      score: null,
      text: 'Planted faults report: nothing found (0 faults run).',
    };
  }

  const notCaughtList = results.filter((r) => r.status === 'not_caught');
  const caughtList = results.filter((r) => r.status === 'caught');
  const skippedList = results.filter((r) => r.status === 'did_not_count');
  const counted = caughtList.length + notCaughtList.length;
  const score = counted >= MIN_COUNTED_FOR_SCORE ? caughtList.length / counted : null;

  const lines = [];
  if (score !== null) {
    lines.push(`Score: ${caughtList.length}/${counted} (${Math.round(score * 100)}%) caught, ${skippedList.length} did not count.`);
  } else {
    lines.push(`No score (${counted} counted, need at least ${MIN_COUNTED_FOR_SCORE}). Caught: ${caughtList.length}, not caught: ${notCaughtList.length}, did not count: ${skippedList.length}.`);
  }

  const ordered = [...notCaughtList, ...caughtList, ...skippedList];
  for (const r of ordered) {
    const f = r.fault ?? {};
    lines.push(
      `[${r.status}] ${f.file ?? '(source)'}:${f.line ?? 0} ${JSON.stringify(f.before ?? '')} -> ${JSON.stringify(f.after ?? '')}${r.reason ? ` (${r.reason})` : ''}`,
    );
  }

  return {
    status: 'ok',
    caught: caughtList.length,
    notCaught: notCaughtList.length,
    didNotCount: skippedList.length,
    counted,
    score,
    text: lines.join('\n'),
  };
}
