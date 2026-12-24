// pass^k runner (T18, runway 75). A case passes only if all k fresh runs pass.
// The thing under test is passed in; this file makes no network or model call.

/**
 * @param {{candidates: Record<string, (input: any, ctx: {run: number, session: object}) => any>,
 *          cases: {id: string, input?: any}[], k: number}} opts
 */
export async function passK({ candidates, cases, k }) {
  if (!Number.isInteger(k) || k < 1) throw new RangeError("k must be a positive integer");
  const report = {};
  for (const [name, fn] of Object.entries(candidates)) {
    const results = [];
    for (const c of cases) {
      const failedRuns = [];
      for (let run = 1; run <= k; run++) {
        let ok = false;
        try {
          // Fresh session and a fresh copy of the input, so one run can't change what the next one sees.
          const out = await fn(structuredClone(c.input), { run, session: {} });
          // Only a plain `true` or `{ pass: true }` passes. An error object or a word like "fail" does not.
          ok = out === true || out?.pass === true;
        } catch {
          ok = false;
        }
        if (!ok) failedRuns.push(run);
      }
      results.push({ id: c.id, passed: failedRuns.length === 0, failedRuns, firstFailedRun: failedRuns[0] ?? null });
    }
    const passedCases = results.filter((r) => r.passed).length;
    report[name] = { k, cases: results, passedCases, total: cases.length, passK: cases.length ? passedCases / cases.length : 0 };
  }
  return report;
}

export function formatReport(report) {
  const lines = [];
  for (const [name, r] of Object.entries(report)) {
    // Rounded down, so 1.00 only ever means every case passed.
    lines.push(`${name}: pass^${r.k} = ${(Math.floor((r.passedCases * 100) / (r.total || 1)) / 100).toFixed(2)} (${r.passedCases}/${r.total} cases)`);
    for (const c of r.cases) {
      if (!c.passed) lines.push(`  FAIL ${c.id}: run ${c.failedRuns.join(", ")} of ${r.k}`);
    }
  }
  return lines.join("\n");
}
