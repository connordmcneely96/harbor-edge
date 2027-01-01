// More of the evidence page (runway 167, 186, 44, 203 and 88, part 2). scripts/evidence.mjs puts these on its page.
// Four parts: what was planned against what was built, guarded files, skills, and routines. Each returns
//   { title, text, look: string[], cant: string[] }
// "look" is what a person should look at, "cant" is what could not be checked. A part that finds nothing says so; a part
// that could not run never reads as fine. Nothing here runs code from the change, calls a model or uses the network.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePlanAndDiff, parseDiff, parseIssue, quiz } from "./plan-vs-built.mjs";
import { checkProtectedPaths } from "./protected-paths.mjs";
import { HIGH_FREQUENCY_LIMIT, collectRoutines } from "./routine-table.mjs";
import { buildTable, checkIndex } from "./skill-router.mjs";
import { VERDICT_CLEAN, VERDICT_REFUSE, scanSkill } from "./skills-gate.mjs";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 128 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0" } });
/** One line of plain text: no control or hidden characters, no code marks, links, mentions or HTML. */
export const plain = (v, max = 200) => { const s = String(v ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/`/g, "'").replace(/[<>]/g, "").replace(/@(?=\w)/g, "@ ").replace(/\]\(/g, "] (").replace(/\s+/g, " ").trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const some = (list, max, line) => list.slice(0, max).map((x) => `- ${line(x)}`).join("\n") + (list.length > max ? `\n- and ${list.length - max} more` : "");
const whyOf = (e) => plain(String(e?.stderr || e?.message || e).split("\n")[0]);
const COPIES = "setup.sh";

/** Is setup.sh only following src/? Then it is a copy that check-embeds already compares, not a change of its own. */
export const onlyCopies = (paths) => paths.includes(COPIES) && paths.some((p) => p.startsWith("src/"));

/** What was planned against what was built. issue: the text of the issue it closes, "" when it closes none, null when none was given, undefined when unread. */
export function planPart(issue, diff, body = "") {
  const title = "Was it built as planned?";
  if (issue === null) return { title, text: "No issue was given, so this was not compared.", look: [], cant: [] };
  if (issue === undefined) return { title, text: "Could not read the issue this closes.", look: [], cant: ["the plan"] };
  if (!String(issue).trim()) return { title, text: "This closes no issue, so there is no plan on record to compare with.", look: [], cant: [] };
  const plan = parseIssue(issue), built = parseDiff(diff);
  if (plan.status !== "ok" || !plan.files.length) return { title, text: "The issue names no files, so what left the plan can't be told.", look: [], cant: [] };
  if (built.status === "could not read") return { title, text: "Could not read the change.", look: [], cant: ["the plan"] };
  if (built.status === "nothing was built") return { title, text: "Nothing was built: the change is empty.", look: ["nothing was built"], cant: [] };
  const copies = onlyCopies(built.changes.map((c) => c.to)) && !plan.files.includes(COPIES);
  if (copies) built.changes = built.changes.filter((c) => c.to !== COPIES);
  const r = comparePlanAndDiff(plan, built, body), left = r.departures.filter((d) => d.kind !== "missing-planned-file"), missing = r.departures.filter((d) => d.kind === "missing-planned-file");
  const silent = left.filter((d) => d.status === "not explained"), out = [];
  out.push(left.length ? `Files outside the plan:\n\n${some(left, 8, (d) => `\`${plain(d.item)}\`: ${d.status === "said why" ? `the pull request says "${plain(d.note, 120)}"` : "no reason given"}`)}` : "Every changed file was in the plan.");
  if (missing.length) out.push(`Planned and not changed:\n\n${some(missing, 8, (d) => `\`${plain(d.item)}\`${d.status === "said why" ? `: "${plain(d.note, 120)}"` : ""}`)}`);
  if (r.unprovenHints.length) out.push(`Only a hint: no new test line uses the main words of ${r.unprovenHints.length} of ${plan.proof.length} proof points.\n\n${some(r.unprovenHints, 5, (h) => plain(h.proof))}`);
  const q = quiz(plan, built, body);
  out.push(`<details><summary>Three questions before you merge</summary>\n\n${q.map((x, i) => `${i + 1}. ${plain(x.question)}\n\n   ${plain(x.answer, 400)}`).join("\n\n")}\n\n</details>`);
  return { title, text: out.join("\n\n"), look: silent.length ? ["files outside the plan"] : [], cant: [] };
}

/** Guarded files. setup.sh is named but not raised when it only follows src/. */
export function guardedPart({ cwd = ".", base, head = "HEAD" }) {
  const title = "Were guarded files changed?"; let r, paths;
  try { r = checkProtectedPaths({ repo: cwd, base, head }); paths = git(cwd, "diff", "--no-ext-diff", "--name-only", "-z", base, head).split("\0").filter(Boolean); } catch (e) { r = { exitCode: 2, reason: whyOf(e), findings: [] }; }
  if (r.exitCode === 2) return { title, text: `Could not tell: ${plain(r.reason)}.`, look: [], cant: ["guarded files"] };
  const own = r.findings.filter((f) => !(f.path === COPIES && f.action === "edited" && onlyCopies(paths)));
  const note = own.length === r.findings.length ? "" : "\n\nsetup.sh changed too. It holds copies of src/, which another check compares.";
  if (!own.length) return { title, text: `None.${note}`, look: [], cant: [] };
  return { title, text: `${some(own, 12, (f) => `\`${plain(f.path)}\` ${plain(f.action)}, ${f.lines} ${f.lines === 1 ? "line" : "lines"}. ${plain(f.why)}`)}${note}`, look: ["guarded files"], cant: [] };
}

/** The skill folders a list of changed paths touches: skills/<name> and .claude/skills/<name>. */
export const skillFolders = (paths) => [...new Set(paths.map((p) => /^((?:\.claude\/)?skills\/[^/]+)\/./.exec(p)?.[1]).filter(Boolean))].sort();
const same = (f) => `${f.kind}|${f.file}|${f.detail}`;

/** Changed skills through the gate, and what is new in the skill table and the two index pages. before/after: folders of the old and the new tree. */
export function skillsPart({ before, after, paths }) {
  const title = "Did a skill change?", out = [], look = [], cant = [], dirs = skillFolders(paths);
  for (const d of dirs) {
    const now = join(after, d), old = join(before, d);
    if (!existsSync(now)) { out.push(`**${plain(d)}** was removed.`); continue; }
    try {
      const was = existsSync(old) ? scanSkill(old) : null, is = scanSkill(now, was), known = new Set((was?.findings ?? []).map(same)), fresh = is.findings.filter((f) => !known.has(same(f)));
      const refused = fresh.some((f) => f.severity === "refuse") || (is.verdict === VERDICT_REFUSE && !was);
      const files = was ? [...is.diff.changed, ...is.diff.added.map((x) => `${x} (new)`), ...is.diff.removed.map((x) => `${x} (removed)`)] : [];
      out.push(`**${plain(d)}** ${was ? "changed" : "is new"}. Fingerprint \`${is.fingerprint.slice(0, 12)}\`${was ? `, before \`${was.fingerprint.slice(0, 12)}\`` : ""}. Licence: ${plain(is.licence)}. ${fresh.length ? `${refused ? "**Lines the gate refuses**" : "Lines to read"}:\n\n${some(fresh.sort((a, b) => (b.severity === "refuse") - (a.severity === "refuse")), 8, (f) => `${plain(f.file)}:${f.line} ${plain(f.detail)}`)}` : is.verdict === VERDICT_CLEAN ? "Nothing found." : "Nothing new found."}${files.length ? `\n\nFiles: ${files.slice(0, 8).map((x) => plain(x)).join(", ")}${files.length > 8 ? `, and ${files.length - 8} more` : ""}.` : ""}`);
      if (refused) look.push("a skill the gate refuses"); else if (fresh.length || !was) look.push("a skill to read");
    } catch (e) { cant.push("a skill"); out.push(`**${plain(d)}** could not be read: ${whyOf(e)}.`); }
  }
  if (dirs.some((d) => d.startsWith("skills/"))) {
    const key = (f) => `${f.kind}|${f.skill}`, was = buildTable(join(before, "skills")), is = buildTable(join(after, "skills"));
    if (is.status === "could not read") cant.push("the skill table");
    else { const had = new Set(was.findings.map(key)), fresh = is.findings.filter((f) => !had.has(key(f))); if (fresh.length) { out.push(`New in the skill table:\n\n${some(fresh, 8, (f) => `${plain(f.skill)}: ${plain(f.detail)}`)}`); look.push("the skill table"); } }
  }
  for (const f of ["AGENTS.md", "skills/README.md"]) if (paths.includes(f) && existsSync(join(after, f))) {
    const broken = (root) => (existsSync(join(root, f)) ? checkIndex(join(root, f)).errors.filter((e) => /^(?:broken link|index has)/.test(e)).map((e) => e.replace(/ at line \d+/, "")) : []), had = new Set(broken(before)), fresh = broken(after).filter((e) => !had.has(e));
    if (fresh.length) { out.push(`${f}:\n\n${some(fresh, 5, (e) => plain(e))}`); look.push(`${f}`); }
  }
  return { title, text: out.length ? out.join("\n\n") : "No.", look: [...new Set(look)], cant: [...new Set(cant)] };
}

/** Routines that are new, gone or on another schedule. Timers inside one call are not routines. */
export function routinesPart({ before, after }) {
  const title = "Does it add a routine?"; let was, is;
  const list = (root) => collectRoutines(root).filter((r) => r.runsPerWeek !== null || r.source.startsWith(".github/"));
  try { was = list(before); is = list(after); } catch (e) { return { title, text: `Could not read the routines: ${whyOf(e)}.`, look: [], cant: ["routines"] }; }
  const key = (r) => `${r.name}|${r.source}|${r.schedule}`, a = new Set(was.map(key)), b = new Set(is.map(key)), added = is.filter((r) => !a.has(key(r))), gone = was.filter((r) => !b.has(key(r)));
  if (!added.length && !gone.length) return { title, text: "No.", look: [], cant: [] };
  const num = (n) => (n === null ? "runs a week could not be read" : `${n < 1 ? n : Math.round(n)} runs a week`), total = (l) => Math.round(l.reduce((n, r) => n + (r.runsPerWeek ?? 0), 0));
  const out = [];
  if (added.length) out.push(`New or changed:\n\n${some(added, 8, (r) => `${plain(r.name)} in \`${plain(r.source)}\`, \`${plain(r.schedule)}\`: ${num(r.runsPerWeek)}${r.runsPerWeek > HIGH_FREQUENCY_LIMIT ? ", **more than once an hour**" : ""}. ${r.eventAlternative ? `Could an event do it? ${plain(r.eventAlternative)}` : "It doesn't say why an event can't do it."}`)}`);
  if (gone.length) out.push(`Gone:\n\n${some(gone, 8, (r) => `${plain(r.name)} in \`${plain(r.source)}\`, \`${plain(r.schedule)}\``)}`);
  out.push(`All routines together: ${total(was)} runs a week before, ${total(is)} now.`);
  return { title, text: out.join("\n\n"), look: added.some((r) => r.runsPerWeek === null || r.runsPerWeek > HIGH_FREQUENCY_LIMIT || !r.eventAlternative) ? ["a new routine"] : [], cant: [] };
}

/** All four, read from two clean copies of the repo that are removed afterwards. */
export function moreParts({ cwd = ".", base, head = "HEAD", issue, body = "" }) {
  const parts = []; let root, home;
  const lost = (title, what, e) => ({ title, text: `Could not be checked: ${whyOf(e)}.`, look: [], cant: [what] });
  try { parts.push(planPart(issue, git(cwd, "diff", "--no-ext-diff", "--no-color", "-M", "--src-prefix=a/", "--dst-prefix=b/", base, head), body)); } catch (e) { parts.push(lost("Was it built as planned?", "the plan", e)); }
  parts.push(guardedPart({ cwd, base, head }));
  try {
    root = git(cwd, "rev-parse", "--show-toplevel").trim(); home = mkdtempSync(join(tmpdir(), "evidence-more-"));
    const before = join(home, "before"), after = join(home, "after"), paths = git(root, "diff", "--no-ext-diff", "--name-only", "--no-renames", "-z", base, head).split("\0").filter(Boolean);
    git(root, "worktree", "add", "-q", "--detach", before, base); git(root, "worktree", "add", "-q", "--detach", after, head);
    try { parts.push(skillsPart({ before, after, paths })); } catch (e) { parts.push(lost("Did a skill change?", "skills", e)); }
    parts.push(routinesPart({ before, after }));
  } catch (e) { parts.push(lost("Did a skill change, or a routine?", "skills and routines", e)); }
  finally { if (home) rmSync(home, { recursive: true, force: true }); if (root) try { git(root, "worktree", "prune"); } catch { /* nothing left */ } }
  return parts;
}

/** The issue text from a file the workflow wrote. No path means nobody gave one. No file there means it could not be read; an empty one means it closes none. */
export function readIssue(path) { if (!path) return null; try { return readFileSync(path, "utf8"); } catch { return undefined; } }
