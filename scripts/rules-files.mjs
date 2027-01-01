// Rules file auditor (runway 160, part 1).
// The checks are pure: no network, no model, no writes; files and time are passed in. The command at the end reads this repo.
//   node scripts/rules-files.mjs [--limit bytes]
// Exit: 0 nothing to look at, 3 something to look at, 2 could not read. It changes nothing and blocks nothing.

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_SIZE_LIMIT_BYTES = 32768;

const ROOT_AND_FOLDER_NAMES = new Set([
  'Agents.md',
  'Claude.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENT.md',
  'AGENTS.md',
]);

const RULE_DIRS = ['.grok/rules/', '.claude/rules/', '.cursor/rules/'];

function normalizePath(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Determine if a path is a rules file and which loaders read it.
 * @param {string} filePath
 */
export function classifyRulesFile(filePath) {
  const rel = normalizePath(filePath);
  if (!rel || rel.includes('\0')) return null;

  const base = path.posix.basename(rel);
  const dir = path.posix.dirname(rel);
  const depth = dir === '.' ? 0 : dir.split('/').filter(Boolean).length;
  const loaders = new Set();

  if (ROOT_AND_FOLDER_NAMES.has(base)) {
    loaders.add('grok-build');
  }
  if (base === 'AGENTS.md' || base === 'AGENT.md' || base === 'Agents.md') {
    loaders.add('agents-standard');
  }
  if (base === 'CLAUDE.md' || base === 'CLAUDE.local.md' || base === 'Claude.md') {
    loaders.add('claude-code');
  }
  if (rel.startsWith('.grok/rules/') || rel.includes('/.grok/rules/')) {
    loaders.add('grok-build');
  }
  if (rel.startsWith('.claude/rules/') || rel.includes('/.claude/rules/')) {
    loaders.add('grok-build');
    loaders.add('claude-code');
  }
  if (rel.startsWith('.cursor/rules/') || rel.includes('/.cursor/rules/')) {
    loaders.add('grok-build');
    loaders.add('cursor');
  }

  if (loaders.size === 0) return null;
  return {
    path: rel,
    base,
    dir: dir === '.' ? '' : dir,
    depth,
    loaders: [...loaders].sort(),
  };
}

function byteLength(str) {
  return Buffer.byteLength(str, 'utf8');
}

function normalizeAction(raw) {
  return raw
    .toLowerCase()
    .replace(/[`'".,;:!?()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract normalized rule statements from a file's text.
 * Maps "never push" and "do not push" to the same canonical action under polarity "forbid".
 */
export function extractRules(content) {
  const rules = [];
  if (typeof content !== 'string') return rules;
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let fence = '';
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    // An example in a code block is not a rule.
    const f = /^(`{3,}|~{3,})/.exec(raw);
    if (f) { if (!fence) fence = f[1]; else if (raw.startsWith(fence)) fence = ''; continue; }
    if (fence || !raw || raw.startsWith('#')) continue;
    const whole = raw.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/\*\*|__/g, '');
    // Rules often sit in the middle of a line: every sentence is read by itself.
    for (const text of whole.split(/(?<=[.;:!?])\s+/)) {
      const forbid = /^(?:please\s+)?(?:(?:you|agents?)\s+)?(?:never|do\s+not|don['’]?t|must\s+(?:not|never)|may\s+not|cannot|can['’]?t|should\s+not|shouldn['’]?t)\s+(.+)$/i.exec(text);
      const ask = forbid ? null : /^(?:please\s+)?(?:(?:you|agents?)\s+)?(?:always|must|may|allowed\s+to|should)\s+(.+)$/i.exec(text);
      const action = normalizeAction((forbid ?? ask)?.[1] ?? '');
      if (!action) continue;
      const polarity = forbid ? 'forbid' : 'allow_or_require';
      // `whole` is the full sentence this piece was cut from, so a rule can be read alone. The id still comes from `text`.
      const sentence = whole.split(/(?<=[.!?])\s+/).find((x) => x.includes(text)) ?? text;
      rules.push({ line: i + 1, polarity, action, key: `${polarity}:${action}`, text, whole: sentence.replace(/^\|\s*/, '').replace(/\s*\|$/, '').trim() });
    }
  }
  return rules;
}

const FILE_REF_RE = /`([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`/g;
const CMD_REF_RE = /`npm\s+run\s+(?:-{1,2}[\w-]+\s+)*([A-Za-z0-9:_][A-Za-z0-9:_-]*)(?=[\s`])/g;

/**
 * Audit rules files in a repo snapshot.
 * Distinguishes "could_not_read", "not_on_record", and "nothing_found".
 *
 * @param {{
 *   files?: Array<{ path: string, content?: string, readError?: string }>,
 *   allPaths?: string[] | Set<string>,
 *   commands?: string[] | Set<string>,
 *   sizeLimitBytes?: number,
 *   now?: number | (() => number),
 * }} repo
 */
export function auditRulesFiles(repo = {}) {
  const checkedAt = typeof repo?.now === 'function' ? repo.now() : (typeof repo?.now === 'number' ? repo.now : null);
  const sizeLimitBytes =
    typeof repo?.sizeLimitBytes === 'number' && repo.sizeLimitBytes >= 0
      ? repo.sizeLimitBytes
      : DEFAULT_SIZE_LIMIT_BYTES;

  if (!Array.isArray(repo?.files)) {
    return {
      status: 'not_on_record',
      checkedAt,
      rulesFiles: [],
      findings: [],
      unreadable: [],
    };
  }

  const allPathsSet =
    repo.allPaths instanceof Set
      ? new Set([...repo.allPaths].map(normalizePath))
      : Array.isArray(repo.allPaths)
        ? new Set(repo.allPaths.map(normalizePath))
        : null;

  const commandsSet =
    repo.commands instanceof Set
      ? repo.commands
      : Array.isArray(repo.commands)
        ? new Set(repo.commands)
        : null;

  const rulesFiles = [];
  const findings = [];
  const unreadable = [];
  const seenExact = new Map();
  const seenFolded = new Map();
  const rulesByAction = new Map();
  const rulesByCanonical = new Map();

  for (const item of repo.files) {
    if (!item || typeof item.path !== 'string') continue;
    const info = classifyRulesFile(item.path);
    if (!info) continue;

    // Detect duplicate / loaded twice (exact repeat or case collision in same folder).
    const exactCount = (seenExact.get(info.path) ?? 0) + 1;
    seenExact.set(info.path, exactCount);
    if (exactCount > 1) {
      findings.push({
        kind: 'loaded_twice',
        file: info.path,
        line: 1,
        message: `${info.path} is listed more than once and may be loaded twice.`,
      });
    }

    const folded = info.path.toLowerCase();
    const priorFolded = seenFolded.get(folded);
    if (priorFolded && priorFolded !== info.path) {
      findings.push({
        kind: 'loaded_twice',
        file: info.path,
        line: 1,
        message: `${info.path} collides case-insensitively with ${priorFolded} and may be loaded twice.`,
      });
    } else {
      seenFolded.set(folded, info.path);
    }

    rulesFiles.push(info);

    if (item.readError) {
      unreadable.push({ file: info.path, reason: String(item.readError) });
      findings.push({
        kind: 'could_not_read',
        file: info.path,
        line: 1,
        message: `Could not read ${info.path}: ${item.readError}.`,
      });
      continue;
    }

    if (typeof item.content !== 'string') {
      unreadable.push({ file: info.path, reason: 'missing content' });
      findings.push({
        kind: 'could_not_read',
        file: info.path,
        line: 1,
        message: `Could not read ${info.path}: content is missing.`,
      });
      continue;
    }

    // Size limit check.
    const bytes = byteLength(item.content);
    if (bytes > sizeLimitBytes) {
      findings.push({
        kind: 'over_size_limit',
        file: info.path,
        line: 1,
        message: `${info.path} is ${bytes} bytes, over the ${sizeLimitBytes} byte limit.`,
      });
    }

    // CLAUDE.md pointer to AGENTS.md check.
    if (info.base === 'CLAUDE.md' || info.base === 'Claude.md') {
      if (!/AGENTS\.md/.test(item.content)) {
        findings.push({
          kind: 'claude_missing_agents_pointer',
          file: info.path,
          line: 1,
          message: `${info.path} does not point to AGENTS.md.`,
        });
      }
    }

    // Missing file / command references (only when the corresponding index is provided).
    const lines = item.content.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (allPathsSet) {
        FILE_REF_RE.lastIndex = 0;
        let m;
        while ((m = FILE_REF_RE.exec(line)) !== null) {
          const refPath = normalizePath(m[1]);
          if (!allPathsSet.has(refPath)) {
            findings.push({
              kind: 'missing_ref',
              file: info.path,
              line: i + 1,
              message: `Names file ${refPath}, which is not in the repo.`,
            });
          }
        }
      }
      if (commandsSet) {
        CMD_REF_RE.lastIndex = 0;
        let m;
        while ((m = CMD_REF_RE.exec(line)) !== null) {
          const cmdName = m[1];
          if (!commandsSet.has(cmdName)) {
            findings.push({
              kind: 'missing_ref',
              file: info.path,
              line: i + 1,
              message: `Names command "npm run ${cmdName}", which is not on record.`,
            });
          }
        }
      }
    }

    // Extract normalized rules for duplicate / disagreement / deeper-only forbid checks.
    const rules = extractRules(item.content);
    for (const r of rules) {
      const entry = { ...r, file: info.path, depth: info.depth };
      if (!rulesByCanonical.has(r.key)) rulesByCanonical.set(r.key, []);
      rulesByCanonical.get(r.key).push(entry);

      if (!rulesByAction.has(r.action)) rulesByAction.set(r.action, []);
      rulesByAction.get(r.action).push(entry);
    }
  }

  // Same rule in two files with different words.
  for (const entries of rulesByCanonical.values()) {
    const distinctFiles = new Set(entries.map((e) => e.file));
    if (distinctFiles.size < 2) continue;
    const distinctTexts = new Set(entries.map((e) => e.text.toLowerCase()));
    if (distinctTexts.size >= 2) {
      const first = entries[0];
      const other = entries.find((e) => e.file !== first.file);
      findings.push({
        kind: 'duplicate_rule',
        file: other.file,
        line: other.line,
        message: `Repeats the same rule as ${first.file}:${first.line} using different words.`,
      });
    }
  }

  // Disagreements between files (forbid vs allow_or_require for same action).
  for (const [action, entries] of rulesByAction.entries()) {
    const forbids = entries.filter((e) => e.polarity === 'forbid');
    const allows = entries.filter((e) => e.polarity === 'allow_or_require');
    if (forbids.length > 0 && allows.length > 0) {
      const f = forbids[0];
      const a = allows[0];
      if (f.file !== a.file || f.line !== a.line) {
        findings.push({
          kind: 'disagreement',
          file: a.file,
          line: a.line,
          message: `Disagrees with ${f.file}:${f.line} on "${action}".${f.depth === a.depth ? '' : ` The deeper file wins: ${f.depth > a.depth ? f.file : a.file}.`}`,
        });
      }
    }
  }

  // Forbid rules that stand only in a deeper file (depth > 0).
  for (const [key, entries] of rulesByCanonical.entries()) {
    if (!key.startsWith('forbid:')) continue;
    const hasRoot = entries.some((e) => e.depth === 0);
    if (!hasRoot) {
      for (const e of entries) {
        if (e.depth > 0) {
          findings.push({
            kind: 'deeper_only_forbid',
            file: e.file,
            line: e.line,
            message: `Forbid rule lives only in deeper file ${e.file}; another agent may never load it.`,
          });
        }
      }
    }
  }

  if (rulesFiles.length === 0) {
    return {
      status: 'nothing_found',
      checkedAt,
      rulesFiles: [],
      findings: [
        {
          kind: 'no_rules_files',
          file: '(repo)',
          line: 0,
          message: 'No rules files found in this repo.',
        },
      ],
      unreadable: [],
    };
  }

  return {
    status: unreadable.length > 0 ? 'could_not_read' : 'checked',
    checkedAt,
    rulesFiles,
    findings,
    unreadable,
  };
}

/**
 * Print file, line, and one sentence per finding. Changes nothing.
 */
export function formatReport(analysis) {
  if (!analysis || analysis.status === 'not_on_record') {
    return 'Rules audit: not on record (no file list provided).';
  }
  if (analysis.status === 'could_not_list') return 'Rules audit: could not list the files in this repo.';
  if (analysis.status === 'nothing_found') {
    return '(repo):0: No rules files found in this repo.';
  }
  const lines = [];
  for (const rf of analysis.rulesFiles) {
    lines.push(`${rf.path}:1: Loaded by ${rf.loaders.join(', ')} (depth ${rf.depth}).`);
  }
  for (const f of analysis.findings) {
    lines.push(`${f.file}:${f.line}: ${f.message}`);
  }
  return lines.join('\n');
}

/** Reads this repo through git, so only tracked files count. */
export function readRepo(cwd = '.') {
  let list;
  try { list = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch { return null; }
  const files = list.filter((p) => classifyRulesFile(p)).map((p) => {
    try { return { path: p, content: readFileSync(path.join(cwd, p), 'utf8') }; } catch (e) { return { path: p, readError: e?.code ?? 'unknown' }; }
  });
  let commands = null;
  try { commands = Object.keys(JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts ?? {}); } catch { /* no package.json: commands are not checked */ }
  return { files, allPaths: list, ...(commands ? { commands } : {}) };
}

export function main(argv, log = console, cwd = '.') {
  const i = argv.indexOf('--limit');
  const limit = i < 0 ? undefined : Number(argv[i + 1]);
  if (limit !== undefined && !(Number.isFinite(limit) && limit > 0)) { log.error('--limit needs a number of bytes.'); return 2; }
  const repo = readRepo(cwd);
  if (!repo) { log.log(formatReport({ status: 'could_not_list' })); return 2; }
  const a = auditRulesFiles({ ...repo, sizeLimitBytes: limit, now: Date.now() });
  log.log(formatReport(a));
  return a.status === 'could_not_read' ? 2 : a.findings.length ? 3 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
