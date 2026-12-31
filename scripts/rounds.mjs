#!/usr/bin/env node
// Rounds log command (runway 180, part 2): node scripts/rounds.mjs start|add|brief|best|close-note <file> [...]
// A small shell over scripts/rounds-ledger.mjs. This is the only place that reads the clock or touches a file.
// Writes go to a new file first, then swap in with rename, so a stop halfway never damages the log.
// Exit codes: 0 ok, 2 could not read, 3 not on record (no file), 4 nothing found, 5 stale (read again),
// 6 not enough checkers, 64 bad usage.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addRound, best, brief, parseLedger } from './rounds-ledger.mjs';

const EXIT = { ok: 0, could_not_read: 2, not_on_record: 3, nothing_found: 4, stale: 5, not_enough_checkers: 6, usage: 64 };

/** Read the file: { status:'ok', text } | { status:'not_on_record' } | { status:'could_not_read', error }. */
function readLog(file) {
  try {
    return { status: 'ok', text: readFileSync(file, 'utf8') };
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'not_on_record', error: 'No log file at that path.' };
    return { status: 'could_not_read', error: `Could not read the file: ${err?.code ?? err?.message ?? err}` };
  }
}

/** New file first, then swap. The temp name is unique, so two writers never share one. */
function swapIn(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    const fd = openSync(tmp, 'wx');
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

/** One writer at a time: a lock file made with 'wx'. A lock that stays is reported, never broken silently. */
function withLock(file, fn) {
  const lock = `${file}.lock`;
  let fd;
  try {
    mkdirSync(dirname(file), { recursive: true });
    fd = openSync(lock, 'wx');
  } catch (err) {
    if (err?.code === 'EEXIST') return { code: EXIT.stale, out: `Someone else is writing the log (${lock}). Read again and retry; if no one is, delete that file.` };
    return { code: EXIT.could_not_read, out: `Could not lock the log: ${err?.code ?? err?.message}` };
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(lock); } catch {}
  }
}

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) flags[a.slice(2)] = args[++i];
    else rest.push(a);
  }
  return { flags, rest };
}

/** Append one round. `expect` is the round count the agent last read; a different count means read again. */
function appendRound(file, round, expect, nowMs) {
  return withLock(file, () => {
    const r = readLog(file);
    if (r.status !== 'ok') return { code: EXIT[r.status], out: r.error };
    const parsed = parseLedger(r.text);
    if (parsed.status === 'could_not_read') return { code: EXIT.could_not_read, out: `Ledger could not be read, not touched: ${parsed.error}` };
    if (expect !== null && parsed.rounds.length !== expect) {
      return { code: EXIT.stale, out: `Stale: the log has ${parsed.rounds.length} rounds, you last read ${expect}. Run brief again, then add.` };
    }
    const res = addRound(r.text, round, nowMs);
    if (!res.ok) return { code: EXIT[res.status] ?? EXIT.could_not_read, out: res.error };
    swapIn(file, res.text);
    return { code: 0, out: `Added round #${res.round.round}.` };
  });
}

/** run(argv, {stdin, now}) -> { code, out }. `now` is read once per command, here and nowhere else. */
export function run(argv, { stdin = '', now = Date.now } = {}) {
  const [cmd, file, ...args] = argv;
  if (!['start', 'add', 'brief', 'best', 'close-note'].includes(cmd ?? '') || !file) {
    return { code: EXIT.usage, out: 'Usage: node scripts/rounds.mjs start|add|brief|best|close-note <file> [--json <round> | stdin] [--expect <rounds read>] [--proof <text>]' };
  }
  const { flags, rest } = parseFlags(args);
  let expect = null;
  if (flags.expect !== undefined) {
    expect = /^\d+$/.test(String(flags.expect)) ? Number(flags.expect) : NaN;
    if (Number.isNaN(expect)) return { code: EXIT.usage, out: '--expect must be a whole number (the rounds you last read).' };
  }

  if (cmd === 'start') {
    return withLock(file, () => {
      const r = readLog(file);
      if (r.status === 'ok') return { code: EXIT.stale, out: 'A log is already there; start never overwrites. Use add.' };
      if (r.status === 'could_not_read') return { code: EXIT.could_not_read, out: r.error };
      swapIn(file, '# Rounds Ledger\n\n');
      return { code: 0, out: 'Started an empty log.' };
    });
  }

  if (cmd === 'brief' || cmd === 'best') {
    const r = readLog(file);
    if (r.status !== 'ok') return { code: EXIT[r.status], out: r.error };
    const parsed = parseLedger(r.text);
    const code = EXIT[parsed.status] ?? 0;
    if (cmd === 'brief') return { code: parsed.status === 'ok' ? 0 : code, out: brief(r.text) };
    const b = best(r.text);
    if (b.status !== 'ok') return { code: EXIT[b.status] ?? EXIT.could_not_read, out: `${b.status}: ${b.error ?? 'no best round'}` };
    return { code: 0, out: `Best round #${b.best.round} (score ${b.bestScore}, commit ${b.commit ?? 'none'}); latest #${b.latest.round}; ${b.recommendation}` };
  }

  let round;
  if (cmd === 'add') {
    const raw = flags.json ?? stdin;
    if (!String(raw).trim()) return { code: EXIT.usage, out: 'Give the round as JSON with --json or on stdin. Empty input adds nothing.' };
    try {
      round = JSON.parse(raw);
    } catch (err) {
      return { code: EXIT.usage, out: `The round is not valid JSON: ${err.message}` };
    }
    if (!round || typeof round !== 'object' || Array.isArray(round)) return { code: EXIT.usage, out: 'The round must be a JSON object.' };
  } else {
    // close-note <file> <note words> --proof <proof>: a later round that repeats the words with a proof.
    const text = rest.join(' ');
    if (!text || !String(flags.proof ?? '').trim()) return { code: EXIT.usage, out: 'close-note needs the note in its exact words and --proof <what shows it is done>.' };
    const r = readLog(file);
    if (r.status !== 'ok') return { code: EXIT[r.status], out: r.error };
    const parsed = parseLedger(r.text);
    if (parsed.status !== 'ok') return { code: EXIT[parsed.status], out: parsed.error ?? 'No rounds recorded yet.' };
    const known = parsed.rounds.some((x) => (x.feedback ?? []).some((f) => f?.text === text));
    if (!known) return { code: EXIT.nothing_found, out: 'No note with exactly those words is on the log.' };
    round = { workedOn: 'Closed a note', why: 'The note was dealt with', feedback: [{ text, proof: flags.proof }] };
  }
  return appendRound(file, round, expect, now());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let stdin = '';
  if (process.argv[2] === 'add' && !process.stdin.isTTY) {
    try { stdin = readFileSync(0, 'utf8'); } catch {}
  }
  const { code, out } = run(process.argv.slice(2), { stdin });
  (code === 0 ? process.stdout : process.stderr).write(`${out}\n`);
  process.exit(code);
}
