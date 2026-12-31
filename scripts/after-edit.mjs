// Quick checks right after an edit (runway 128, part 1).
// Pure module: no network, no model, no file writes, no shell interpolation.
// Exit codes:
//   0 - all planned checks passed
//   2 - fix this now (a check failed on the code)
//   1 - a check itself could not run ("could not run" is never "fine")
import path from 'node:path';

export const EXIT_OK = 0;
export const EXIT_COULD_NOT_RUN = 1;
export const EXIT_FIX_NOW = 2;
export const MAX_OUTPUT_LINES = 20;

const DELETED_STATUSES = new Set(['D', 'deleted', 'delete']);
const RENAMED_STATUSES = new Set(['R', 'renamed', 'rename']);

/** Our TypeScript tests need the repo's own loader. */
const hooks = () => ['--import', './test/hooks.mjs'];

function normalizeEntry(entry) {
  if (typeof entry === 'string') {
    return { path: entry, status: 'modified' };
  }
  if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') {
    return { path: null, status: 'invalid' };
  }
  const rawStatus = entry.status ?? (entry.deleted ? 'deleted' : entry.renamed ? 'renamed' : 'modified');
  return {
    path: entry.path,
    status: String(rawStatus),
    renamedFrom: entry.renamedFrom ?? null,
    content: entry.content,
    readError: entry.readError ?? null,
  };
}

function isInsideRepo(filePath, repoRoot) {
  if (!filePath || filePath.includes('\0')) return false;
  if (filePath.startsWith('..')) return false;
  if (path.posix.isAbsolute(filePath) || path.win32.isAbsolute(filePath)) {
    if (!repoRoot) return false;
    const normalizedRoot = path.posix.resolve(repoRoot.replace(/\\/g, '/'));
    const normalizedFile = path.posix.resolve(filePath.replace(/\\/g, '/'));
    const rel = path.posix.relative(normalizedRoot, normalizedFile);
    return rel !== '' && !rel.startsWith('..') && !path.posix.isAbsolute(rel);
  }
  const resolved = path.posix.normalize(filePath.replace(/\\/g, '/'));
  return !resolved.startsWith('..') && resolved !== '.';
}

function toRepoRelative(filePath, repoRoot) {
  const posixPath = filePath.replace(/\\/g, '/');
  if (path.posix.isAbsolute(posixPath) && repoRoot) {
    const normalizedRoot = path.posix.resolve(repoRoot.replace(/\\/g, '/'));
    return path.posix.relative(normalizedRoot, path.posix.resolve(posixPath));
  }
  const rel = path.posix.normalize(posixPath).replace(/^\.\//, '');
  return rel.startsWith('-') ? `./${rel}` : rel; // a file named like an option stays a file
}

function findMatchingTest(relPath, repo) {
  const existing = repo?.existingTests instanceof Set
    ? repo.existingTests
    : Array.isArray(repo?.existingTests)
      ? new Set(repo.existingTests.map((p) => p.replace(/\\/g, '/')))
      : Array.isArray(repo?.files)
        ? new Set(repo.files.map((p) => p.replace(/\\/g, '/')))
        : null;
  if (existing === null) {
    return { status: 'not_on_record', testPath: null };
  }
  const ext = path.posix.extname(relPath);
  const base = path.posix.basename(relPath, ext);
  if (!base || relPath.startsWith('test/')) {
    return { status: 'self_or_none', testPath: null };
  }
  const candidates = [`test/${base}.test.mjs`, `test/${base}.test.ts`, `test/${base}.test.js`];
  for (const candidate of candidates) {
    if (existing.has(candidate)) {
      return { status: 'found', testPath: candidate };
    }
  }
  return { status: 'nothing_found', testPath: null };
}

/**
 * Plan quick checks for the files just changed.
 * @param {Array<string|object>} files
 * @param {{ root?: string, existingTests?: string[]|Set<string>, files?: string[], now?: (() => number)|number }} repo
 */
export function planChecks(files, repo = {}) {
  const nowMs = typeof repo?.now === 'function' ? repo.now() : (typeof repo?.now === 'number' ? repo.now : null);
  const checks = [];
  const skipped = [];
  const notes = [];
  const seenChecks = new Set();
  let tsTypecheckAdded = false;
  const list = Array.isArray(files) ? files : [];
  const repoRoot = typeof repo?.root === 'string' ? repo.root : null;

  function addCheck(check) {
    const key = `${check.kind}:${check.file}:${(check.args ?? []).join('\0')}`;
    if (seenChecks.has(key)) return;
    seenChecks.add(key);
    checks.push(check);
  }

  for (const raw of list) {
    const entry = normalizeEntry(raw);
    if (!entry.path || entry.status === 'invalid') {
      skipped.push({ file: null, reason: 'invalid_entry', message: 'Skipped invalid file entry.' });
      continue;
    }
    if (DELETED_STATUSES.has(entry.status)) {
      skipped.push({ file: entry.path, reason: 'deleted', message: `Skipped deleted file: ${entry.path}` });
      continue;
    }
    if (RENAMED_STATUSES.has(entry.status) || entry.renamedFrom) {
      skipped.push({ file: entry.path, reason: 'renamed', message: `Skipped renamed file: ${entry.path}` });
      continue;
    }
    if (!isInsideRepo(entry.path, repoRoot)) {
      skipped.push({ file: entry.path, reason: 'outside_repo', message: `Skipped file outside repo: ${entry.path}` });
      continue;
    }

    const rel = toRepoRelative(entry.path, repoRoot);
    const ext = path.posix.extname(rel).toLowerCase();

    if (ext === '.mjs' || ext === '.js') {
      addCheck({ kind: 'syntax-js', file: rel, cmd: 'node', args: ['--check', rel] });
    } else if (ext === '.ts') {
      if (!tsTypecheckAdded) {
        tsTypecheckAdded = true;
        addCheck({ kind: 'typecheck', file: rel, cmd: 'npm', args: ['run', 'typecheck'] });
      }
    } else if (ext === '.json') {
      addCheck({
        kind: 'json-parse',
        file: rel,
        cmd: 'json-parse',
        args: [rel],
        content: entry.content,
        readError: entry.readError,
      });
    } else if (ext === '.sh') {
      addCheck({ kind: 'syntax-sh', file: rel, cmd: 'bash', args: ['-n', rel] });
    } else {
      skipped.push({ file: rel, reason: 'unsupported', message: `No quick check for ${rel}` });
      continue;
    }

    if (rel.startsWith('test/') && (ext === '.mjs' || ext === '.js' || ext === '.ts')) {
      addCheck({ kind: 'test-file', file: rel, cmd: 'node', args: [...hooks(rel), '--test', rel] });
      continue;
    }

    const testMatch = findMatchingTest(rel, repo);
    if (testMatch.status === 'found') {
      addCheck({ kind: 'test-file', file: testMatch.testPath, cmd: 'node', args: [...hooks(testMatch.testPath), '--test', testMatch.testPath] });
    } else if (testMatch.status === 'nothing_found') {
      notes.push(`No matching test found for ${rel}`);
    } else if (testMatch.status === 'not_on_record') {
      notes.push(`Test index not on record for ${rel}`);
    }
  }

  return { checks, skipped, notes, plannedAt: nowMs, unreadable: !Array.isArray(files) };
}

function getLineFromJsonError(text, errorMessage) {
  const lineCol = /line\s+(\d+)/i.exec(errorMessage);
  if (lineCol) return Number(lineCol[1]);
  const posMatch = /position\s+(\d+)/i.exec(errorMessage);
  if (posMatch) {
    const pos = Number(posMatch[1]);
    if (Number.isFinite(pos) && pos >= 0 && typeof text === 'string') {
      return text.slice(0, pos).split('\n').length;
    }
  }
  // Newer Node versions name the bad token but give no position: find it.
  if (typeof text === 'string') {
    const tok = /Unexpected token '(.)'/.exec(errorMessage);
    if (tok) {
      for (let i = text.indexOf(tok[1]); i !== -1; i = text.indexOf(tok[1], i + 1)) {
        try {
          JSON.parse(text.slice(0, i + 1));
        } catch (err) {
          if (String(err?.message).startsWith(`Unexpected token '${tok[1]}'`)) {
            return text.slice(0, i).split('\n').length;
          }
        }
      }
    }
    if (/end of JSON input|Unterminated/i.test(errorMessage)) {
      return text.replace(/\s+$/, '').split('\n').length;
    }
  }
  return null;
}

function extractLineNumber(output) {
  if (!output) return null;
  const match = /:(\d+)(?::\d+)?/.exec(output);
  if (match) return Number(match[1]);
  const lineMatch = /line\s+(\d+)/i.exec(output);
  if (lineMatch) return Number(lineMatch[1]);
  return null;
}

function trimLines(text, maxLines = MAX_OUTPUT_LINES) {
  if (!text) return [];
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  if (lines.length <= maxLines) return lines;
  return lines.slice(0, maxLines);
}

/**
 * Execute a check plan using the caller-provided runner.
 * Stops at the first real failure (exit code 2) or execution error (exit code 1).
 * @param {{ checks: Array<object>, skipped: Array<object>, notes: Array<string> }} plan
 * @param {(check: object) => Promise<object>|object} exec
 */
export async function run(plan, exec) {
  const results = [];
  const checks = Array.isArray(plan?.checks) ? plan.checks : [];

  function outcome(exitCode, status, check, line, output) {
    return {
      exitCode,
      status,
      failedCheck: check,
      file: check ? check.file : null,
      line,
      output,
      results,
      skipped: plan?.skipped ?? [],
      notes: plan?.notes ?? [],
    };
  }
  const couldNotRun = (check, message) => outcome(EXIT_COULD_NOT_RUN, 'could_not_run', check, null, trimLines(message));

  if (!Array.isArray(plan?.checks) || plan.unreadable) {
    return outcome(EXIT_COULD_NOT_RUN, 'could_not_run', null, null, ['The list of changed files could not be read.']);
  }
  if (checks.length > 0 && typeof exec !== 'function') {
    return outcome(EXIT_COULD_NOT_RUN, 'could_not_run', checks[0], null, ['Check runner not provided; cannot execute checks.']);
  }

  for (const check of checks) {
    if (check.kind === 'json-parse') {
      if (check.readError) {
        return couldNotRun(check, `Could not read ${check.file}: ${check.readError}`);
      }
      let rawText = check.content;
      if (rawText === undefined) {
        try {
          const readRes = await exec(check);
          if (readRes?.error || readRes?.readError) {
            const errMsg = readRes.readError || readRes.error?.message || String(readRes.error);
            return couldNotRun(check, `Could not read ${check.file}: ${errMsg}`);
          }
          if (typeof readRes?.exitCode === 'number' && readRes.exitCode !== 0 && readRes.content === undefined) {
            const combined = [readRes.stderr, readRes.stdout].filter(Boolean).join('\n');
            const fix = readRes.exitCode === 2;
            return outcome(
              fix ? EXIT_FIX_NOW : EXIT_COULD_NOT_RUN,
              fix ? 'failed' : 'could_not_run',
              check,
              extractLineNumber(combined),
              trimLines(combined || `${check.file}: JSON check exited with ${readRes.exitCode}`),
            );
          }
          rawText = readRes?.content ?? readRes?.stdout;
        } catch (err) {
          return couldNotRun(check, `Could not run JSON check for ${check.file}: ${err?.message ?? String(err)}`);
        }
      }
      if (typeof rawText !== 'string') {
        return couldNotRun(check, `Could not read ${check.file}: missing content`);
      }
      try {
        JSON.parse(rawText);
        results.push({ check, exitCode: EXIT_OK, status: 'passed' });
      } catch (err) {
        const msg = err?.message ?? String(err);
        const line = getLineFromJsonError(rawText, msg);
        const header = line ? `${check.file}:${line}` : check.file;
        return outcome(EXIT_FIX_NOW, 'failed', check, line, trimLines(`${header}: Invalid JSON: ${msg}`));
      }
      continue;
    }

    let execRes;
    try {
      execRes = await exec(check);
    } catch (err) {
      const reason = err?.code === 'ENOENT' ? `Missing tool: ${check.cmd}` : (err?.message ?? String(err));
      return couldNotRun(check, `${check.file}: ${reason}`);
    }
    if (!execRes || typeof execRes !== 'object') {
      return couldNotRun(check, `${check.file}: Check runner returned no result.`);
    }
    if (execRes.error) {
      const reason = execRes.error?.code === 'ENOENT'
        ? `Missing tool: ${check.cmd}`
        : (execRes.error?.message ?? String(execRes.error));
      return couldNotRun(check, `${check.file}: ${reason}`);
    }
    const code = typeof execRes.exitCode === 'number' ? execRes.exitCode : execRes.code;
    if (typeof code !== 'number') {
      return couldNotRun(check, `${check.file}: Check runner did not return an exit code.`);
    }
    if (code === 0) {
      results.push({ check, exitCode: EXIT_OK, status: 'passed' });
      continue;
    }
    const combined = [execRes.stderr, execRes.stdout].filter(Boolean).join('\n');
    const line = extractLineNumber(combined);
    const outLines = trimLines(combined || `${check.file}: Check failed with exit code ${code}`);
    const isToolMissing = code === 127 || /\bspawn \S+ ENOENT\b/.test(combined);
    return isToolMissing
      ? outcome(EXIT_COULD_NOT_RUN, 'could_not_run', check, line, outLines)
      : outcome(EXIT_FIX_NOW, 'failed', check, line, outLines);
  }

  return outcome(EXIT_OK, checks.length ? 'passed' : 'nothing_to_check', null, null, []);
}
