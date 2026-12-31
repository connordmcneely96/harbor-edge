#!/usr/bin/env node
// Change a document with a receipt and a way back (runway 194, part 1, #427).
// Pure local file operations. No network, no model.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function sha256(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function hasHiddenOrDotDot(filePath) {
  const parts = String(filePath || "").replace(/\\/g, "/").split("/");
  for (const p of parts) {
    if (p === "..") return true;
    if (p.length > 1 && p.startsWith(".") && p !== ".") return true;
  }
  return false;
}

/**
 * Verify a target path sits inside one of `allowDirs`, has no `..` or hidden segments,
 * and does not resolve via symlink outside the allowed folders.
 */
export function resolveAllowedPath(filePath, allowDirs) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    return { ok: false, status: "could not read", reason: "file path is empty" };
  }
  if (!Array.isArray(allowDirs) || allowDirs.length === 0) {
    return { ok: false, status: "refused", reason: "no allowed folders given (--allow)" };
  }
  if (hasHiddenOrDotDot(filePath)) {
    return { ok: false, status: "refused", reason: "hidden files and '..' paths are refused" };
  }
  const abs = resolve(filePath);
  if (hasHiddenOrDotDot(basename(abs))) {
    return { ok: false, status: "refused", reason: "hidden files are refused" };
  }
  if (!existsSync(abs)) {
    // Distinguish a missing file from a broken symlink.
    try {
      lstatSync(abs);
      return { ok: false, status: "refused", reason: "broken symlink refused" };
    } catch {
      return { ok: false, status: "nothing found", reason: "file does not exist" };
    }
  }
  let realTarget;
  try {
    realTarget = realpathSync(abs);
  } catch {
    return { ok: false, status: "could not read", reason: "could not resolve target path" };
  }
  for (const dir of allowDirs) {
    if (typeof dir !== "string" || !dir.trim()) continue;
    let realDir;
    try {
      realDir = realpathSync(resolve(dir));
    } catch {
      continue;
    }
    const rel = relative(realDir, realTarget);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel) && !hasHiddenOrDotDot(rel)) {
      return { ok: true, path: realTarget, dir: realDir };
    }
  }
  return { ok: false, status: "refused", reason: "path (or symlink target) is outside allowed folders" };
}

/** The text of a file, or null when its bytes are not plain UTF-8 text: read as text, such a file would lose bytes, and so would its copy. */
function readText(path) {
  const bytes = readFileSync(path);
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? text : null;
}
const NOT_TEXT = { ok: false, status: "could not read", reason: "not plain UTF-8 text; not touched" };

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + 1; // "aa" is in "aaa" twice
  }
  return count;
}

function computeUpdated(content, edits) {
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, reason: "no edits given" };
  }
  let next = content;
  for (const [i, edit] of edits.entries()) {
    if (!edit || typeof edit !== "object" || typeof edit.old !== "string" || typeof edit.new !== "string") {
      return { ok: false, reason: `edit ${i + 1} is invalid` };
    }
    if (!edit.old) return { ok: false, reason: `edit ${i + 1} has empty old text` };
    const hits = countOccurrences(next, edit.old);
    if (hits === 0) return { ok: false, reason: `edit ${i + 1}: old text not found` };
    if (hits > 1) {
      return { ok: false, reason: `edit ${i + 1}: old text found ${hits} times (must be exactly once)` };
    }
    const idx = next.indexOf(edit.old);
    next = next.slice(0, idx) + edit.new + next.slice(idx + edit.old.length);
  }
  return { ok: true, content: next };
}

function stamp(now) {
  if (typeof now === "string") return now;
  if (typeof now === "number" && Number.isFinite(now)) return new Date(now).toISOString();
  return new Date().toISOString();
}

/** Create a proposal without modifying the file. */
export function propose(filePath, edits, opts = {}) {
  const checked = resolveAllowedPath(filePath, opts.allow);
  if (!checked.ok) return checked;
  let content;
  try {
    content = readText(checked.path);
  } catch {
    return { ok: false, status: "could not read", reason: "could not read file" };
  }
  if (content === null) return NOT_TEXT;
  const beforeSha256 = sha256(content);
  const updated = computeUpdated(content, edits);
  if (!updated.ok) return { ok: false, status: "refused", reason: updated.reason };
  return {
    ok: true,
    status: "ok",
    proposal: {
      file: checked.path,
      beforeSha256,
      edits: edits.map((e) => ({ old: e.old, new: e.new })),
      createdAt: stamp(opts.now),
    },
  };
}

function writeAtomic(targetPath, content, tmpTag) {
  const tmpPath = join(dirname(targetPath), `.doc-edit-tmp-${process.pid}-${tmpTag}`);
  try {
    writeFileSync(tmpPath, content, "utf8");
    chmodSync(tmpPath, statSync(targetPath).mode & 0o777); // a script stays runnable
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * Apply a proposal only if the file still matches `proposal.beforeSha256`.
 * Keeps a backup copy first, writes via temp file + rename, then reads back.
 */
export function apply(proposal, opts = {}) {
  if (
    !proposal ||
    typeof proposal !== "object" ||
    typeof proposal.file !== "string" ||
    typeof proposal.beforeSha256 !== "string"
  ) {
    return { ok: false, status: "could not read", reason: "invalid proposal" };
  }
  const checked = resolveAllowedPath(proposal.file, opts.allow);
  if (!checked.ok) return checked;
  let current;
  try {
    current = readText(checked.path);
  } catch {
    return { ok: false, status: "could not read", reason: "could not read file" };
  }
  if (current === null) return NOT_TEXT;
  const currentHash = sha256(current);
  if (currentHash !== proposal.beforeSha256) {
    return { ok: false, status: "refused", reason: "file changed after the proposal; not touched" };
  }
  const updated = computeUpdated(current, proposal.edits);
  if (!updated.ok) return { ok: false, status: "refused", reason: updated.reason };

  const backupDir = opts.backupDir ? resolve(opts.backupDir) : dirname(checked.path);
  mkdirSync(backupDir, { recursive: true });
  const copyPath = join(backupDir, `${basename(checked.path)}.bak-${currentHash.slice(0, 12)}`);
  writeFileSync(copyPath, current, "utf8");

  // Hook so tests can simulate a stop between the backup copy and the write.
  if (typeof opts.beforeWrite === "function") opts.beforeWrite({ file: checked.path, copy: copyPath });

  try {
    writeAtomic(checked.path, updated.content, String(Date.now()));
  } catch (err) {
    return { ok: false, status: "error", reason: `write failed: ${String(err?.message || err)}` };
  }
  let verify;
  try {
    verify = readFileSync(checked.path, "utf8");
  } catch {
    return { ok: false, status: "could not read", reason: "could not read file back after write" };
  }
  const afterHash = sha256(verify);
  if (afterHash !== sha256(updated.content)) {
    return { ok: false, status: "error", reason: "read-back checksum mismatch" };
  }
  return {
    ok: true,
    status: "ok",
    receipt: { file: checked.path, before: currentHash, after: afterHash, copy: copyPath, time: stamp(opts.now) },
  };
}

/** Restore the backup copy only when the file still matches `receipt.after`. */
export function undo(receipt, opts = {}) {
  if (
    !receipt ||
    typeof receipt !== "object" ||
    typeof receipt.file !== "string" ||
    typeof receipt.before !== "string" ||
    typeof receipt.after !== "string" ||
    typeof receipt.copy !== "string"
  ) {
    return { ok: false, status: "could not read", reason: "invalid receipt" };
  }
  const checked = resolveAllowedPath(receipt.file, opts.allow);
  if (!checked.ok) return checked;
  let current;
  try {
    current = readText(checked.path);
  } catch {
    return { ok: false, status: "could not read", reason: "could not read file" };
  }
  if (current === null) return NOT_TEXT;
  if (sha256(current) !== receipt.after) {
    return { ok: false, status: "refused", reason: "file changed after receipt; undo refused" };
  }
  let backup;
  try {
    backup = readFileSync(receipt.copy, "utf8");
  } catch {
    return { ok: false, status: "not on record", reason: "could not read backup copy" };
  }
  if (sha256(backup) !== receipt.before) {
    return { ok: false, status: "refused", reason: "backup copy checksum does not match receipt.before" };
  }
  try {
    writeAtomic(checked.path, backup, `undo-${Date.now()}`);
  } catch (err) {
    return { ok: false, status: "error", reason: `restore failed: ${String(err?.message || err)}` };
  }
  const verified = sha256(readFileSync(checked.path, "utf8"));
  if (verified !== receipt.before) {
    return { ok: false, status: "error", reason: "read-back checksum mismatch after undo" };
  }
  return { ok: true, status: "ok", file: checked.path, restored: verified };
}

function parseArgs(argv) {
  const out = { cmd: argv[0] ?? null, target: argv[1] ?? null, edits: null, allow: [], out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--edits") out.edits = argv[++i] ?? null;
    else if (a === "--allow") out.allow.push(argv[++i] ?? "");
    else if (a === "--out") out.out = argv[++i] ?? null;
  }
  return out;
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    console.error(`could not read ${what} file`);
    process.exitCode = 1;
    return undefined;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.cmd || !args.target) {
    console.error(
      "usage: node scripts/doc-edit.mjs propose <file> --edits edits.json --allow <dir> | apply <proposal.json> --allow <dir> | undo <receipt.json> --allow <dir>",
    );
    process.exitCode = 1;
    return;
  }
  let res;
  if (args.cmd === "propose") {
    const edits = readJson(args.edits, "edits");
    if (edits === undefined) return;
    res = propose(args.target, edits, { allow: args.allow });
  } else if (args.cmd === "apply") {
    const proposal = readJson(args.target, "proposal");
    if (proposal === undefined) return;
    res = apply(proposal, { allow: args.allow });
  } else if (args.cmd === "undo") {
    const receipt = readJson(args.target, "receipt");
    if (receipt === undefined) return;
    res = undo(receipt, { allow: args.allow });
  } else {
    console.error("unknown command");
    process.exitCode = 1;
    return;
  }
  const text = JSON.stringify(res, null, 2) + "\n";
  if (args.out && res.ok) writeFileSync(args.out, text, "utf8");
  else process.stdout.write(text);
  if (!res.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
