// PR QA steps parser and checker (runway 179, part 1).
// Pure core: no network, no model, caller passes time and text in.
// Exit codes:
//   0 - good
//   1 - missing or too thin
//   2 - could not read
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const EXIT_GOOD = 0;
export const EXIT_MISSING_OR_THIN = 1;
export const EXIT_COULD_NOT_READ = 2;

const KNOWN_HEADINGS = new Set([
  'qa',
  'testing',
  'test plan',
  'how to test',
  'how to verify',
  'steps to test',
  'manual testing',
  'verification',
]);

const PLACEHOLDER_RE = /^(?:n\/?a|none|tbd|todo|pending|skip(?:ped)?|not applicable|no changes?|\.\.\.|-|_|\s)*$/i;
const TEMPLATE_RE = /^(?:describe (?:how|the steps) you (?:tested|verified)|add (?:qa|testing) steps here|list steps to verify)/i;
const EXPECTED_RESULT_RE = /(?:->|=>|\b(?:expect(?:ed|s)?|should|verify|confirm|assert|shows?|returns?|displays?|renders?|passes?|fails?\s+with|outputs?|prints?|appears?|disappears?|stays?|is\s+(?:saved|created|deleted|blocked|rejected|shown|hidden|visible|empty|equal))\b)/i;
const ACTION_RE = /\b(?:open|go\s+to|navigate|click|tap|press|type|enter|submit|save|create|delete|edit|upload|download|run|execute|call|send|post|get|fetch|load|reload|refresh|visit|sign\s+in|log\s+in|switch|toggle|select|give|supply|trigger|start|stop|restart|kill|remove|add|put|set)\b/i;
const COMPUTER_RE = /\b(?:terminal|cli|shell|console|bash|zsh|npm\s+|node\s+|pnpm\s+|yarn\s+|git\s+|wrangler|curl|docker|sql|psql|sqlite|localhost|devtools|inspector|vscode|editor|command\s+line|run\s+`)/i;

function normalizeHeading(text) {
  return text.trim().replace(/[:\s]+$/, '').replace(/\s+/g, ' ').toLowerCase();
}

function stripCheckbox(text) {
  return text.replace(/^\[[ xX]?\]\s*/, '').trim();
}

/**
 * Extract QA/testing steps from a PR body string.
 * Ignores fenced code blocks and uses the first matching heading if duplicates appear.
 */
export function readSteps(body) {
  if (typeof body !== 'string') {
    return {
      status: 'could_not_read',
      heading: null,
      duplicateHeading: false,
      note: 'Body could not be read.',
      steps: [],
      rawSteps: [],
    };
  }
  // A template's hints often sit in a comment over several lines: blank them, keep the line numbers.
  const lines = body.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, (c) => c.replace(/[^\n]/g, '')).split('\n');
  let inFence = false;
  let fence = '';
  let sectionLevel = null;
  let sectionHeading = null;
  let duplicateHeading = false;
  let capturing = false;
  const rawSteps = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fence = fenceMatch[1];
      } else if (trimmed.startsWith(fence) && /^[`~]+$/.test(trimmed)) {
        inFence = false;
        fence = '';
      }
      continue;
    }
    if (inFence) continue;

    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      const norm = normalizeHeading(title);
      if (KNOWN_HEADINGS.has(norm)) {
        if (!sectionHeading) {
          sectionHeading = title;
          sectionLevel = level;
          capturing = true;
        } else {
          duplicateHeading = true;
          capturing = false;
        }
        continue;
      }
      if (capturing && level <= sectionLevel) {
        capturing = false;
      }
      continue;
    }

    if (!capturing) continue;

    // Strip HTML comments like template prompts.
    const noComments = trimmed.replace(/<!--[\s\S]*?-->/g, '').trim();
    if (!noComments) continue;

    const itemMatch = /^(?:\d+[.)]|[-*+])\s+(.*)$/.exec(noComments);
    if (itemMatch) {
      const text = stripCheckbox(itemMatch[1]);
      // A point under a step belongs to it: "1. Open the page" and below it "- Expected: the list".
      if (/^(?:\s{2,}|\t)/.test(rawLine) && rawSteps.length > 0) rawSteps[rawSteps.length - 1].text += `; ${text}`;
      else rawSteps.push({ line: i + 1, text });
    } else if (rawSteps.length > 0 && /^\s/.test(rawLine) && !noComments.startsWith('>')) {
      // Only an indented line continues the previous step.
      rawSteps[rawSteps.length - 1].text = `${rawSteps[rawSteps.length - 1].text} ${noComments}`.trim();
    } else if (!noComments.startsWith('<!--')) {
      rawSteps.push({ line: i + 1, text: noComments });
    }
  }

  if (!sectionHeading) {
    return {
      status: 'nothing_found',
      heading: null,
      duplicateHeading: false,
      note: 'No QA or testing heading found.',
      steps: [],
      rawSteps: [],
    };
  }

  const steps = rawSteps.filter((s) => {
    const t = s.text.trim();
    if (!t) return false;
    if (PLACEHOLDER_RE.test(t)) return false;
    if (TEMPLATE_RE.test(t)) return false;
    return true;
  });

  return {
    status: steps.length > 0 ? 'found' : 'nothing_found',
    heading: sectionHeading,
    duplicateHeading,
    note: duplicateHeading
      ? `Multiple QA headings found; used the first ("${sectionHeading}").`
      : null,
    steps,
    rawSteps,
  };
}

function stepList(parsed) {
  return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.steps) ? parsed.steps : [];
}

function stepText(s) {
  return typeof s === 'string' ? s : String(s?.text ?? '');
}

/**
 * Judge whether extracted steps are good, too thin, or none.
 * @param {object|Array} parsed - Result from readSteps() or an array of steps
 */
export function judge(parsed) {
  if (parsed && parsed.status === 'could_not_read') {
    return {
      verdict: 'could_not_read',
      exitCode: EXIT_COULD_NOT_READ,
      reasons: ['Could not read input body.'],
      goodCount: 0,
      thinCount: 0,
    };
  }
  const list = stepList(parsed);
  if (list.length === 0) {
    return {
      verdict: 'none',
      exitCode: EXIT_MISSING_OR_THIN,
      reasons: ['No usable QA steps found (empty, placeholder, or template text).'],
      goodCount: 0,
      thinCount: 0,
    };
  }

  let goodCount = 0;
  let thinCount = 0;
  const reasons = [];
  for (const s of list) {
    const text = stepText(s).trim();
    if (!text || PLACEHOLDER_RE.test(text) || TEMPLATE_RE.test(text)) continue;
    const hasAction = ACTION_RE.test(text);
    const hasExpected = EXPECTED_RESULT_RE.test(text);
    if (hasAction && hasExpected && text.length >= 16) {
      goodCount += 1;
    } else {
      thinCount += 1;
      reasons.push(`Step lacks ${!hasAction ? 'action' : 'expected result'}: "${text.slice(0, 60)}"`);
    }
  }

  if (goodCount === 0 && thinCount === 0) {
    return {
      verdict: 'none',
      exitCode: EXIT_MISSING_OR_THIN,
      reasons: ['All steps were empty or placeholder text.'],
      goodCount: 0,
      thinCount: 0,
    };
  }
  if (goodCount === 0 || thinCount > goodCount) {
    return {
      verdict: 'too_thin',
      exitCode: EXIT_MISSING_OR_THIN,
      reasons: reasons.length ? reasons : ['Steps are too thin to verify behavior.'],
      goodCount,
      thinCount,
    };
  }
  return { verdict: 'good', exitCode: EXIT_GOOD, reasons: [], goodCount, thinCount };
}

/**
 * Format short numbered lines to tick on a phone. Marks steps needing a computer.
 */
export function phoneList(parsed) {
  const list = stepList(parsed);
  if (list.length === 0) return 'No QA steps.';
  return list
    .map((s, idx) => {
      const text = stepText(s).replace(/\s+/g, ' ').trim();
      const short = text.length > 90 ? `${text.slice(0, 87)}...` : text;
      const tag = COMPUTER_RE.test(text) ? ' [computer]' : '';
      return `${idx + 1}. [ ] ${short}${tag}`;
    })
    .join('\n');
}

const NPM_RUN_RE = /\bnpm\s+(?:run(?:-script)?\s+(?:-{1,2}[\w-]+\s+)*([A-Za-z0-9:_][A-Za-z0-9:_.-]*)|(test|start)\b)/g;

/**
 * Report check commands named in steps that do not exist in package.json scripts.
 */
export function findMissingCommands(parsed, packageJsonScripts) {
  if (!packageJsonScripts || typeof packageJsonScripts !== 'object') {
    return { status: 'not_on_record', missing: [] };
  }
  const missing = new Set();
  for (const s of stepList(parsed)) {
    const text = stepText(s);
    NPM_RUN_RE.lastIndex = 0;
    let m;
    while ((m = NPM_RUN_RE.exec(text)) !== null) {
      const name = (m[1] ?? m[2]).replace(/[.:]+$/, '');
      if (!Object.prototype.hasOwnProperty.call(packageJsonScripts, name)) {
        missing.add(name);
      }
    }
  }
  return { status: 'checked', missing: [...missing].sort() };
}

/**
 * Full pure evaluation helper for a PR body.
 */
export function evaluateBody(body, options = {}) {
  const now =
    typeof options?.now === 'function'
      ? options.now()
      : typeof options?.now === 'number'
        ? options.now
        : null;
  const parsed = readSteps(body);
  const judgment = judge(parsed);
  const commands = findMissingCommands(parsed, options?.scripts);
  return {
    checkedAt: now,
    parsed,
    judgment,
    commands,
    phone: phoneList(parsed),
    exitCode: judgment.exitCode,
  };
}

function runCli(argv) {
  const filePath = argv[2];
  if (!filePath) {
    process.stderr.write('Usage: node scripts/qa-steps.mjs <body.md> [package.json]\n');
    return EXIT_COULD_NOT_READ;
  }
  let body;
  try {
    body = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    process.stderr.write(`Could not read ${filePath}: ${err?.message ?? String(err)}\n`);
    return EXIT_COULD_NOT_READ;
  }
  let scripts = null;
  if (argv[3]) {
    try {
      const pkg = JSON.parse(fs.readFileSync(argv[3], 'utf8'));
      scripts = pkg?.scripts ?? null;
    } catch (err) {
      process.stderr.write(`Could not read ${argv[3]}: ${err?.message ?? String(err)}\n`);
      return EXIT_COULD_NOT_READ;
    }
  }
  const result = evaluateBody(body, { scripts, now: Date.now() });
  if (result.parsed.note) {
    process.stdout.write(`${result.parsed.note}\n`);
  }
  process.stdout.write(`${result.judgment.verdict}\n${result.phone}\n`);
  if (result.commands.status === 'checked' && result.commands.missing.length > 0) {
    process.stdout.write(`Missing scripts: ${result.commands.missing.join(', ')}\n`);
  }
  return result.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runCli(process.argv);
}
