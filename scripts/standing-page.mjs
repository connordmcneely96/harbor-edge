#!/usr/bin/env node
// The night check and the weekly page, each kept on one GitHub issue (runway 81, 78 and 208, part 2)
//   node scripts/standing-page.mjs night --code <0|1|2> --report night.md
//   node scripts/standing-page.mjs week [--base <commit>]
// Night: a fault opens one issue with the steps. The same fault again changes nothing, another one replaces the text, and a
// clean run closes it. Week: what changed, which docs went stale, which rules for agents need a look, on one page.
// It never starts a build (no `ready` label), never opens a pull request and mentions nobody. No model.
// Exit: 0 done · 2 could not check or could not save.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runDocsDesk } from "./docs-desk.mjs";
import { auditFolder, diffReports } from "./prompt-audit.mjs";

export const LABEL = { night: "night-check", week: "weekly-page" };
const MAX = 50_000;
/** Nobody is called and no builder is started by this text. */
export const quiet = (s) => String(s ?? "").replace(/@(?=\w)/g, "@\u2060").replace(/<!--|-->/g, "").slice(0, MAX);
const line = (report, name) => new RegExp(`^- ${name}: (.*)$`, "m").exec(report)?.[1]?.trim() ?? "";

/** What to do with the night's result. open: the open issue { number, title, body } or null. */
export function decideNight({ code, report, open }) {
  if (code === 2 || !String(report ?? "").trim() || ![0, 1].includes(code)) return { do: "fail", why: line(report ?? "", "Reason") || /^Reason: (.*)$/m.exec(report ?? "")?.[1] || "the night check could not run" };
  const half = /Screens not reached: (.*)/.exec(report)?.[1];
  if (code === 0) return !open ? { do: "none", why: half ? `nothing found, but not every screen was reached: ${half}` : "nothing found" }
    : half ? { do: "none", why: `the open fault stays open: not every screen was reached (${half})` } // the broken one may be the one it missed
    : { do: "close", number: open.number, note: "The night check ran again on every screen and did not see this. Closed. If it comes back, a new one is opened." };
  const screen = line(report, "Screen"), check = line(report, "Check"), title = quiet(`Night check: ${screen || "a screen"}, ${check || "a fault"}`).slice(0, 120);
  const body = quiet(`${report.trim()}\n\n---\nFound twice from a clean start, with made-up data. To try it again: \`node scripts/night-check.mjs --screen ${screen} --out night.md\`\n\nNobody is building this. To have it fixed, add the labels \`train\` and \`ready\`.`);
  if (!open) return { do: "open", title, body };
  return open.title === title && open.body.trim() === body.trim() ? { do: "none", why: "the same fault is already on record" } : { do: "update", number: open.number, title, body };
}

/** Skills copied from others keep their own words, and a test quotes bad ones on purpose. */
const notOurs = (f) => f.places.some((p) => /^(?:\.claude\/skills|test)\//.test(p.file));
const some = (list, max, f) => list.slice(0, max).map((x) => `- ${f(x)}`).join("\n") + (list.length > max ? `\n- and ${list.length - max} more` : "");

/** The weekly page. desk: runDocsDesk's answer. before/after: auditFolder's answers. newModel: the files that choose models changed. */
export function weekPage({ desk, before, after, newModel, from, to, date }) {
  const out = [`Week to ${date}. Changes from \`${from.slice(0, 7)}\` to \`${to.slice(0, 7)}\`.`], cant = [];
  out.push("## What changed", desk.prs.length ? desk.changesMd.replace(/^# .*\n+/, "").replace(/^## /gm, "### ").trim() : "No pull request was merged.");
  out.push("## Docs that went stale", desk.findings.length ? some(desk.findings, 20, (f) => `\`${f.doc}\` line ${f.line} names \`${f.name}\`, which is gone.`) : "None found.");
  const bad = (r) => !r || r.status === "could not read" || r.status === "not on record";
  if (bad(after) || (!newModel && bad(before))) { cant.push("rules for agents"); out.push("## Rules for agents that need a look", "Could not be read."); }
  else {
    const list = (newModel ? after.findings : diffReports(before, after).added).filter((f) => !notOurs(f));
    out.push("## Rules for agents that need a look", (newModel ? "The files that choose models changed this week, so this is the whole list.\n\n" : "Only what is new since last week.\n\n") + (list.length ? some(list, 25, (f) => `${f.places.map((p) => `\`${p.file}\` line ${p.line}`).join(", ")}: ${String(f.detail).slice(0, 200)}`) : "Nothing."));
    if (after.unreadable?.length) { cant.push("some rule files"); out.push(`Could not read: ${after.unreadable.slice(0, 5).join(", ")}.`); }
  }
  out.push("_A draft made by a script every Monday. It changes no page and starts nothing._");
  return { title: "The week in Harbor's code", body: quiet(out.join("\n\n")), cant };
}

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 128 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
/** Files that decide which model does what. A change there is "a new model arrived". */
export const MODEL_FILES = ["src/models.ts", "src/router.ts", "src/free-pool.ts", ".github/workflows/claude.yml"];

export function readWeek({ cwd = ".", base, now = Date.now() }) {
  const root = git(cwd, "rev-parse", "--show-toplevel"), to = git(root, "rev-parse", "HEAD"), from = base ? git(root, "rev-parse", `${base}^{commit}`) : git(root, "rev-list", "-1", "--first-parent", `--before=${new Date(now - 7 * 86_400_000).toISOString()}`, "HEAD");
  if (!from) throw new Error("there is no commit from a week ago on record");
  const desk = runDocsDesk({ repo: root, fromRef: from, toRef: to }), changed = git(root, "diff", "--name-only", from, to, "--", ...MODEL_FILES), home = mkdtempSync(join(tmpdir(), "week-")), at = (n, ref) => { git(root, "worktree", "add", "-q", "--detach", join(home, n), ref); return auditFolder(join(home, n)); };
  try { return weekPage({ desk, before: at("before", from), after: at("after", to), newModel: changed !== "", from, to, date: new Date(now).toISOString().slice(0, 10) }); }
  finally { rmSync(home, { recursive: true, force: true }); try { git(root, "worktree", "prune"); } catch { /* nothing left */ } }
}

/** GitHub's issues, with the token of the job. */
export function github({ repo, token, fetchImpl = fetch, base = "https://api.github.com" }) {
  const call = async (method, path, body) => { const r = await fetchImpl(`${base}/repos/${repo}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "harbor-standing-page" }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`GitHub said ${r.status} to ${method} ${path.split("?")[0]}`); return r.json(); };
  return {
    // Only an issue this job wrote: anyone may write one in a public repo, but not with a label.
    open: async (label) => { const l = (await call("GET", `/issues?state=open&labels=${label}&per_page=10`)).filter((x) => !x.pull_request && x.user?.login === "github-actions[bot]").sort((a, b) => a.number - b.number)[0]; return l ? { number: l.number, title: String(l.title ?? ""), body: String(l.body ?? "") } : null; },
    create: (title, body, label) => call("POST", "/issues", { title, body, labels: [label] }),
    update: (n, title, body) => call("PATCH", `/issues/${n}`, { title, body }),
    close: async (n, note) => { await call("POST", `/issues/${n}/comments`, { body: note }); await call("PATCH", `/issues/${n}`, { state: "closed", state_reason: "completed" }); },
  };
}

export async function main(argv, { log = console, env = process.env, api, cwd = ".", now } = {}) {
  const [what, ...rest] = argv, o = {}; for (let i = 0; i < rest.length; i += 2) o[String(rest[i]).replace(/^--/, "")] = rest[i + 1];
  if (!LABEL[what]) { log.error("Say night or week."); return 2; }
  try {
    const gh = api ?? (env.GH_TOKEN && env.GITHUB_REPOSITORY ? github({ repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }) : null);
    if (what === "night") {
      let report = ""; try { report = readFileSync(o.report, "utf8"); } catch { /* said below */ }
      const d = decideNight({ code: /^\d+$/.test(o.code ?? "") ? Number(o.code) : NaN, report, open: gh ? await gh.open(LABEL.night) : null });
      log.log(d.do === "fail" ? `Could not check: ${d.why}` : `${d.do}${d.number ? ` #${d.number}` : ""}${d.why ? `: ${d.why}` : ""}`);
      if (d.do === "fail") return 2;
      if (d.do !== "none" && !gh) { log.error("No GitHub key here, so nothing was saved."); return 2; }
      if (d.do === "open") await gh.create(d.title, d.body, LABEL.night); if (d.do === "update") await gh.update(d.number, d.title, d.body); if (d.do === "close") await gh.close(d.number, d.note);
      return 0;
    }
    const p = readWeek({ cwd, base: o.base, ...(now ? { now } : {}) });
    if (!gh) { log.log(p.body); return p.cant.length ? 2 : 0; }
    const open = await gh.open(LABEL.week); if (open) await gh.update(open.number, p.title, p.body); else await gh.create(p.title, p.body, LABEL.week);
    log.log(`${open ? `updated #${open.number}` : "opened"}${p.cant.length ? `. Could not be read: ${p.cant.join(", ")}` : ""}`); return p.cant.length ? 2 : 0;
  } catch (e) { log.error(`Could not finish: ${String(e?.stderr || e?.message || e).split("\n")[0].slice(0, 300)}`); return 2; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
