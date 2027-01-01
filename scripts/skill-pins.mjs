#!/usr/bin/env node
// Runway 178 (part 1): pin every skill folder to its skills-gate fingerprint.
// Imports scanSkill and diffReports from ./skills-gate.mjs — does not compute a second fingerprint.
// No network, no model, no secrets. Caller passes --date for deterministic output.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { diffReports, scanSkill } from "./skills-gate.mjs";

export const MAX_FILE_BYTES = 1024 * 1024;
export const NO_TEST_ON_RECORD = "no test on record";
export const NO_LIST_YET = "no list yet";
export const NOT_APPROVED_FOR_VERSION = "not approved for this version";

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
 * Build a deterministic pin list from all skill folders under `skillsDir`.
 * Same content always produces the same bytes, regardless of disk order.
 */
export function buildPinList(skillsDir, options = {}) {
  const rootAbs = resolve(skillsDir);
  if (!existsSync(rootAbs)) {
    throw new Error(`could not read skills directory: ${skillsDir}`);
  }
  const rootReal = realpathSync(rootAbs);
  const existingByName = new Map();
  if (Array.isArray(options.existing?.skills)) {
    for (const s of options.existing.skills) {
      if (s && typeof s.name === "string") existingByName.set(s.name, s);
    }
  }
  const names = readdirSync(rootReal)
    .filter((name) => {
      const st = lstatSync(join(rootReal, name));
      return !st.isSymbolicLink() && st.isDirectory();
    })
    .sort(byString);

  const skills = [];
  for (const name of names) {
    const folder = join(rootReal, name);
    const warnings = auditSkillEntries(folder);
    const report = scanSkill(folder);
    const prev = existingByName.get(name);
    const files = stableFileList(report.files);
    if (HIDDEN_NAME_RE.test(name)) {
      warnings.unshift({ kind: "hidden-char-name", path: name, detail: "Hidden character in skill folder name" });
    }
    // An approval and a test belong to the version they were given for. Changed content loses both until a person looks again.
    const same = prev?.fingerprint === report.fingerprint;
    const before = same ? prev?.previousApproval : prev?.approvedBy && prev.approvedBy !== NOT_APPROVED_FOR_VERSION && prev.approvedBy !== "not on record" ? { date: prev.date ?? "not on record", approvedBy: prev.approvedBy, fingerprint: prev.fingerprint } : prev?.previousApproval;
    const approvedBy = options.approvedBy ?? (same ? prev?.approvedBy : before ? NOT_APPROVED_FOR_VERSION : null) ?? "not on record";
    skills.push({
      name,
      fingerprint: report.fingerprint,
      fileCount: files.length,
      source: options.source ?? prev?.source ?? "local",
      licence: report.licence,
      date: options.date ?? (same ? prev?.date : null) ?? "not on record",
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

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function parseArgs(argv) {
  const args = {
    mode: null,
    skillsDir: "skills",
    pinsFile: "skills-pins.json",
    date: null,
    approvedBy: null,
    source: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") args.mode = "write";
    else if (a === "--check") args.mode = "check";
    else if (a === "--dir") args.skillsDir = argv[++i] ?? args.skillsDir;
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
  if (args.mode === "write") {
    try {
      const pinsPath = resolve(args.pinsFile);
      let existing = null;
      if (existsSync(pinsPath)) {
        existing = JSON.parse(readFileSync(pinsPath, "utf8")); // unreadable stops here: writing over it would lose every approval
      }
      const list = buildPinList(args.skillsDir, {
        existing,
        date: args.date ?? undefined,
        approvedBy: args.approvedBy ?? undefined,
        source: args.source ?? undefined,
      });
      writeAtomic(pinsPath, serializePinList(list));
      process.exit(0);
    } catch (err) {
      process.stderr.write(`could not read: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(2);
    }
  } else if (args.mode === "check") {
    const result = checkPins(args.skillsDir, resolve(args.pinsFile));
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.exit(result.exitCode);
  } else {
    process.stderr.write(
      "Usage: node scripts/skill-pins.mjs (--write | --check) [--dir <skillsDir>] [--file <pinsFile>] [--date <iso>] [--approved-by <name>] [--source <src>]\n",
    );
    process.exit(2);
  }
}
