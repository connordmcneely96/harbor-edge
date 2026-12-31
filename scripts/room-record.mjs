#!/usr/bin/env node
// The nightly copy of the hand-overs (runway 68, part 1, #496).
// Pure local code: no network, no model. Never overwrites an existing hand-over file.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
// One copy of the pure parts, shared with the Worker (src/room-record.ts).
import { classifySpace, findSecretKind, safeDate, safeFileName, sha256, textOf } from "../src/room-record.ts";

export { classifySpace, findSecretKind, safeFileName, sha256 };

const INDEX_FILE = "index.json";

function ensureInside(outDir, fileName) {
  const root = resolve(outDir);
  const full = resolve(root, fileName);
  const rel = relative(root, full);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) {
    throw new Error("unsafe output filename rejected");
  }
  return full;
}

function emptySkipped() {
  return { private: 0, dm: 0, unreadableSpace: 0, unreadableText: 0 };
}

function readIndex(outDir) {
  const indexPath = join(outDir, INDEX_FILE);
  if (!existsSync(indexPath)) return { entries: [], withheld: [], skipped: emptySkipped() };
  try {
    const parsed = JSON.parse(readFileSync(indexPath, "utf8"));
    return {
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      withheld: Array.isArray(parsed.withheld) ? parsed.withheld : [],
      skipped: parsed.skipped && typeof parsed.skipped === "object" ? parsed.skipped : emptySkipped(),
    };
  } catch {
    throw new Error("could not read index.json");
  }
}

function summary(status, extra = {}) {
  return {
    status, written: 0, unchanged: 0, withheld: 0,
    skippedPrivate: 0, skippedDm: 0, skippedUnreadableSpace: 0, skippedUnreadableText: 0, ...extra,
  };
}

/**
 * Write hand-over messages unchanged into `outDir` with an `index.json` SHA-256 manifest.
 * Never overwrites existing files; edited messages are saved beside prior versions as `-v2`, etc.
 */
export function recordMessages(messages, outDir, _opts = {}) {
  if (!Array.isArray(messages)) return summary("could not read");
  if (messages.length === 0) return summary("nothing found");

  mkdirSync(outDir, { recursive: true });
  let index;
  try {
    index = readIndex(outDir);
  } catch {
    return summary("could not read");
  }

  let written = 0, unchanged = 0, withheldCount = 0;
  let skippedPrivate = 0, skippedDm = 0, skippedUnreadableSpace = 0, skippedUnreadableText = 0;
  let indexDirty = false;

  for (const [idx, msg] of messages.entries()) {
    const cls = classifySpace(msg);
    if (cls === "private") { skippedPrivate += 1; continue; }
    if (cls === "dm") { skippedDm += 1; continue; }
    if (cls === "unreadable-space") { skippedUnreadableSpace += 1; continue; }

    const id = String(msg.id ?? msg.number ?? idx + 1).trim();
    const text = textOf(msg);
    if (text === null) { skippedUnreadableText += 1; continue; } // no words read is not an empty hand-over
    const hash = sha256(text);
    const date = msg.date ?? msg.postedAt;

    const priorForId = index.entries.filter((e) => e.id === id);
    if (priorForId.some((e) => e.sha256 === hash)) { unchanged += 1; continue; }

    const secretKind = findSecretKind(text);
    if (secretKind) {
      withheldCount += 1;
      if (!index.withheld.some((w) => w.id === id && w.sha256 === hash)) {
        index.withheld.push({ id, date: safeDate(date), withheld: true, secretKind, sha256: hash });
        indexDirty = true;
      }
      continue;
    }

    // Pick the first version number whose file does not exist yet: never overwrite.
    let version = priorForId.length + 1;
    let fileName = safeFileName(date, msg.number ?? id, msg.title ?? `msg-${id}`, version);
    let fullPath = ensureInside(outDir, fileName);
    while (existsSync(fullPath)) {
      if (sha256(readFileSync(fullPath, "utf8")) === hash) break;
      version += 1;
      fileName = safeFileName(date, msg.number ?? id, msg.title ?? `msg-${id}`, version);
      fullPath = ensureInside(outDir, fileName);
    }
    if (existsSync(fullPath)) {
      // Same text already on disk but missing from the index: record it, write nothing.
      unchanged += 1;
    } else {
      writeFileSync(fullPath, text, "utf8");
      written += 1;
    }
    index.entries.push({ id, version, file: fileName, sha256: hash, date: safeDate(date) });
    indexDirty = true;
  }

  index.skipped = { private: skippedPrivate, dm: skippedDm, unreadableSpace: skippedUnreadableSpace, unreadableText: skippedUnreadableText };
  if (indexDirty || !existsSync(join(outDir, INDEX_FILE))) {
    writeFileSync(join(outDir, INDEX_FILE), JSON.stringify(index, null, 2) + "\n", "utf8");
  }
  return { status: "ok", written, unchanged, withheld: withheldCount, skippedPrivate, skippedDm, skippedUnreadableSpace, skippedUnreadableText };
}

function emptyCheck(status) {
  return {
    ok: false, status, missing: [], changed: [], extra: [], matching: [],
    counts: { expected: 0, onDisk: 0, matching: 0, missing: 0, changed: 0, extra: 0 },
  };
}

/** Verify archived hand-overs against expected `messages`. Exits 1 via CLI when counts differ. */
export function check(outDir, messages) {
  if (!existsSync(outDir)) return emptyCheck("not on record");
  if (!Array.isArray(messages)) return emptyCheck("could not read");
  let index;
  try {
    index = readIndex(outDir);
  } catch {
    return emptyCheck("could not read");
  }

  const diskFiles = readdirSync(outDir).filter((f) => f !== INDEX_FILE && f.endsWith(".md"));
  const indexedFiles = new Set(index.entries.map((e) => e.file));
  const missing = [], changed = [], matching = [];
  const extra = diskFiles.filter((f) => !indexedFiles.has(f));

  for (const entry of index.entries) {
    const full = join(outDir, String(entry.file));
    if (!existsSync(full)) { missing.push(entry.file); continue; }
    if (sha256(readFileSync(full, "utf8")) !== entry.sha256) changed.push(entry.file);
    else matching.push(entry.file);
  }

  // One expected file per eligible message id (latest text).
  const eligible = messages.filter((m) => {
    if (classifySpace(m) !== "ok") return false;
    const text = textOf(m);
    return text !== null && !findSecretKind(text);
  });
  const eligibleCount = eligible.length;
  // Each hand-over needs its own copy, word for word. Counting files is not enough: an edited one has two and would cover for a lost one.
  const good = new Set(matching);
  const copied = new Set(index.entries.filter((e) => good.has(e.file)).map((e) => `${e.id}\n${e.sha256}`));
  const notCopied = [...messages.entries()].filter(([, m]) => eligible.includes(m)).filter(([i, m]) => !copied.has(`${String(m.id ?? m.number ?? i + 1).trim()}\n${sha256(textOf(m))}`)).map(([i, m]) => String(m.id ?? m.number ?? i + 1).trim());

  const ok = missing.length === 0 && changed.length === 0 && extra.length === 0 && notCopied.length === 0;
  return {
    ok,
    status: ok ? "ok" : "mismatch",
    missing, changed, extra, matching, notCopied,
    counts: {
      expected: eligibleCount,
      notCopied: notCopied.length,
      onDisk: diskFiles.length,
      matching: matching.length,
      missing: missing.length,
      changed: changed.length,
      extra: extra.length,
    },
  };
}

function main() {
  const argv = process.argv.slice(2);
  let outDir = null;
  let doCheck = false;
  let inputFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") outDir = argv[++i] ?? null;
    else if (argv[i] === "--check") doCheck = true;
    else if (!inputFile) inputFile = argv[i];
  }
  if (!inputFile || !outDir) {
    console.error("usage: node scripts/room-record.mjs <messages.json> --out <folder> [--check]");
    process.exitCode = 1;
    return;
  }
  let messages;
  try {
    const parsed = JSON.parse(readFileSync(inputFile, "utf8"));
    messages = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.messages) ? parsed.messages : null;
  } catch {
    console.error("could not read messages file");
    process.exitCode = 1;
    return;
  }
  const result = doCheck ? check(outDir, messages) : recordMessages(messages, outDir);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if ((doCheck && !result.ok) || result.status === "could not read") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
