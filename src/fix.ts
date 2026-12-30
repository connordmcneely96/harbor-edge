/**
 * Guided review, and a fix sent back (runway 304 / 649V). A person reads a pull request in Harbor, leaves notes on lines, and
 * sends them to the builder in one go. The builder pushes to the same pull request; a person reads it again and merges.
 *
 * This file holds the pure decisions; IntakeBrain (src/intake.ts) makes the calls.
 */

import { sayProblem } from "./live";
import { chapterOf, type PullFile } from "./review";

export interface FixNote { path: string; line: number | null; text: string }
export const NOTES_MAX = 12, NOTE_LEN = 600, ALL_LEN = 4000;

/** The notes as sent, checked: only files this pull request changes, only short plain text. Null when the shape is wrong. */
export function readNotes(x: unknown): FixNote[] | null {
  if (!Array.isArray(x) || !x.length || x.length > NOTES_MAX) return null;
  const out: FixNote[] = [];
  for (const n of x as Record<string, unknown>[]) {
    const line = n?.line ?? null;
    if (typeof n?.path !== "string" || n.path.length > 300 || typeof n.text !== "string" || (line !== null && (!Number.isInteger(line) || (line as number) < 1))) return null;
    out.push({ path: n.path, line: line as number | null, text: n.text.trim() });
  }
  return out;
}
/** Why these notes can't go out, or null. "" as a path means the whole pull request. */
export function notesProblem(notes: FixNote[], files: PullFile[]): string | null {
  const paths = new Set(files.map((f) => f.filename));
  let all = 0;
  for (const n of notes) {
    if (n.text.length > NOTE_LEN) return `Keep each note under ${NOTE_LEN} characters.`;
    const bad = sayProblem(n.text);
    if (bad) return bad;
    if (n.path && !paths.has(n.path)) return "A note points at a file this pull request doesn't change. Close it and open it again.";
    all += n.text.length;
  }
  return all > ALL_LEN ? "That is a lot at once. Send the most important notes first." : null;
}
/** What the new side of a file says on one line, read from its patch. Null when the patch doesn't show that line. */
export function lineAt(patch: string | undefined, line: number): string | null {
  let n = 0, hunk = false;
  for (const l of (patch ?? "").split("\n")) {
    const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (at) { n = Number(at[1]); hunk = true; continue; }
    if (!hunk || l.startsWith("-") || l.startsWith("\\")) continue;
    if (n === line) return l.slice(1);
    n++;
  }
  return null;
}
const bare = (s: string) => s.replace(/@(?=\w)/g, "").replace(/<!--|-->/g, "");
/** One comment the builder acts on. The words are quoted; the code is quoted from GitHub, never from the page. */
export function fixComment(notes: FixNote[], files: PullFile[], who: string, sha: string): string {
  const by = new Map(files.map((f) => [f.filename, f]));
  const name = bare(who).replace(/[\r\n[\]()<>*_`]/g, "").slice(0, 60) || "a teammate";
  const items = notes.map((n, i) => {
    const code = n.line ? lineAt(by.get(n.path)?.patch, n.line) : null, where = n.path ? `\`${n.path.replace(/`/g, "")}\`${n.line ? `, line ${n.line}` : ""}` : "The whole pull request";
    return [`**${i + 1}. ${where}**`, ...(code?.trim() ? ["", `    ${bare(code).slice(0, 200)}`] : []), "", ...bare(n.text).split(/\r?\n/).map((l) => `> ${l}`)].join("\n");
  });
  return `@claude ${notes.length === 1 ? "one note" : `${notes.length} notes`} from ${name}'s review, sent from Harbor, written on commit ${sha.slice(0, 7)}. Fix each one on this pull request's own branch; do not open another.\n\n${items.join("\n\n")}\n\nFollow AGENTS.md. Change only what the notes ask for. If a note is wrong or unclear, say so and leave that part alone. When you finish, answer each number in one line: what you changed, or why not. Never deploy. A person reads it again and merges.`;
}
/**
 * Runway 93: a unit sent back comes back alone. Which files of this pull request the new commits touched that no note named.
 * Tests and setup.sh (a copy of src/) follow the code, so they don't count; a note on the whole pull request covers everything.
 * `changed` is what differs between the commit the notes were written on and the new one; files that only came in from main are
 * not part of the pull request, so they are left out.
 */
export function strayed(noted: string[], changed: string[], inPull: string[]): string[] {
  if (noted.includes("")) return [];
  const named = new Set(noted), mine = new Set(inPull);
  return [...new Set(changed)].filter((f) => mine.has(f) && !named.has(f) && f !== "setup.sh" && chapterOf(f) !== "tests").sort();
}
/** What the person who sent the notes reads. `stray` null: GitHub could not be read, which is not "nothing else changed". */
export function answeredText(stray: string[] | null): string {
  if (!stray) return "Harbor couldn't read which files changed. Read it again before you merge.";
  if (!stray.length) return "It stayed in the files you noted. Read them again before you merge.";
  const show = stray.slice(0, 3).map((f) => f.split("/").pop()).join(", ");
  return `It also changed ${show}${stray.length > 3 ? ` and ${stray.length - 3} more` : ""}, which you didn't note. Read ${stray.length === 1 ? "that" : "those"} first.`;
}
/** What a careful reader checks first, from the files alone. It sorts attention; it judges nothing. */
export function lookFirst(files: PullFile[]): string[] {
  const out: string[] = [], name = (f: PullFile) => f.filename.split("/").pop()!;
  const code = files.filter((f) => chapterOf(f.filename) === "code"), tests = files.filter((f) => chapterOf(f.filename) === "tests");
  const guards = files.filter((f) => /(^|\/)(merge|tool-gate|door|spec|provider-rules|tenant|command-gate|main-guard|ci|deploy|dispatch|check-embeds)\.[\w.]+$|^\.github\//.test(f.filename));
  if (guards.length) out.push(`Touches the rules that guard Harbor: ${[...new Set(guards.map(name))].slice(0, 3).join(", ")}`);
  const lost = tests.filter((f) => f.status === "removed" || f.deletions > f.additions);
  if (lost.length) out.push(`Takes test lines away: ${lost.map(name).slice(0, 3).join(", ")}`);
  if (code.length && !tests.length) out.push("Changes code, and no test with it");
  const gone = files.filter((f) => f.status === "removed" && !lost.includes(f));
  if (gone.length) out.push(`Deletes ${gone.length === 1 ? name(gone[0]!) : `${gone.length} files`}`);
  const big = code.reduce((n, f) => n + f.additions + f.deletions, 0);
  if (big > 400) out.push(`A big change: ${big} lines of code`);
  return out;
}
