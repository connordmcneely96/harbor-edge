#!/usr/bin/env node
// One page of evidence for a pull request (runway 143, 179, 190 and 281, part 2; scripts/evidence-more.mjs adds 167, 186, 44, 203 and 88)
//   node scripts/evidence.mjs --base <commit> [--head HEAD] [--title "Fix the clock"] [--body body.md] [--issue issue.md] [--out page.md] [--minutes 5]
// It joins four checks that were built apart: steps a person can follow, a test made weaker, a fix whose test fails on
// the old code, and small faults planted in the changed lines. It says what to look at. It blocks nothing and approves nothing.
// It runs the tests of this change, so use it only where those tests run anyway. No model and no network of its own.
// Exit: 0 nothing to look at · 3 a person should look · 2 a part could not be run.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { check as brokenFirst, runOne as runCommand } from "./broken-first.mjs";
import { moreParts, readIssue } from "./evidence-more.mjs";
import { compare, fromGit, page as graderPage } from "./grader-lock.mjs";
import { faults, runOne } from "./planted-faults.mjs";
import { evaluateBody } from "./qa-steps.mjs";

export const EXIT = { none: 0, cant: 2, look: 3 };
/** Caps, so the page is ready in minutes: files, faults in one file, the largest file, and one test run. */
export const CAPS = { files: 4, faults: 10, bytes: 80_000, testMs: 30_000 };
const NODE = ["node", "--import", "./test/hooks.mjs", "--test"];
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0" } });
const plain = (v) => String(v ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/`/g, "'").trim();

/** A fix by its own title. A new thing has no old code to fail on, so it is not asked for that proof. */
export const isFix = (title) => /^\s*(?:\[[^\]]*\]\s*)?(?:hot)?fix(?:e[sd])?\b|\bbug ?fix\b/i.test(String(title ?? ""));

/** The new line numbers a change touched, from `git diff -U0`. */
export function changedLines(diff) {
  const out = new Set();
  for (const m of String(diff ?? "").matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) for (let i = 0; i < Number(m[2] ?? 1); i++) out.add(Number(m[1]) + i);
  return out;
}

/** At most `max` of a list, spread over the whole of it. */
export const spread = (list, max) => (list.length <= max ? list : Array.from({ length: max }, (_, i) => list[Math.floor((i * list.length) / max)]));

/** Which changed files get faults, and why the others don't. `has` says if a test file exists. */
export function pick(paths, has) {
  const take = [], left = [];
  for (const p of paths) {
    if (!/\.[cm]?[jt]s$/.test(p) || /^test\//.test(p) || /\.d\.ts$/.test(p)) continue;
    const b = basename(p, extname(p)), t = [`test/${b}.test.ts`, `test/${b}.test.mjs`].find(has);
    if (!t) left.push({ path: p, why: "no test file of the same name" });
    else if (take.length >= CAPS.files) left.push({ path: p, why: `more than ${CAPS.files} files` });
    else take.push({ path: p, test: t });
  }
  return { take, left };
}

/** Plants faults in the changed lines, in a copy outside the repo. The real files are never touched. */
export async function plant({ cwd = ".", base, head = "HEAD", until = Infinity, now = Date.now }) {
  let root, paths; const files = [], left = [];
  try { root = git(cwd, "rev-parse", "--show-toplevel").trim(); paths = git(root, "diff", "--no-ext-diff", "-z", "--name-only", "--no-renames", "--diff-filter=AM", base, head).split("\0").filter(Boolean); }
  catch (e) { return { error: plain(e?.stderr || e?.message).slice(0, 200), files, left }; }
  const home = mkdtempSync(join(tmpdir(), "evidence-")), copy = join(home, "copy");
  try {
    git(root, "worktree", "add", "-q", "--detach", copy, head);
    if (existsSync(join(root, "node_modules")) && !existsSync(join(copy, "node_modules"))) symlinkSync(resolve(root, "node_modules"), join(copy, "node_modules"));
    const p = pick(paths, (f) => existsSync(join(copy, f))); left.push(...p.left);
    for (const { path, test } of p.take) {
      if (now() >= until) { left.push({ path, why: "the time was up" }); continue; }
      const at = join(copy, path), src = readFileSync(at, "utf8");
      if (Buffer.byteLength(src) > CAPS.bytes) { left.push({ path, why: "the file is too large for this" }); continue; }
      const lines = changedLines(git(root, "diff", "--no-ext-diff", "-U0", "--no-renames", base, head, "--", path));
      const list = spread(faults(src, { file: path, max: Number.MAX_SAFE_INTEGER }).filter((f) => lines.has(f.line)), CAPS.faults);
      if (!list.length) { left.push({ path, why: "nothing in the changed lines to break" }); continue; }
      const run = async (text) => {
        writeFileSync(at, text);
        const r = await runCommand([...NODE, test], copy, CAPS.testMs);
        if (r.state === "timed out") return { timedOut: true };
        if (r.state === "could not run") throw new Error(r.why);
        return { exitCode: r.state === "passed" ? 0 : 1, syntaxError: r.state === "failed" && /SyntaxError|ERR_INVALID_TYPESCRIPT_SYNTAX/.test(r.out) };
      };
      const opts = { timeoutMs: CAPS.testMs + 5_000 }, clean = await runOne({ ...list[0], mutatedSource: src }, run, opts);
      if (clean.status !== "not_caught") { left.push({ path, why: clean.status === "caught" ? "its test is red before anything was changed" : `its test could not be run (${clean.reason})` }); continue; }
      const res = []; for (const f of list) { if (now() >= until) break; res.push(await runOne(f, run, opts)); }
      writeFileSync(at, src);
      files.push({ path, test, planned: list.length, results: res });
    }
    return { files, left };
  } catch (e) { return { error: plain(e?.stderr || e?.message).split("\n")[0].slice(0, 200), files, left }; }
  finally { try { git(root, "worktree", "remove", "--force", copy); } catch { /* removed below */ } rmSync(home, { recursive: true, force: true }); try { git(root, "worktree", "prune"); } catch { /* nothing left */ } }
}

/** The page. r: { qa, grader, fix, planted, more }. A part that wasn't run says why; it is never shown as fine. */
export function pageOf(r) {
  const out = [], look = [], cant = [];
  const { judgment, phone, commands } = r.qa;
  if (judgment.verdict === "could_not_read") { cant.push("steps"); out.push("Could not read the text of the pull request."); }
  else {
    if (judgment.verdict !== "good" || commands.missing.length) look.push("steps");
    out.push(judgment.verdict === "good" ? phone : judgment.verdict === "none" ? "No steps to follow. Add a `# QA` part: what to do, and what should happen." : `The steps are too thin.\n\n${phone}`);
    if (commands.missing.length) out.push(`These commands aren't in package.json: ${commands.missing.map(plain).join(", ")}.`);
  }
  const steps = out.splice(0).join("\n\n");
  if (r.grader.error) cant.push("tests made weaker"); else if (r.grader.found.length) look.push("a test may be weaker");
  let fix = "This isn't a fix by its title, so this proof isn't asked for.";
  if (r.fix) { if (r.fix.exit === 2) cant.push("the fix"); else if (r.fix.exit !== 0 && r.fix.name !== "neighbours not checked") look.push("the fix");
    fix = r.fix.name === "neighbours not checked" ? "The new test fails on the old code and passes on the new. The whole suite is the other check on this pull request." : `**${plain(r.fix.name)}**: ${plain(r.fix.why)}.${r.fix.line ? `\n\n\`${plain(r.fix.line)}\`` : ""}`; }
  const all = r.planted.files.flatMap((f) => f.results), n = (s) => all.filter((x) => x.status === s).length, missed = all.filter((x) => x.status === "not_caught"), counted = n("caught") + missed.length;
  if (r.planted.error) cant.push("planted faults"); if (missed.length) look.push("faults no test caught");
  const pl = [];
  if (r.planted.error) pl.push(`Could not finish: ${plain(r.planted.error)}.`);
  if (counted) pl.push(`The tests caught ${n("caught")} of ${counted} small faults planted in the changed lines. Only the test of the same name was run (${[...new Set(r.planted.files.map((f) => plain(f.test)))].join(", ")}); another test may catch the rest.${n("did_not_count") ? ` ${n("did_not_count")} did not count.` : ""}`); else if (!r.planted.error) pl.push("No fault was tested here.");
  if (missed.length) pl.push("Not caught:\n\n" + missed.slice(0, 8).map((x) => `- ${plain(x.fault.file)}:${x.fault.line} \`${plain(x.fault.before).slice(0, 60)}\` became \`${plain(x.fault.after).slice(0, 60) || "nothing"}\``).join("\n") + (missed.length > 8 ? `\n- and ${missed.length - 8} more` : ""));
  const short = r.planted.files.filter((f) => f.results.length < f.planned); if (short.length) pl.push(`The time was up in: ${short.map((f) => plain(f.path)).join(", ")}.`);
  if (r.planted.left.length) pl.push("Not tried: " + r.planted.left.slice(0, 8).map((x) => `${plain(x.path)} (${plain(x.why)})`).join(", ") + (r.planted.left.length > 8 ? `, and ${r.planted.left.length - 8} more` : "") + ".");
  const more = r.more ?? []; for (const m of more) { look.push(...m.look); cant.push(...m.cant); }
  const head = look.length ? `**A person should look at: ${look.join(", ")}.**` : cant.length ? "**Nothing found in the parts that ran.**" : "**Nothing found.** That is not an approval.";
  const text = ["# Evidence", head + (cant.length ? ` Could not be checked: ${cant.join(", ")}.` : ""), "## Steps to check it", steps, "## Was a test made weaker?", graderPage(r.grader).trim(), "## Does the fix's test fail without the fix?", fix, "## Do the tests notice a fault?", pl.join("\n\n"), ...more.flatMap((m) => [`## ${m.title}`, m.text]), "_These checks help a person decide. They block nothing._"].join("\n\n") + "\n";
  return { text, exit: cant.length ? EXIT.cant : look.length ? EXIT.look : EXIT.none };
}

export async function main(argv, log = console, cwd = ".") {
  const o = { head: "HEAD", minutes: "5" }, known = ["base", "head", "title", "body", "issue", "out", "minutes"];
  for (let i = 0; i < argv.length; i += 2) { const k = argv[i].replace(/^--/, ""); if (!known.includes(k) || argv[i + 1] === undefined) { log.error(`Don't know ${argv[i]}, or it has no value.`); return EXIT.cant; } o[k] = argv[i + 1]; }
  const min = Number(o.minutes); if (!o.base || !Number.isFinite(min) || min <= 0) { log.error("Give --base <commit>, and --minutes above zero."); return EXIT.cant; }
  const g = fromGit(o.base, o.head, cwd); if (g.error) { log.error(`Could not compare: ${g.error}.`); return EXIT.cant; }
  let body, scripts = null; try { body = o.body ? readFileSync(o.body, "utf8") : undefined; } catch { /* said on the page */ } try { scripts = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts ?? null; } catch { /* not on record */ }
  const r = pageOf({
    qa: evaluateBody(body, { scripts }), grader: compare(g.files),
    fix: isFix(o.title) ? await brokenFirst({ cwd, base: o.base, head: o.head, test: `${NODE.join(" ")} {files}`, deps: existsSync(join(cwd, "node_modules")) ? "node_modules" : undefined, timeoutMs: 90_000 }) : null,
    planted: await plant({ cwd, base: o.base, head: o.head, until: Date.now() + min * 60_000 }),
    more: moreParts({ cwd, base: o.base, head: o.head, issue: readIssue(o.issue), body }),
  });
  if (o.out) writeFileSync(o.out, r.text); else log.log(r.text);
  return r.exit;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
