#!/usr/bin/env node
// Which prompts Harbor sends to a model have a score, and did one change since it was scored (runway 269, part 3).
//   node scripts/prompt-scores.mjs            lists each prompt: scored, changed since scored, or not scored
//   node scripts/prompt-scores.mjs --check    also fails when a score is under 14 or under the last saved score
// Pure code: reads src/ and docs/prompt-scores.json, asks no model, edits nothing. The rules are in src/prompt-score.ts.
// "Not scored" and "changed since scored" are lines in the list, not failures, or nothing new could ever be added.
// Exit: 0 fine · 1 the check failed · 2 something could not be read.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

await import("../test/hooks.mjs"); // the rules are written in the repo's own TypeScript
const { SHEET, SHIP_FROM, SCORE_TOTAL, baseline, checkScore, mayShip } = await import("../src/prompt-score.ts");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every prompt Harbor sends to a model, by name. The text is the part of the source file from `start` up to the first
 * `end` after it, so a changed word changes the fingerprint. A new prompt gets a line here.
 */
export const PROMPTS = [
  { name: "spec-writer", file: "src/spec.ts", start: "export function writerPrompt(", end: "/** The spec as the team sees it" },
  { name: "intake-reader", file: "src/intake.ts", start: '"Summarize the public item below', end: '].filter(Boolean).join("\\n");' },
  { name: "intake-card", file: "src/intake.ts", start: '"Turn the item below into one card', end: '].filter(Boolean).join("\\n");' },
  { name: "sprint-proposal", file: "src/intake.ts", start: "`Act as a principal systems architect.", end: '].join("\\n");' },
  { name: "cross-check", file: "src/cross-check.ts", start: "export function blindAsk(", end: "const askFor = " },
  { name: "planning-round", file: "src/sprint-autopilot.ts", start: "export function planningPrompt(", end: "export function seatEnginePlan(" },
];

const nameKey = (s) => String(s).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** The text of one prompt, or null when the file or the anchors can't be found ("could not read", never empty text). */
export function promptText(p, root = ROOT) {
  let src;
  try {
    src = readFileSync(join(root, p.file), "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
  const a = src.indexOf(p.start);
  if (a < 0) return null;
  const b = src.indexOf(p.end, a + p.start.length);
  return b < 0 ? null : src.slice(a, b);
}

/** Work out each prompt's line. Returns { rows, errors }; errors are reasons something could not be read or is wrong. */
export function assess(saved, prompts = PROMPTS, root = ROOT) {
  const errors = [];
  if (!saved || typeof saved !== "object" || !Array.isArray(saved.prompts)) {
    return { rows: [], errors: ["the score file could not be read: it has no list of prompts"] };
  }
  const known = new Set(prompts.map((p) => nameKey(p.name)));
  for (const s of saved.prompts) {
    if (!s || typeof s !== "object" || typeof s.name !== "string" || !s.name.trim()) errors.push("a line in the score file has no name");
    else if (!known.has(nameKey(s.name))) errors.push(`the score file names "${s.name}", which is not a prompt in the list`);
  }
  const byName = new Map();
  for (const s of saved.prompts) {
    if (!s || typeof s.name !== "string") continue;
    const k = nameKey(s.name);
    if (byName.has(k)) errors.push(`the score file names "${s.name}" twice`);
    else byName.set(k, s);
  }

  const rows = [];
  for (const p of prompts) {
    const text = promptText(p, root);
    if (text === null) {
      errors.push(`${p.name}: the prompt could not be found in ${p.file}`);
      rows.push({ name: p.name, state: "could not read", score: null, notes: [] });
      continue;
    }
    const s = byName.get(nameKey(p.name)) ?? {};
    const b = baseline([{ name: p.name, text, fingerprint: s.fingerprint, score: s.score, grader: s.grader, date: s.date }]);
    if (!b.ok) {
      errors.push(...b.errors.map((e) => `${p.name}: ${e}`));
      rows.push({ name: p.name, state: "could not read", score: null, notes: [] });
      continue;
    }
    const e = b.entries[0];
    const notes = [];
    if (e.state === "scored") {
      if (typeof s.fingerprint !== "string") errors.push(`${p.name}: a score is saved without the fingerprint of its text`);
      const c = checkScore(SHEET, s.answers, s.grader, s.writer);
      if (!c.ok) errors.push(...c.errors.map((x) => `${p.name}: ${x}`));
      else if (c.score !== e.score) errors.push(`${p.name}: the saved score is ${e.score} but its answers add up to ${c.score}`);
      const d = mayShip(e.score, s.lastScore);
      if (!d.ok) errors.push(...d.errors.map((x) => `${p.name}: ${x}`));
      else if (!d.ship) errors.push(`${p.name}: ${d.reason}`);
      else notes.push(d.reason);
    } else if (e.state === "changed since scored") {
      notes.push(typeof s.score === "number" ? `was ${s.score}, lost with the change` : "its score is lost with the change");
    } else if (typeof s.note === "string" && s.note.trim()) notes.push(s.note.trim());
    rows.push({ name: p.name, state: e.state, score: e.score, grader: e.grader, fingerprint: e.fingerprint, notes });
  }
  return { rows, errors };
}

export function lines(rows) {
  return rows.map((r) => {
    const pts = r.score === null ? "" : ` ${r.score}/${SCORE_TOTAL}`;
    const by = r.grader ? ` (grader: ${r.grader})` : "";
    return `${r.name}: ${r.state}${pts}${by}${r.notes.length ? ` — ${r.notes.join("; ")}` : ""}`;
  });
}

export function main(argv, { root = ROOT, file = join(ROOT, "docs/prompt-scores.json"), log = console } = {}) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    log.error("Could not read docs/prompt-scores.json.");
    return 2;
  }
  const { rows, errors } = assess(saved, PROMPTS, root);
  for (const l of lines(rows)) log.log(l);
  if (!argv.includes("--check")) {
    for (const e of errors) log.error(`problem: ${e}`);
    return errors.length ? 1 : 0;
  }
  if (errors.length) {
    for (const e of errors) log.error(`FAIL ${e}`);
    log.error(`prompt scores: failed (a prompt must score ${SHIP_FROM} or more, and not less than its last saved score)`);
    return 1;
  }
  log.log("prompt scores: ok");
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
