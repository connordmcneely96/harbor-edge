// Check-file guard (runway 73 and 186): says when a pull request changes the checks that judge it.
//
// It runs in Harbor, from the deployed copy of main, so a pull request can't edit its judge. It started as a GitHub workflow on
// `pull_request_target`, which GitHub now switches off for public repos; Harbor hears about every pull request anyway. It reads
// the list of changed files and runs none of the code. It adds the label `touches-checks` and one comment. It blocks nothing
// and approves nothing: a person reads those files first and merges.

export interface PullFile { filename: string; previous_filename?: string; status?: string; changes?: number; additions?: number; deletions?: number; patch?: string }
export interface Finding { file: string; why: string }

export const LABEL = "touches-checks";
export const MARK = "<!-- harbor-check-guard -->";

/** Files that decide what may pass, merge, deploy or be approved. First match wins; the words go in the comment. */
export const GUARDED: [RegExp, string][] = [
  [/^\.github\//, "workflows: they check, merge and deploy"],
  [/^scripts\/(check-embeds|dispatch|risk-label)\.mjs$/, "scripts that judge a change"],
  [/(^|\/)command-gate[\w.-]*\.(mjs|js|json)$|(^|\/)\.claude\/(settings[\w.-]*\.json$|hooks\/)/, "the command gate"],
  [/^src\/(guard|admission|merge|spec|tool-gate|provider-rules|door|tenant|loop-guard|contract|risk)\.ts$/, "rules in code for approving, merging and reaching tools"],
  [/^harbor\.config\.env$/, "who may merge, approve and resume"],
  [/(^|\/)(package\.json|tsconfig\.json)$/, "what `npm test` and the typecheck run"],
];
/** The rule files grow with most changes, so only a line taken out or reworded counts. */
const RULES = /^(AGENTS|CLAUDE|DESIGN)\.md$/;
const TEST = /(^|\/)(test|tests|__tests__)\/|\.test\.[cm]?[jt]sx?$/;
const SKIP = /^[+]\s*(?:(?:test|it|describe)\.(?:skip|todo|only)\b|(?:xit|xtest|xdescribe)\b)|^\+.*\{\s*(?:skip|todo)\s*:/m;

/** What a reader should look at first: guarded files, and tests that lost checks. New tests alone are never a finding. */
export function findings(files: PullFile[] | null | undefined): Finding[] {
  const out: Finding[] = [];
  for (const f of files ?? []) {
    const names = [f.filename, f.previous_filename].filter((n): n is string => !!n);
    const hit = GUARDED.find(([re]) => names.some((n) => re.test(n)));
    if (hit) { out.push({ file: f.filename, why: hit[1] }); continue; }
    if (names.some((n) => RULES.test(n))) { const gone = (f.patch ?? "").match(/^-(?!--\s).*\S/gm)?.length ?? 0; if (gone || !f.patch) out.push({ file: f.filename, why: gone ? `${gone} rule ${gone === 1 ? "line" : "lines"} removed or reworded` : "too long to read here" }); continue; }
    if (!names.some((n) => TEST.test(n))) continue;
    const patch = f.patch ?? "";
    const lost = (patch.match(/^-.*\bassert\b|^-.*\bexpect\(/gm) ?? []).length, won = (patch.match(/^\+.*\bassert\b|^\+.*\bexpect\(/gm) ?? []).length;
    if (f.status === "removed") out.push({ file: f.filename, why: "a test file is deleted" });
    else if (f.status === "renamed" && !TEST.test(f.filename)) out.push({ file: f.filename, why: "a test file no longer runs as a test" });
    else if (SKIP.test(patch)) out.push({ file: f.filename, why: "a test is skipped, or only one is run" });
    else if (lost > won) out.push({ file: f.filename, why: `${lost} checks removed, ${won} added` });
    else if (lost > 0) out.push({ file: f.filename, why: `${lost} existing ${lost === 1 ? "check" : "checks"} changed` });
    else if (!f.patch && (f.changes ?? 0) > 0) out.push({ file: f.filename, why: "too long to read here" });
  }
  return out;
}
const safe = (s: unknown) => String(s).replace(/[`\r\n<>@|]/g, "");
export function comment(list: Finding[], cut = false): string {
  if (!list.length && !cut) return `${MARK}\n✅ This pull request no longer changes any check, gate or existing test.`;
  const rows = list.slice(0, 20).map((x) => `- \`${safe(x.file)}\`: ${x.why}`);
  return [MARK, "🧭 **This change touches the checks that judge it.** Read these first:", "", ...rows, ...(list.length > 20 ? [`- and ${list.length - 20} more`] : []), ...(cut ? ["- it changes too many files to list them all here"] : []), "", "Nothing is blocked. A green check means less here, because the change can alter what is checked. A person decides."].join("\n");
}
