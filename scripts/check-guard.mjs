#!/usr/bin/env node
// Check-file guard (runway 73 and 186): says when a pull request changes the checks that judge it.
//
// Runs from main's own copy, never from the pull request, so a change can't edit its judge. It reads the list of changed files
// from GitHub and runs none of the pull request's code. It adds the label `touches-checks` and one comment; it blocks nothing
// and approves nothing. A person reads those files first and merges.

export const LABEL = "touches-checks";
export const MARK = "<!-- harbor-check-guard -->";

/** Files that decide what may pass, merge, deploy or be approved. First match wins; the words go in the comment. */
export const GUARDED = [
  [/^\.github\//, "workflows: they check, merge and deploy"],
  [/^scripts\/(check-guard|check-embeds|dispatch|risk-label)\.mjs$/, "scripts that judge a change"],
  [/(^|\/)command-gate[\w.-]*\.(mjs|js|json)$|(^|\/)\.claude\/(settings[\w.-]*\.json$|hooks\/)/, "the command gate"],
  [/^src\/(merge|spec|tool-gate|provider-rules|door|tenant|loop-guard|contract)\.ts$/, "rules in code for approving, merging and reaching tools"],
  [/^harbor\.config\.env$/, "who may merge, approve and resume"],
  [/(^|\/)(package\.json|tsconfig\.json)$/, "what `npm test` and the typecheck run"],
];
/** The rule files grow with most changes, so only a line taken out or reworded counts. */
const RULES = /^(AGENTS|CLAUDE|DESIGN)\.md$/;
const TEST = /(^|\/)(test|tests|__tests__)\/|\.test\.[cm]?[jt]sx?$/;
const SKIP = /^[+]\s*(?:(?:test|it|describe)\.(?:skip|todo|only)\b|(?:xit|xtest|xdescribe)\b)|^\+.*\{\s*(?:skip|todo)\s*:/m;

/** What a reader should look at first: guarded files, and tests that lost checks. New tests alone are never a finding. */
export function findings(files) {
  const out = [];
  for (const f of files ?? []) {
    const names = [f.filename, f.previous_filename].filter(Boolean);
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
    else if (!f.patch && f.changes > 0) out.push({ file: f.filename, why: "too long to read here" });
  }
  return out;
}
const safe = (s) => String(s).replace(/[`\r\n<>@|]/g, "");
export function comment(list, cut = false) {
  if (!list.length && !cut) return `${MARK}\n✅ This pull request no longer changes any check, gate or existing test.`;
  const rows = list.slice(0, 20).map((x) => `- \`${safe(x.file)}\`: ${x.why}`);
  return [MARK, "🧭 **This change touches the checks that judge it.** Read these first:", "", ...rows, ...(list.length > 20 ? [`- and ${list.length - 20} more`] : []), ...(cut ? ["- it changes too many files to list them all here"] : []), "", "Nothing is blocked. A green check means less here, because the change can alter what is checked. A person decides."].join("\n");
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, PR } = process.env;
  if (!repo || !token || !/^\d+$/.test(PR ?? "")) throw new Error("GITHUB_REPOSITORY, GH_TOKEN and PR are needed");
  const api = async (method, path, body) => {
    const r = await fetch(`https://api.github.com/repos/${repo}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" }, body: body && JSON.stringify(body) });
    if (!r.ok && !(method === "DELETE" && r.status === 404)) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 || !r.ok ? null : r.json();
  };
  const files = [];
  for (let page = 1; page <= 30; page++) { const got = await api("GET", `/pulls/${PR}/files?per_page=100&page=${page}`); files.push(...got); if (got.length < 100) break; }
  const cut = files.length >= 3000, list = findings(files), hit = list.length > 0 || cut; // GitHub lists at most 3000 files
  let old = null;
  for (let page = 1; page <= 10 && !old; page++) { const got = await api("GET", `/issues/${PR}/comments?per_page=100&page=${page}`); old = got.find((c) => c.user?.type === "Bot" && c.body?.startsWith(MARK)) ?? null; if (got.length < 100) break; }
  if (hit) await api("POST", `/issues/${PR}/labels`, { labels: [LABEL] }); else await api("DELETE", `/issues/${PR}/labels/${LABEL}`);
  const body = comment(list, cut);
  if (old ? old.body !== body : hit) await api(old ? "PATCH" : "POST", old ? `/issues/comments/${old.id}` : `/issues/${PR}/comments`, { body });
  console.log(`check guard: #${PR} · ${files.length} file(s) · ${list.length} finding(s)`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
