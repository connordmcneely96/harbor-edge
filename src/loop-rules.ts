/**
 * Loop rules (runway 130): say so when a build goes too wide or tries too often.
 *
 * Report only: it stops nothing and closes nothing. Pure rules plus one small function that writes the one line on the
 * pull request. IntakeBrain (src/intake.ts) calls `checkPull` where it already reads a pull request's files.
 *
 * Named when a pull request has over 10 files a person wrote (generated files and embeds don't count), a file outside the
 * issue's "may touch" list, a file on its "may not touch" list, or it is the third try on the same issue.
 * An issue with no file list is told "no file list", which is not a breach. Each reason is said once per head commit.
 */
import { closedIssues } from "./attempts";

export const WIDE_MAX = 10;
/** Earlier tries on the issue after which the next one is named: the third try. */
export const TRIES_BEFORE_NAMED = 2;
export const MARK = "<!-- harbor-loop-rules -->";
export const KEY = "looprules:";

export interface RuleFile { filename: string; previous_filename?: string; status?: string }
export interface RuleList { allowed: string[] | null; denied: string[] }
export type Code = "wide" | "outside" | "denied" | "tries";
export interface Reason { code: Code; text: string }

/** Generated files and the embeds in setup.sh are not written by a person. */
const GENERATED: RegExp[] = [
  /^setup\.sh$/, /(^|\/)package-lock\.json$/, /(^|\/)(yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/, /^skills\/registry\.json$/, /^src\/skills-data\.ts$/,
  /(^|\/)(dist|build|node_modules|__snapshots__)\//, /\.min\.(js|css)$/, /\.snap$/, /\.map$/,
];
export const isGenerated = (name: string): boolean => GENERATED.some((re) => re.test(name));

const norm = (s: string): string => s.trim().replace(/^\.\//, "").replace(/\/{2,}/g, "/");

/** The backticked paths under one heading. Words that are not paths (`npm test`) are ignored. */
function section(body: string, heading: RegExp): string[] | null {
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  const start = lines.findIndex((l) => /^\s{0,3}#{1,6}\s/.test(l) && heading.test(l));
  if (start < 0) return null;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length && !/^\s{0,3}#{1,6}\s/.test(lines[i]!); i++) {
    for (const m of lines[i]!.matchAll(/`([^`\n]{1,200})`/g)) {
      const t = norm(m[1]!);
      if (t && !/\s/.test(t) && /[./]/.test(t)) out.push(t);
    }
  }
  return out;
}

/** The two lists from an issue body. `allowed` is null when the issue names none: that is "no file list". */
export function ruleList(body: unknown): RuleList {
  const text = typeof body === "string" ? body : "";
  const allowed = section(text, /files\s+you\s+may\s+touch/i), denied = section(text, /files\s+you\s+may\s+not\s+touch/i) ?? [];
  return { allowed: allowed && allowed.length ? allowed : null, denied };
}

/** A trailing slash is a folder; a `*` matches inside one name; anything else is that exact file. */
function covers(entry: string, file: string): boolean {
  if (entry.endsWith("/")) return file.startsWith(entry);
  if (entry.includes("*")) return new RegExp("^" + entry.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$").test(file);
  return file === entry;
}

/** A name safe to show: no markup, no mention, no line break, short. */
export const safeName = (s: unknown): string => { const t = String(s ?? "").replace(/[\u0000-\u001f\u007f`<>@|\[\]]/g, "").trim(); return t.length > 80 ? t.slice(0, 79) + "…" : t; };

const names = (xs: string[]): string => xs.slice(0, 5).map((x) => `\`${safeName(x)}\``).join(", ") + (xs.length > 5 ? ` and ${xs.length - 5} more` : "");

/** What is wrong with this change, in a fixed order. `priorTries` counts earlier tries on the issue, not this pull request. */
export function breaches(files: RuleFile[] | null | undefined, rules: RuleList, priorTries: number): { reasons: Reason[]; noFileList: boolean } {
  const list = (Array.isArray(files) ? files : []).filter((f) => f && typeof f.filename === "string" && f.filename);
  const written = list.filter((f) => !isGenerated(f.filename));
  const reasons: Reason[] = [];
  if (written.length > WIDE_MAX) reasons.push({ code: "wide", text: `touches ${written.length} files a person wrote (more than ${WIDE_MAX})` });
  const touched = (f: RuleFile) => [f.filename, f.previous_filename].filter((n): n is string => !!n).map(norm);
  const listed = (f: RuleFile) => !!rules.allowed && touched(f).every((n) => rules.allowed!.some((e) => covers(e, n)));
  // Written files only: Harbor's own builder refreshes setup.sh on every patch, which the issue tells the patch's author not to touch.
  const denied = written.filter((f) => touched(f).some((n) => rules.denied.some((e) => covers(e, n))) && !touched(f).every((n) => rules.allowed?.some((e) => e === n)));
  const outside = rules.allowed ? written.filter((f) => !listed(f) && !denied.includes(f)) : [];
  if (outside.length) reasons.push({ code: "outside", text: `changes ${outside.length === 1 ? "a file" : `${outside.length} files`} outside the issue's list: ${names(outside.map((f) => f.filename))}` });
  if (denied.length) reasons.push({ code: "denied", text: `changes ${denied.length === 1 ? "a file" : `${denied.length} files`} the issue says not to touch: ${names(denied.map((f) => f.filename))}` });
  if (Number.isFinite(priorTries) && priorTries >= TRIES_BEFORE_NAMED) reasons.push({ code: "tries", text: `is try number ${Math.floor(priorTries) + 1} on this issue` });
  return { reasons, noFileList: !rules.allowed };
}

const short = (sha: string): string => String(sha).replace(/[^0-9a-f]/gi, "").slice(0, 7);

/** The one comment. Report only. It never says how to turn anything off. */
export function ruleComment(reasons: Reason[], head: string, noFileList = false): string {
  if (!reasons.length) return `${MARK}\n✅ Loop rules: nothing to name on ${short(head) || "this commit"}.`;
  return [MARK, `🧭 **Loop rules** on ${short(head) || "this commit"}: this build ${reasons.map((r) => r.text).join("; ")}.`, ...(noFileList ? ["The issue has no file list, so only the other rules were checked."] : []), "Nothing is stopped or closed. A person decides."].join("\n");
}

export interface RuleState { head: string; pr: number; repo: string; codes: Code[]; wide?: number; noFileList: boolean; comment?: number; body?: string }

/** One entry per flagged pull request, in the status line. No file names: only counts and kinds. */
export function ruleStatusLine(states: Array<Partial<RuleState> | null | undefined>): string {
  const label: Record<Code, string> = { wide: "too wide", outside: "outside its list", denied: "on its may-not list", tries: "third try or more" };
  const rows = states.filter((s): s is Partial<RuleState> => !!s && typeof s.pr === "number" && ((s.codes?.length ?? 0) > 0 || !!s.noFileList))
    .sort((a, b) => (a.repo ?? "").localeCompare(b.repo ?? "") || a.pr! - b.pr!)
    .map((s) => `#${s.pr} ${[...(s.codes ?? []).map((c) => label[c] ?? c), ...(s.noFileList ? ["no file list"] : [])].join(", ")}`);
  if (!rows.length) return "Loop rules: nothing named";
  return `Loop rules: ${rows.slice(0, 8).join(" · ")}${rows.length > 8 ? ` · and ${rows.length - 8} more` : ""}`;
}

export interface RuleIo {
  gh(method: string, path: string, body?: unknown): Promise<unknown>;
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  /** Earlier tries on this issue other than the given pull request. */
  priorTries(repo: string, issue: number, pr: number): number;
}
export interface RulePull { number: number; body?: string | null; head?: { sha?: string; ref?: string } }

/** The issue a pull request is for: what it says it closes, else its branch name. */
export function issueOf(pr: RulePull): number {
  const n = closedIssues(pr?.body)[0] ?? Number(String(pr?.head?.ref ?? "").match(/issue-(\d+)/)?.[1] ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}
/** A returned patch closes two issues: the hand-in, then the one with the file list. Both, in order, three at most. */
export function issuesOf(pr: RulePull): number[] {
  const all = [...new Set(closedIssues(pr?.body))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 3);
  return all.length ? all : issueOf(pr) ? [issueOf(pr)] : [];
}

/**
 * Judge one pull request's files and keep its one line up to date. Throws when GitHub can't be read: unread is not clean.
 * The state is saved only after the line is written, and a restart looks for the line before it writes another.
 */
export async function checkPull(io: RuleIo, repo: string, pr: RulePull, files: RuleFile[]): Promise<RuleState | null> {
  const head = pr?.head?.sha;
  let issue = issuesOf(pr)[0] ?? 0;
  if (!head || !issue || !Number.isInteger(pr.number)) return null;
  const key = `${KEY}${repo.toLowerCase()}#${pr.number}`;
  const was = await io.get<RuleState>(key);
  let rules: RuleList = { allowed: null, denied: [] };
  for (const n of issuesOf(pr)) {
    const got = ruleList(((await io.gh("GET", `/repos/${repo}/issues/${n}`)) as { body?: string | null } | null)?.body ?? "");
    if (got.allowed) { rules = got; issue = n; break; }
  }
  const { reasons, noFileList } = breaches(files, rules, io.priorTries(repo, issue, pr.number));
  const body = ruleComment(reasons, head, noFileList);
  const next: RuleState = { head, pr: pr.number, repo: repo.toLowerCase(), codes: reasons.map((r) => r.code), noFileList, ...(was?.comment ? { comment: was.comment } : {}), body: was?.body };
  if (was?.head === head && was.body === body) return was;
  let id = was?.comment;
  if (reasons.length || id) { // a line that was never needed is never written
    if (!id) {
      for (let page = 1; page <= 10 && !id; page++) { // look before writing: a restart may have lost the answer
        const got = (await io.gh("GET", `/repos/${repo}/issues/${pr.number}/comments?per_page=100&page=${page}`)) as Array<{ id?: number; body?: string }>;
        id = (Array.isArray(got) ? got : []).find((c) => typeof c?.body === "string" && c.body.startsWith(MARK))?.id;
        if (!Array.isArray(got) || got.length < 100) break;
      }
    }
    if (!id || (id !== was?.comment) || was?.body !== body) {
      const c = (await io.gh(id ? "PATCH" : "POST", id ? `/repos/${repo}/issues/comments/${id}` : `/repos/${repo}/issues/${pr.number}/comments`, { body })) as { id?: number } | null;
      id = c?.id ?? id;
    }
  }
  next.body = body;
  if (id) next.comment = id;
  await io.put(key, next);
  return next;
}
