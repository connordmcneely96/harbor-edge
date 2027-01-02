#!/usr/bin/env node
// Open builders (runway 41, part 1): free open models build small orders. Plain code, no model in here, no network.
//
// The model works in a closed container with no key and no write access. What it returns is data: a list of files.
// This file decides what of that may become a pull request, and it is stricter than a reviewer on purpose:
//   - only files the order lists under "Files you may touch", and only new ones
//   - never a protected file (scripts/protected-paths.mjs), never a path that leaves the repo
//   - plain text only, with a size limit
// Passing here means "may be opened as a pull request". It never means "good": Claude reviews it and a person merges.
//
//   node scripts/open-builder.mjs plan <issue.json>                -> prints {"ok":true,"models":"a b","files":[...]}
//   node scripts/open-builder.mjs collect <order.md> <root> <out>  -> writes the listed files found under root as JSON
//   node scripts/open-builder.mjs take <order.md> <out.json> <root> -> checks that JSON and writes the files
// Exit codes: 0 = yes, 1 = refused (the reasons are printed), 2 = could not read.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { PROTECTED } from "./protected-paths.mjs";

/** Free models that built a real order here and passed review. A model joins this list by a pull request. */
export const MODELS = Object.freeze({
  deepseek: "opencode/deepseek-v4.1-flash-free",
  hy4: "opencode/hy4-flash-free",
});
/**
 * Free models on trial: each has its own label (open:mimo, open:pickle …), and open:auto never picks one. When one has built a real
 * order here that passed review, it moves up to MODELS by a pull request. Some makers keep what they are sent and may train on it
 * (OpenCode's page, read 1 Jan 2027). That is why they see this public repo and nothing else: no key, no private code, no threads.
 */
export const TRIAL = Object.freeze({
  mimo: "opencode/mimo-v2.6-flash-free",
  nemotron: "opencode/nemotron-3.5-super-vl-free",
  lightning: "opencode/nemotron-3.5-lightning-free",
  pickle: "opencode/big-pickle",
  iceman: "opencode/iceman-free",
  tidepool: "opencode/tidepool-alpha-free",
  flint: "opencode/flint-v1.1-free",
  muse: "opencode/muse-ember-1.1-free",
});
export const MAX_FILES = 8;
export const MAX_FILE_BYTES = 200_000;
const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// Where an order may put a new file. Anything else is for Claude or a person.
const HOMES = /^(src|test|scripts|docs)\/[A-Za-z0-9._/-]+\.(ts|mjs|js|md|json)$/;

const section = (body, title) => {
  const lines = String(body ?? "").split(/\r?\n/), at = lines.findIndex((l) => l.trim().toLowerCase() === `## ${title}`);
  if (at < 0) return null;
  const rest = lines.slice(at + 1), end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
};

/** Why a path may not be written. Null = it may. */
export function whyNotPath(path) {
  const p = String(path ?? "");
  if (!HOMES.test(p) || posix.normalize(p) !== p || p.split("/").some((x) => x === ".." || x.startsWith("."))) return "it is not a plain file in src, test, scripts or docs";
  const low = p.toLowerCase(), name = low.split("/").pop();
  const hit = PROTECTED.nestedNames.find((x) => x.name === name) ?? PROTECTED.folders.find((x) => low.startsWith(x.prefix)) ?? PROTECTED.files.find((x) => x.path.toLowerCase() === low);
  return hit ? `it is a protected file. ${hit.why}` : null;
}

/** The new files an order lists. Anything in the list that isn't marked (new), or may not be written, refuses the order. */
export function filesOf(body) {
  const text = section(body, "files you may touch");
  if (text === null) return { ok: false, errors: ['the order has no "Files you may touch" part'] };
  const named = [...text.matchAll(/`([^`]+)`(\s*\(new\))?/g)].map((m) => ({ path: m[1].trim(), fresh: Boolean(m[2]) }));
  const errors = [];
  if (!named.length) errors.push("the order lists no files");
  if (named.length > MAX_FILES) errors.push(`the order lists ${named.length} files; an open builder takes at most ${MAX_FILES}`);
  for (const f of named) {
    if (!f.fresh) errors.push(`${f.path}: an open builder makes new files only, and this one isn't marked (new)`);
    const why = whyNotPath(f.path); if (why) errors.push(`${f.path}: ${why}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, files: [...new Set(named.map((f) => f.path))] };
}

/** The same models, starting at a different one for each order, so a batch is spread and no free model takes it all. */
export const inTurn = (list, n) => { const at = list.length ? Math.abs(Math.trunc(n)) % list.length : 0; return [...list.slice(at), ...list.slice(0, at)]; };

/** May this issue be built, and by which models, in the order they are tried? `issue` is GitHub's own answer. */
export function plan(issue) {
  if (!issue || typeof issue.number !== "number") return { ok: false, errors: ["the issue could not be read"] };
  const errors = [], labels = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name ?? ""));
  if (issue.pull_request) errors.push("it is a pull request, not an order");
  if (issue.state !== "open") errors.push("the issue is not open");
  if (!WRITERS.has(issue.author_association)) errors.push("the order wasn't written by someone who may write to this repo");
  if (labels.includes("ready") || labels.includes("building")) errors.push("another builder has it (it is labelled ready or building)");
  const asked = labels.filter((l) => l.startsWith("open:")).map((l) => l.slice(5));
  let models = [];
  if (asked.length !== 1) errors.push("it needs exactly one open: label");
  else if (asked[0] === "auto") models = inTurn(Object.values(MODELS), issue.number);
  else if (Object.hasOwn(MODELS, asked[0])) models = [MODELS[asked[0]]];
  else if (Object.hasOwn(TRIAL, asked[0])) models = [TRIAL[asked[0]]];
  else errors.push(`open:${asked[0]} is not a model on the list`);
  if (!/\(runway [^)]*\)/i.test(issue.title ?? "")) errors.push("the title doesn't say which sprint it is for");
  const f = filesOf(issue.body); if (!f.ok) errors.push(...f.errors);
  return errors.length ? { ok: false, errors } : { ok: true, models: models.join(" "), files: f.files };
}

/** Reads only the listed files, and only real files that are really inside `root`. */
export function collect(body, root) {
  const f = filesOf(body); if (!f.ok) return f;
  const base = realpathSync(root), files = [], missing = [];
  for (const path of f.files) {
    const at = join(base, path);
    if (!existsSync(at)) { missing.push(path); continue; }
    const real = realpathSync(at);
    if (!lstatSync(at).isFile() || real !== resolve(at) || !real.startsWith(base + sep)) return { ok: false, errors: [`${path}: it is a link, not a file`] };
    if (lstatSync(at).size > MAX_FILE_BYTES) return { ok: false, errors: [`${path}: it is larger than ${MAX_FILE_BYTES} bytes`] };
    files.push({ path, text: readFileSync(at, "utf8") });
  }
  return { ok: true, files, missing };
}

/** Checks what came back against the order, as if it had been made up. `exists(path)` says whether the repo has that file already. */
export function accept(body, returned, exists = () => false) {
  const f = filesOf(body); if (!f.ok) return f;
  if (!returned || !Array.isArray(returned.files)) return { ok: false, errors: ["what came back could not be read"] };
  const errors = [], seen = new Set();
  for (const x of returned.files) {
    const path = typeof x?.path === "string" ? x.path : "";
    if (!f.files.includes(path)) { errors.push(`${path.slice(0, 120) || "a file with no name"}: the order doesn't list it`); continue; }
    if (seen.has(path)) errors.push(`${path}: it came back twice`); seen.add(path);
    if (typeof x.text !== "string" || !x.text.trim()) { errors.push(`${path}: it is empty`); continue; }
    if (Buffer.byteLength(x.text) > MAX_FILE_BYTES) errors.push(`${path}: it is larger than ${MAX_FILE_BYTES} bytes`);
    // Hidden characters can make code read one way and run another.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffd]/.test(x.text)) errors.push(`${path}: it holds hidden or broken characters`);
    if (exists(path)) errors.push(`${path}: the repo has this file already`);
  }
  for (const p of f.files) if (!seen.has(p)) errors.push(`${p}: it didn't come back`);
  return errors.length ? { ok: false, errors } : { ok: true, files: returned.files.map(({ path, text }) => ({ path, text })) };
}

function main([cmd, a, b, c]) {
  const read = (p) => readFileSync(p, "utf8");
  const done = (r) => { console.log(JSON.stringify(r.ok ? r : { ok: false, errors: r.errors })); return r.ok ? 0 : 1; };
  if (cmd === "plan" && a) return done(plan(JSON.parse(read(a))));
  if (cmd === "collect" && c) {
    const r = collect(read(a), b); if (!r.ok) return done(r);
    writeFileSync(c, JSON.stringify({ files: r.files })); return done({ ok: true, found: r.files.length, missing: r.missing });
  }
  if (cmd === "take" && c) {
    const root = realpathSync(c), r = accept(read(a), JSON.parse(read(b)), (p) => existsSync(join(root, p))); if (!r.ok) return done(r);
    for (const f of r.files) { mkdirSync(dirname(join(root, f.path)), { recursive: true }); writeFileSync(join(root, f.path), f.text, { mode: 0o644, flag: "wx" }); }
    return done({ ok: true, wrote: r.files.map((f) => f.path) });
  }
  console.log("usage: open-builder.mjs plan <issue.json> | collect <order.md> <root> <out.json> | take <order.md> <out.json> <root>"); return 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (err) { console.log(JSON.stringify({ ok: false, errors: [`could not read: ${String(err?.message ?? err).split("\n")[0]}`] })); process.exitCode = 2; }
}
