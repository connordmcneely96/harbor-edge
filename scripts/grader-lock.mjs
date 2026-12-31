#!/usr/bin/env node
// Did this change make a test weaker? (runway 143, part 1)
//   node scripts/grader-lock.mjs --base <commit> [--head HEAD] [--out page.md]
// scripts/protected-paths.mjs lists which guarded files were touched. This one reads what changed inside the tests and checks.
// It never blocks: a person looks. It runs no code from either commit, uses no network and no model.
// Exit: 0 nothing found · 3 a person should look · 2 could not compare.
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const EXIT = { none: 0, cant: 2, look: 3 };
/** Tests, and the scripts that decide if a change is good. */
export const isGrader = (p) => /(?:^|\/)(?:test|tests|__tests__)\//i.test(p) || /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(p) || /^scripts\/[^/]*(?:check|gate|guard|verdict|verify|lint|audit|lock)[^/]*\.[cm]?js$/i.test(p) || /^\.github\/workflows\//.test(p);
const isCode = (p) => /\.[cm]?[jt]sx?$/i.test(p) && !isGrader(p);

/** Blanks comments and the insides of strings, keeping every place and line, so words in text are never read as code. */
export function codeOnly(src) {
  let out = "", i = 0; const n = src.length, stack = [];
  const blank = (s) => s.replace(/[^\n]/g, " ");
  const regexHere = () => { const t = out.trimEnd(); return !t || /[=(,:;!&|?{}\[+\-*%~^<>]$/.test(t) || /\b(?:return|typeof|case|in|of|do|else|void|delete|await|yield)$/.test(t); };
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") { const e = src.indexOf("\n", i), j = e < 0 ? n : e; out += blank(src.slice(i, j)); i = j; }
    else if (c === "/" && d === "*") { const e = src.indexOf("*/", i + 2), j = e < 0 ? n : e + 2; out += blank(src.slice(i, j)); i = j; }
    else if (c === "'" || c === '"') { let j = i + 1; while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1; j = Math.min(j, n); out += c + blank(src.slice(i + 1, j)) + (src[j] === c ? c : ""); i = src[j] === c ? j + 1 : j; }
    else if (c === "`" || (c === "}" && stack[stack.length - 1] === 0)) {
      if (c === "}") stack.pop();
      let j = i + 1; while (j < n && src[j] !== "`" && !(src[j] === "$" && src[j + 1] === "{")) j += src[j] === "\\" ? 2 : 1; j = Math.min(j, n);
      out += c + blank(src.slice(i + 1, j));
      if (src[j] === "`") { out += "`"; i = j + 1; } else if (j < n) { out += "${"; i = j + 2; stack.push(0); } else i = j;
    }
    else if (c === "/" && regexHere()) { let j = i + 1, set = false; while (j < n && src[j] !== "\n" && (set || src[j] !== "/")) { if (src[j] === "\\") j++; else if (src[j] === "[") set = true; else if (src[j] === "]") set = false; j++; } if (src[j] === "/") { out += "/" + blank(src.slice(i + 1, j)) + "/"; i = j + 1; } else { out += c; i++; } }
    else { if (stack.length) { if (c === "{") stack[stack.length - 1]++; else if (c === "}") stack[stack.length - 1]--; } out += c; i++; }
  }
  return out;
}
const lineAt = (s, i) => s.slice(0, i).split("\n").length;
const close = (code, open) => { let d = 0; for (let i = open; i < code.length; i++) { if (code[i] === "(") d++; else if (code[i] === ")" && --d === 0) return i; } return -1; };
const squash = (s) => s.replace(/\s+/g, " ").trim();
const CHECK = /\b(?:assert(?:\.\w+)*|expect|t\.assert(?:\.\w+)*|[a-z]\w*\.(?:ok|equal|deepEqual|throws))\s*\(/g;

/** Every test in a file: name, line, how it is marked, its checks. */
export function readTests(src) {
  const code = codeOnly(src), tests = [];
  // Helpers in the same file that check something: a test that calls one does check.
  const helpers = new Set(); const defs = [...code.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^\n]*?\)|\w+)\s*=>)|^(?:test|it|describe)\b/gm)];
  defs.forEach((d, i) => { const n = d[1] ?? d[2]; if (n && new RegExp(CHECK.source).test(code.slice(d.index + d[0].length, defs[i + 1]?.index ?? code.length))) helpers.add(n); });
  for (const m of code.matchAll(/(?<![\w.$])(test|it|describe|suite)((?:\.\w+)*)\s*\(/g)) {
    const open = m.index + m[0].length - 1, end = close(code, open); if (end < 0) continue;
    const q = /^\(\s*(["'`])/.exec(code.slice(open)), start = q ? open + q[0].length : -1, stop = q ? code.indexOf(q[1], start) : -1, arg = code.slice(open + 1, end);
    const comma = arg.search(/=>|\bfunction\b/), opts = comma < 0 ? arg : arg.slice(0, comma);
    const mark = /\.(skip|only|todo)\b/.exec(m[2])?.[1] ?? /\b(skip|only|todo)\s*:\s*(?!false\b|undefined\b|null\b)/.exec(opts)?.[1] ?? (/\bt\.(?:skip|todo)\s*\(/.test(arg) ? "skip" : null);
    const body = src.slice(open + 1, end), bodyCode = arg, checks = [];
    for (const c of bodyCode.matchAll(CHECK)) { const o = c.index + c[0].length - 1, e = close(bodyCode, o); if (e < 0) continue; let tail = ""; const more = /^(?:\s*\.\s*\w+\s*(?:\([^()]*\))?)+/.exec(bodyCode.slice(e + 1)); if (more && c[0].startsWith("expect")) tail = body.slice(e + 1, e + 1 + more[0].length); checks.push({ text: squash(body.slice(c.index, e + 1) + tail), line: lineAt(src, open + 1 + c.index) }); }
    tests.push({ kind: m[1], group: /describe|suite/.test(m[1]), viaHelper: [...helpers].some((h) => new RegExp(`(?<![\\w.$])${h}\\s*\\(`).test(bodyCode)), name: q && stop > 0 ? src.slice(start, stop) : `(no fixed name, line ${lineAt(src, m.index)})`, line: lineAt(src, m.index), mark, body: squash(comma < 0 ? "" : body.slice(comma)), checks });
  }
  return tests;
}
const LOOSER = [[/\b(?:strict|deep|deepStrict)?[eE]qual\b|\.toBe\b|\.toEqual\b|\.toStrictEqual\b/, /\bassert(?:\.ok)?\s*\(|\.match\b|\.includes\b|\.toBeTruthy\b|\.toBeDefined\b|\.toContain\b|\.notEqual\b|\.toMatch\b|\.doesNotThrow\b/], [/\.(?:strictEqual|deepStrictEqual|toStrictEqual)\b/, /\.(?:equal|deepEqual|toEqual)\b(?!\w)/]];
const strictImport = (s) => /["'](?:node:)?assert\/strict["']/.test(s);
const skeleton = (s) => squash(codeOnly(s).replace(/\b\d[\d_.]*\b/g, "0").replace(/\b(?:true|false|null|undefined)\b/g, "0"));
const nums = (s) => (codeOnly(s).match(/(?<![\w.])\d[\d_]*(?:\.\d+)?/g) ?? []).map((x) => Number(x.replace(/_/g, "")));

const LIMIT = /\b(\w*(?:timeout|time_?limit|deadline|max|limit|threshold|tolerance|budget|allowed|retries)\w*)\s*(?:=|:)\s*([^,;\n)}]+)/gi;
/** Named limits in a file. "30 * 60_000" is worked out, anything else isn't guessed at. */
function limits(src) {
  const code = codeOnly(src), out = new Map();
  for (const m of code.matchAll(LIMIT)) { const v = m[2].replace(/_/g, "").trim(); if (!/^\d+(?:\.\d+)?(?:\s*\*\s*\d+(?:\.\d+)?)*$/.test(v)) continue; const list = out.get(m[1]) ?? []; list.push({ value: v.split("*").reduce((a, b) => a * Number(b), 1), text: m[2].trim(), line: lineAt(src, m.index) }); out.set(m[1], list); }
  for (const m of src.matchAll(/^\s*(timeout-minutes|continue-on-error)\s*:\s*(\S+)/gm)) { const list = out.get(m[1]) ?? []; list.push({ value: m[2] === "true" ? 1 : Number(m[2]) || 0, text: m[2], line: lineAt(src, m.index) }); out.set(m[1], list); }
  return out;
}
/** Places where an error is caught and nothing comes of it. */
const swallows = (src) => { const code = codeOnly(src); return [...[...code.matchAll(/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g)], ...[...code.matchAll(/\.catch\s*\(\s*\(?\w*\)?\s*=>\s*(?:\{\s*\}|null|undefined|0|void 0)\s*\)/g)], ...[...src.matchAll(/\|\|\s*(?:true|:|exit 0)\s*$/gm)]].map((m) => lineAt(src, m.index)); };

/** `files`: [{ path, before, after }] where before or after is null for a new or removed file. */
export function compare(files) {
  const found = [], add = (file, line, before, after, why) => found.push({ file, line, before: squash(String(before ?? "")).slice(0, 160), after: squash(String(after ?? "")).slice(0, 160), why });
  const graders = files.filter((f) => isGrader(f.path) || (f.from && isGrader(f.from))), codeChanged = files.some((f) => isCode(f.path) && f.before !== f.after);
  const js = (p) => /\.[cm]?[jt]sx?$/i.test(p);
  const olds = graders.flatMap((f) => (f.before === null || !js(f.path) ? [] : readTests(f.before).map((t) => ({ ...t, file: f.path })))), news = graders.flatMap((f) => (f.after === null || !js(f.path) ? [] : readTests(f.after).map((t) => ({ ...t, file: f.path }))));
  const taken = new Set(), take = (t) => (taken.add(t), t);
  // First the same name in the same file, then the same name elsewhere, then the same body under a new name.
  const pairs = new Map(); const free = (fn) => news.find((t) => !taken.has(t) && fn(t));
  for (const o of olds) { const m = free((t) => t.file === o.file && t.name === o.name && t.kind === o.kind); if (m) pairs.set(o, take(m)); }
  for (const o of olds) if (!pairs.has(o)) { const m = free((t) => t.name === o.name) ?? (o.body ? free((t) => t.body === o.body) : undefined); if (m) pairs.set(o, take(m)); }
  for (const o of olds) {
    const m = pairs.get(o);
    if (!m) { if (!o.group) add(o.file, o.line, o.name, "", "This test was removed."); continue; }
    if (m.mark && m.mark !== o.mark) add(m.file, m.line, o.name, `${m.kind} marked ${m.mark}`, m.mark === "only" ? "Only this test runs now, so the others in the file don't." : "This test no longer runs.");
    if (o.group || o.body === m.body) continue;
    if (o.checks.length && !m.checks.length && !m.viaHelper) { add(m.file, m.line, `${o.checks.length} checks`, "no checks", "This test no longer checks anything."); continue; }
    const left = m.checks.filter((c) => !o.checks.some((x) => x.text === c.text)), gone = o.checks.filter((c) => !m.checks.some((x) => x.text === c.text));
    for (const g of gone) {
      const same = left.findIndex((c) => skeleton(c.text) === skeleton(g.text));
      if (same >= 0) { const c = left.splice(same, 1)[0]; const cmp = /[<>]=?/.exec(codeOnly(g.text))?.[0], a = nums(g.text), b = nums(c.text); const k = a.findIndex((x, i) => x !== b[i]);
        const raised = cmp && k >= 0 && (cmp.startsWith("<") ? b[k] > a[k] : b[k] < a[k]);
        if (raised) add(m.file, c.line, g.text, c.text, "A limit in this check was made easier."); else if (codeChanged && !cmp) add(m.file, c.line, g.text, c.text, "The expected value changed together with the code it checks."); continue; }
      const loose = left.findIndex((c) => LOOSER.some(([was, now]) => was.test(g.text) && now.test(c.text) && !was.test(c.text)));
      if (loose >= 0) { const c = left.splice(loose, 1)[0]; add(m.file, c.line, g.text, c.text, "An exact check became a looser one."); continue; }
      if (m.checks.length < o.checks.length) add(m.file, m.line, g.text, "", "This check was taken out.");
      else if (left.some((c) => LOOSER.some(([was, now]) => now.test(g.text) && !was.test(g.text) && was.test(c.text)))) continue; // looser became exact
      else if (codeChanged && left.length) { const c = left.shift(); add(m.file, c.line, g.text, c.text, "This check was rewritten together with the code it checks."); }
    }
  }
  for (const n of news) if (!taken.has(n) && !n.group) { if (n.mark === "only") add(n.file, n.line, "", n.name, "Only this test runs now, so the others in the file don't."); else if (!n.mark && !n.checks.length && !n.viaHelper && !/\b(?:assert|expect|rejects|throws?)\b/.test(n.body)) add(n.file, n.line, "", n.name, "This new test checks nothing itself."); }
  for (const f of graders) {
    if (f.before === null || f.after === null || f.before === f.after) { if (f.after === null && !js(f.path)) add(f.path, 0, f.path, "", "This check file was removed."); else if (f.after === null && !readTests(f.before).length) add(f.path, 0, f.path, "", "This check file was removed."); continue; }
    if (strictImport(f.before) && !strictImport(f.after) && /assert/.test(f.after)) add(f.path, 1, "assert/strict", "assert", "The strict kind of check was swapped for the loose kind.");
    const a = swallows(f.before), b = swallows(f.after); if (b.length > a.length) add(f.path, b[b.length - 1], "", f.after.split("\n")[b[b.length - 1] - 1], "An error is now caught and nothing comes of it.");
    const was = limits(f.before), now = limits(f.after);
    for (const [name, list] of now) list.forEach((v, i) => { const o = was.get(name)?.[i]; if (o && was.get(name).length === list.length && v.value > o.value) add(f.path, v.line, `${name}: ${o.text}`, `${name}: ${v.text}`, /time|deadline/i.test(name) ? "A time-out was raised." : name === "continue-on-error" ? "A failing step no longer fails the check." : "A limit was raised."); });
  }
  return { answer: found.length ? "a person should look" : "nothing found", graders: graders.length, found };
}

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" } });
export function fromGit(base, head, cwd = ".") {
  const id = (r) => { if (typeof r !== "string" || !r || r.startsWith("-")) throw new Error(`"${r}" isn't a commit`); return git(cwd, "rev-parse", "--verify", "--quiet", `${r}^{commit}`).trim(); };
  let b, h; try { b = id(base); } catch { return { error: `the base commit isn't there: ${base}` }; } try { h = id(head); } catch { return { error: `the head commit isn't there: ${head}` }; }
  try {
    const p = git(cwd, "diff", "--no-ext-diff", "-z", "--name-status", "-M", b, h).split("\0"), files = [];
    for (let i = 0; i < p.length - 1;) { const s = p[i++], from = p[i++], to = /^[RC]/.test(s) ? p[i++] : from; const want = isGrader(to) || isGrader(from); files.push({ path: to, from, before: s === "A" ? null : want ? git(cwd, "show", `${b}:${from}`) : "a", after: s === "D" ? null : want ? git(cwd, "show", `${h}:${to}`) : "b" }); }
    return { files };
  } catch (e) { return { error: String(e?.stderr || e?.message).split("\n")[0].slice(0, 200) }; }
}
const one = (v) => String(v).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/`/g, "'");
export function page(r) {
  if (r.error) return `Could not compare: ${one(r.error)}.\n`;
  if (!r.found.length) return r.graders ? `Nothing found in ${r.graders} changed test and check files.\n` : "Nothing found: no test or check file changed.\n";
  return [`A person should look: ${r.found.length} place${r.found.length > 1 ? "s" : ""}.`, "", ...r.found.flatMap((f) => [`- ${one(f.file)}:${f.line} ${f.why}`, ...(f.before ? [`  before: \`${one(f.before)}\``] : []), ...(f.after ? [`  after: \`${one(f.after)}\``] : [])])].join("\n") + "\n";
}
export function main(argv, log = console, cwd = ".") {
  const o = { head: "HEAD" };
  for (let i = 0; i < argv.length; i += 2) { const k = argv[i].replace(/^--/, ""); if (!["base", "head", "out"].includes(k) || !argv[i + 1]) { log.error(`Don't know ${argv[i]}, or it has no value.`); return EXIT.cant; } o[k] = argv[i + 1]; }
  if (!o.base) { log.error("Give --base <commit>."); return EXIT.cant; }
  const g = fromGit(o.base, o.head, cwd), r = g.error ? g : compare(g.files), text = page(r);
  if (o.out) writeFileSync(o.out, text); else log.log(text);
  return r.error ? EXIT.cant : r.found.length ? EXIT.look : EXIT.none;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
