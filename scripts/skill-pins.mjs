#!/usr/bin/env node
// Runway 178 (part 1): pin every skill folder to its skills-gate fingerprint.
// Imports scanSkill and diffReports from ./skills-gate.mjs — does not compute a second fingerprint.
// No network, no model, no secrets. Caller passes --date for deterministic output.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { diffReports, scanSkill } from "./skills-gate.mjs";

export const MAX_FILE_BYTES = 1024 * 1024;
export const NO_TEST_ON_RECORD = "no test on record";
export const NO_LIST_YET = "no list yet";
export const NOT_APPROVED_FOR_VERSION = "not approved for this version";
export const NOT_ON_RECORD = "not on record";
export const DEFAULT_DIRS = ["skills", ".claude/skills"];

const HIDDEN_NAME_RE =
  /[\u0000-\u001f\u007f-\u009f­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{e0000}-\u{e0fff}]/u;

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function isInside(rootReal, targetReal) {
  return targetReal === rootReal || targetReal.startsWith(rootReal + sep);
}

/**
 * Find symlinks leaving the folder, hidden characters in names, and files over 1 MB.
 * Never follows links that escape the folder.
 */
export function auditSkillEntries(folderPath) {
  const rootReal = realpathSync(resolve(folderPath));
  const warnings = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort(byString)) {
      const full = join(dir, name);
      const rel = relative(rootReal, full).replace(/\\/g, "/");
      if (HIDDEN_NAME_RE.test(name)) {
        warnings.push({ kind: "hidden-char-name", path: rel, detail: "Hidden character in name" });
      }
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        let targetReal;
        try {
          targetReal = realpathSync(full);
        } catch {
          warnings.push({ kind: "symlink-outside", path: rel, detail: "Broken symlink refused" });
          continue;
        }
        if (!isInside(rootReal, targetReal)) {
          warnings.push({ kind: "symlink-outside", path: rel, detail: "Link leaves skill folder" });
        }
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile() && st.size > MAX_FILE_BYTES) {
        warnings.push({ kind: "over-1mb", path: rel, detail: `File exceeds 1 MB (${st.size} bytes)` });
      }
    }
  };
  walk(rootReal);
  return warnings.sort((a, b) => byString(a.path, b.path) || a.kind.localeCompare(b.kind));
}

function stableFileList(files) {
  return files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size })).sort((a, b) => byString(a.path, b.path));
}

function normalizeProof(proof) {
  if (!proof || typeof proof !== "object") return NO_TEST_ON_RECORD;
  const name = typeof proof.test === "string" ? proof.test.trim() : "";
  if (!name) return NO_TEST_ON_RECORD;
  return {
    test: name,
    withSkill: proof.withSkill ?? "not on record",
    withoutSkill: proof.withoutSkill ?? "not on record",
  };
}

/**
 * Scan a skill folder with Windows and Linux line endings treated alike (runway 178, part 2).
 * The gate hashes raw bytes, so the text files are copied with CRLF turned into LF and the gate scans the copy:
 * one fingerprint formula, not two. Files with a zero byte are not text and are copied as they are.
 */
function scanNormalized(folder) {
  const rootReal = realpathSync(resolve(folder));
  const tmp = mkdtempSync(join(tmpdir(), "skill-pins-"));
  const copy = join(tmp, "skill");
  const links = [];
  try {
    mkdirSync(copy);
    const walk = (dir, out) => {
      for (const name of readdirSync(dir).sort(byString)) {
        const full = join(dir, name);
        const dest = join(out, name);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) links.push({ full, dest });
        else if (st.isDirectory()) {
          mkdirSync(dest);
          walk(full, dest);
        } else if (st.isFile()) {
          const buf = readFileSync(full);
          writeFileSync(dest, buf.includes(0) ? buf : Buffer.from(buf.toString("latin1").replace(/\r\n/g, "\n"), "latin1"));
        }
      }
    };
    walk(rootReal, copy);
    for (const { full, dest } of links) {
      let target = null;
      try {
        const real = realpathSync(full);
        if (isInside(rootReal, real)) target = join(copy, relative(rootReal, real));
      } catch {
        // broken link: falls through to the marker below
      }
      if (target && existsSync(target)) symlinkSync(target, dest);
      else writeFileSync(dest, `link outside or broken: ${relative(rootReal, full)}`); // still counted, so a changed link changes the fingerprint
    }
    return scanSkill(copy);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Every skill folder under one or more skill directories, in a fixed order. The same name in two places is an error. */
export function collectSkillFolders(skillsDirs) {
  const dirs = Array.isArray(skillsDirs) ? skillsDirs : [skillsDirs];
  const found = [];
  for (const dir of dirs) {
    const rootAbs = resolve(dir);
    if (!existsSync(rootAbs)) throw new Error(`could not read skills directory: ${dir}`);
    const rootReal = realpathSync(rootAbs);
    for (const name of readdirSync(rootReal).sort(byString)) {
      const st = lstatSync(join(rootReal, name));
      if (!st.isSymbolicLink() && st.isDirectory()) found.push({ name, folder: `${String(dir).replace(/\\/g, "/").replace(/\/+$/, "")}/${name}`, path: join(rootReal, name) });
    }
  }
  const seen = new Map();
  for (const f of found) {
    if (seen.has(f.name)) throw new Error(`skill name used twice: ${f.name} (${seen.get(f.name)} and ${f.folder})`);
    seen.set(f.name, f.folder);
  }
  return found.sort((a, b) => byString(a.name, b.name));
}

/** Today's fingerprint of one skill folder, line endings normalised. Throws if it cannot be read: never "same". */
export function fingerprintOf(folder) {
  return scanNormalized(folder).fingerprint;
}

/**
 * Build a deterministic pin list from all skill folders under `skillsDir`.
 * Same content always produces the same bytes, regardless of disk order.
 */
export function buildPinList(skillsDir, options = {}) {
  const found = collectSkillFolders(skillsDir);
  const existingByName = new Map();
  if (Array.isArray(options.existing?.skills)) {
    for (const s of options.existing.skills) {
      if (s && typeof s.name === "string") existingByName.set(s.name, s);
    }
  }
  const skills = [];
  for (const { name, path: folder } of found) {
    let warnings;
    let report;
    try {
      warnings = auditSkillEntries(folder);
      report = scanNormalized(folder);
    } catch (err) {
      throw new Error(`could not read skill ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const prev = existingByName.get(name);
    const files = stableFileList(report.files);
    if (HIDDEN_NAME_RE.test(name)) {
      warnings.unshift({ kind: "hidden-char-name", path: name, detail: "Hidden character in skill folder name" });
    }
    // An approval and a test belong to the version they were given for. Changed content loses both until a person looks again.
    const same = prev?.fingerprint === report.fingerprint;
    const before = same ? prev?.previousApproval : prev?.approvedBy && prev.approvedBy !== NOT_APPROVED_FOR_VERSION && prev.approvedBy !== "not on record" ? { date: prev.date ?? "not on record", approvedBy: prev.approvedBy, fingerprint: prev.fingerprint } : prev?.previousApproval;
    const approvedNow = options.approvals?.[name] ?? options.approvedBy;
    const approvedBy = approvedNow ?? (same ? prev?.approvedBy : before ? NOT_APPROVED_FOR_VERSION : null) ?? "not on record";
    skills.push({
      name,
      fingerprint: report.fingerprint,
      fileCount: files.length,
      source: options.source ?? prev?.source ?? options.registry?.[name]?.source ?? "local",
      // With the registry given, it is the only word on licence; where it is silent: not on record.
      licence: options.registry ? (options.registry[name]?.license || NOT_ON_RECORD) : report.licence,
      date: (options.approvals && !(name in options.approvals) ? undefined : options.date) ?? (same ? prev?.date : null) ?? NOT_ON_RECORD,
      approvedBy,
      ...(approvedBy === NOT_APPROVED_FOR_VERSION && before ? { previousApproval: before } : {}),
      proof: normalizeProof(options.proofBySkill?.[name] ?? (same ? prev?.proof : null)),
      warnings,
      files,
    });
  }
  return { version: 1, skills };
}

export function serializePinList(pinList) {
  return JSON.stringify(pinList, null, 2) + "\n";
}

function emptyResult(status, detail) {
  return {
    exitCode: 2,
    status,
    ...(detail ? { detail } : {}),
    newSkills: [],
    removedSkills: [],
    changedSkills: [],
    unchangedSkills: [],
  };
}

/**
 * Compare current skill folders against a saved pin list.
 * Missing list returns state "no list yet"; unreadable returns "could not read".
 */
export function checkPins(skillsDir, pinsPath) {
  if (!existsSync(pinsPath)) return emptyResult(NO_LIST_YET);

  let saved;
  try {
    saved = JSON.parse(readFileSync(pinsPath, "utf8"));
    if (!saved || !Array.isArray(saved.skills)) throw new Error("missing skills array");
  } catch {
    return emptyResult("could not read", `Pin list could not be read: ${pinsPath}`);
  }

  let current;
  try {
    current = buildPinList(skillsDir);
  } catch (err) {
    return emptyResult("could not read", err instanceof Error ? err.message : String(err));
  }

  let folders;
  try {
    folders = new Map(collectSkillFolders(skillsDir).map((f) => [f.name, f.folder]));
  } catch (err) {
    return emptyResult("could not read", err instanceof Error ? err.message : String(err));
  }
  const prevMap = new Map(saved.skills.map((s) => [s.name, s]));
  const currMap = new Map(current.skills.map((s) => [s.name, s]));
  const newSkills = [];
  const removedSkills = [];
  const changedSkills = [];
  const unchangedSkills = [];
  const prevApproval = (prev) => ({
    date: prev.date ?? "not on record",
    approvedBy: prev.approvedBy ?? "not on record",
    fingerprint: prev.fingerprint,
  });

  for (const [name, curr] of currMap.entries()) {
    const prev = prevMap.get(name);
    if (!prev) {
      newSkills.push({
        name,
        folder: folders.get(name),
        status: "new",
        approval: NOT_APPROVED_FOR_VERSION,
        fingerprint: curr.fingerprint,
        proof: curr.proof,
        warnings: curr.warnings,
      });
      continue;
    }
    const diff = diffReports(prev, curr);
    if (diff.fingerprintChanged || diff.changed.length || diff.added.length || diff.removed.length) {
      changedSkills.push({
        name,
        folder: folders.get(name),
        status: "changed",
        approval: NOT_APPROVED_FOR_VERSION,
        previousApproval: prevApproval(prev),
        changed: diff.changed,
        added: diff.added,
        removed: diff.removed,
        proof: prev.proof ?? NO_TEST_ON_RECORD,
        warnings: curr.warnings,
      });
    } else {
      unchangedSkills.push(name);
    }
  }
  for (const [name, prev] of prevMap.entries()) {
    if (!currMap.has(name)) {
      removedSkills.push({ name, status: "removed", previousApproval: prevApproval(prev) });
    }
  }

  // Writing the list again does not approve anything: a pinned version nobody looked at still counts as a difference.
  const waiting = unchangedSkills.filter((n) => prevMap.get(n)?.approvedBy === NOT_APPROVED_FOR_VERSION);
  const differs = newSkills.length > 0 || removedSkills.length > 0 || changedSkills.length > 0 || waiting.length > 0;
  return {
    exitCode: differs ? 3 : 0,
    status: differs ? "differs" : "same",
    newSkills,
    removedSkills,
    changedSkills,
    unchangedSkills,
    notApproved: waiting,
  };
}

/** Plain words for a person: each skill that differs, its files, and how to approve. Never says "fine" for a list that could not be read. */
export function explainCheck(result, dirs = DEFAULT_DIRS) {
  if (result.status === "same") return "skill pins: every skill is the same as checked";
  if (result.status === NO_LIST_YET) return "skill pins: no list yet. Run: node scripts/skill-pins.mjs --write";
  if (result.status === "could not read") return `skill pins: could not read. ${result.detail ?? ""}`.trim();
  const lines = ["skill pins: a skill is not the same as checked."];
  const at = (s) => (s.folder ? `${s.folder}/` : "");
  for (const s of result.changedSkills) {
    const files = [...s.changed.map((f) => `changed ${f}`), ...s.added.map((f) => `added ${f}`), ...s.removed.map((f) => `removed ${f}`)];
    lines.push(`- ${s.name} changed since checked: ${files.length ? files.map((f) => f.replace(/^(\w+) /, `$1 ${at(s)}`)).join(", ") : "fingerprint differs"}`);
  }
  for (const s of result.newSkills) lines.push(`- ${s.name} is new, never checked (${at(s)})`);
  for (const s of result.removedSkills) lines.push(`- ${s.name} is gone from the folders (was checked)`);
  for (const n of result.notApproved ?? []) lines.push(`- ${n} is saved but nobody has approved this version`);
  const need = [...result.changedSkills.map((s) => s.name), ...result.newSkills.map((s) => s.name), ...(result.notApproved ?? [])];
  const dirFlags = dirs.map((d) => `--dir ${d}`).join(" ");
  lines.push(need.length
    ? `To approve: a person reads each file above, then runs: node scripts/skill-pins.mjs --write ${dirFlags} ${need.map((n) => `--approve ${n}=<their name>`).join(" ")} && npm run registry`
    : `To accept the removal: a person runs: node scripts/skill-pins.mjs --write ${dirFlags}`);
  return lines.join("\n");
}

function badPerson(name) {
  const n = typeof name === "string" ? name.trim() : "";
  if (!n || n.length > 80 || HIDDEN_NAME_RE.test(n) || n === NOT_ON_RECORD || n === NOT_APPROVED_FOR_VERSION) return `not a usable name: ${JSON.stringify(String(name).slice(0, 40))}`;
  return null;
}

/**
 * Decide what `--write` may do. The first list may be written with no approvals (everyone "not on record").
 * After that every new or changed skill, and every saved-but-unapproved one, needs its own person's name;
 * one name for many is refused and the skills are listed. Returns { ok: true, list } or { ok: false, message }.
 */
export function planWrite(skillsDir, pinsPath, options = {}) {
  let existing = null;
  let needed = [];
  if (existsSync(pinsPath)) {
    const check = checkPins(skillsDir, pinsPath);
    if (check.status === "could not read") return { ok: false, message: `could not read: ${check.detail ?? pinsPath}` };
    existing = JSON.parse(readFileSync(pinsPath, "utf8"));
    needed = [...check.changedSkills.map((s) => s.name), ...check.newSkills.map((s) => s.name), ...(check.notApproved ?? [])];
  }
  const current = collectSkillFolders(skillsDir).map((f) => f.name);
  const pool = existing ? needed : current;
  const approvals = { ...(options.approvals ?? {}) };
  if (options.approvedBy) {
    if (pool.length !== 1) {
      return { ok: false, message: `--approved-by names one person for every skill; ${pool.length} skill(s) would be approved at once: ${pool.join(", ") || "none"}. Use --approve <skill>=<name> for each.` };
    }
    approvals[pool[0]] = options.approvedBy;
  }
  for (const [skill, person] of Object.entries(approvals)) {
    if (!current.includes(skill)) return { ok: false, message: `--approve names a skill that is not there: ${skill}` };
    if (existing && !needed.includes(skill)) return { ok: false, message: `--approve ${skill}: that skill has not changed since checked` };
    const bad = badPerson(person);
    if (bad) return { ok: false, message: `--approve ${skill}: ${bad}` };
    approvals[skill] = person.trim();
  }
  const missing = needed.filter((n) => !(n in approvals));
  if (missing.length) {
    return { ok: false, message: `these skills need a person's name before the list is written: ${missing.join(", ")}. Nothing was written.\n${explainCheck(checkPins(skillsDir, pinsPath), Array.isArray(skillsDir) ? skillsDir : [skillsDir])}` };
  }
  const list = buildPinList(skillsDir, { existing, approvals, date: options.date, source: options.source, registry: options.registry });
  return { ok: true, list, approved: Object.keys(approvals).sort(byString), removed: existing ? existing.skills.filter((s) => !current.includes(s.name)).map((s) => s.name) : [] };
}

/** name → { license, source } from skills/registry.json. A missing or unreadable file is an error, not an empty answer. */
export function readRegistryFacts(path) {
  const reg = JSON.parse(readFileSync(path, "utf8"));
  if (!reg || !Array.isArray(reg.skills)) throw new Error(`registry has no skills list: ${path}`);
  return Object.fromEntries(reg.skills.map((s) => [s.id, { license: s.license, source: s.source }]));
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function parseArgs(argv) {
  const args = {
    mode: null,
    skillsDirs: [],
    approvals: {},
    badApprove: null,
    registryFile: "skills/registry.json",
    pinsFile: "skills-pins.json",
    date: null,
    approvedBy: null,
    source: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") args.mode = "write";
    else if (a === "--check") args.mode = "check";
    else if (a === "--dir") args.skillsDirs.push(argv[++i] ?? "");
    else if (a === "--registry") args.registryFile = argv[++i] ?? args.registryFile;
    else if (a === "--approve") {
      const v = argv[++i] ?? "";
      const at = v.indexOf("=");
      if (at < 1) args.badApprove = v;
      else args.approvals[v.slice(0, at)] = v.slice(at + 1);
    }
    else if (a === "--file") args.pinsFile = argv[++i] ?? args.pinsFile;
    else if (a === "--date") args.date = argv[++i] ?? null;
    else if (a === "--approved-by") args.approvedBy = argv[++i] ?? null;
    else if (a === "--source") args.source = argv[++i] ?? null;
  }
  return args;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const dirs = args.skillsDirs.length ? args.skillsDirs : DEFAULT_DIRS;
  if (args.mode === "write") {
    try {
      if (args.badApprove !== null) throw new Error(`--approve needs skill=name, got ${JSON.stringify(args.badApprove.slice(0, 40))}`);
      const pinsPath = resolve(args.pinsFile);
      const plan = planWrite(dirs, pinsPath, {
        approvals: args.approvals,
        approvedBy: args.approvedBy ?? undefined,
        date: args.date ?? new Date().toISOString().slice(0, 10),
        source: args.source ?? undefined,
        registry: existsSync(args.registryFile) ? readRegistryFacts(args.registryFile) : undefined,
      });
      if (!plan.ok) {
        process.stderr.write(`${plan.message}\n`);
        process.exit(2);
      }
      writeAtomic(pinsPath, serializePinList(plan.list));
      process.stdout.write(`wrote ${plan.list.skills.length} skill(s). Approved: ${plan.approved.join(", ") || "none"}. Removed: ${plan.removed.join(", ") || "none"}.\n`);
      process.exit(0);
    } catch (err) {
      process.stderr.write(`could not read: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(2);
    }
  } else if (args.mode === "check") {
    const result = checkPins(dirs, resolve(args.pinsFile));
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.exitCode !== 0) process.stderr.write(`${explainCheck(result, dirs)}\n`);
    process.exit(result.exitCode);
  } else {
    process.stderr.write(
      "Usage: node scripts/skill-pins.mjs (--write | --check) [--dir <skillsDir> ...] [--file <pinsFile>] [--date <iso>] [--approve <skill>=<name> ...] [--approved-by <name>] [--source <src>]\n",
    );
    process.exit(2);
  }
}
