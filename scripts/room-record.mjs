#!/usr/bin/env node
// The nightly copy of the hand-overs (runway 68, part 1, #496).
// Pure local code: no network, no model. Never overwrites an existing hand-over file.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const INDEX_FILE = "index.json";

const SECRET_RULES = [
  { kind: "github-token", re: /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/ },
  { kind: "aws-key", re: /(?:AKIA|ASIA)[A-Z0-9]{12,}/ },
  { kind: "google-key", re: /AIza[A-Za-z0-9_-]{20,}/ },
  { kind: "slack-token", re: /xox[abeprs]-[A-Za-z0-9-]{8,}/ },
  { kind: "jwt", re: /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/ },
  { kind: "bearer-token", re: /\bBearer\s+[A-Za-z0-9._~+\/-]{16,}=*/i },
  { kind: "api-key", re: /(?:sk|pk|rk|xai|rbk|crsr|glpat|whsec)[_-][A-Za-z0-9_-]{8,}/ },
];

export function sha256(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

/** Return only the kind of secret detected, never the secret itself. */
export function findSecretKind(text) {
  const s = String(text ?? "");
  for (const rule of SECRET_RULES) {
    if (rule.re.test(s)) return rule.kind;
  }
  return null;
}

function cleanSlug(raw, maxLen = 40) {
  const s = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/\.\./g, "-")
    .replace(/[\/\\]+/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, maxLen);
  return s || "handover";
}

function safeDate(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  if (typeof raw === "string") {
    const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  }
  return "0000-00-00";
}

/** Produce a safe filename guaranteed to contain no path traversal segments. */
export function safeFileName(date, number, title, version = 1) {
  const d = safeDate(date);
  const num = cleanSlug(String(number ?? "0"), 20).replace(/-/g, "");
  const slug = cleanSlug(title, 40);
  const verSuffix = version > 1 ? `-v${version}` : "";
  return `${d}-${num || "0"}-${slug}${verSuffix}.md`;
}

function ensureInside(outDir, fileName) {
  const root = resolve(outDir);
  const full = resolve(root, fileName);
  const rel = relative(root, full);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) {
    throw new Error("unsafe output filename rejected");
  }
  return full;
}

/** Classify whether a message may be archived. */
export function classifySpace(msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return "unreadable-space";
  if (msg.dm === true || msg.isDm === true || msg.kind === "dm" || msg.spaceType === "dm") return "dm";
  if (
    msg.private === true || msg.isPrivate === true || msg.spacePrivate === true ||
    msg.visibility === "private" || msg.spaceVisibility === "private"
  ) return "private";
  const spaceName = typeof msg.space === "string" ? msg.space.trim()
    : typeof msg.spaceId === "string" ? msg.spaceId.trim() : "";
  if (!spaceName) return "unreadable-space";
  if (msg.visibility && msg.visibility !== "open" && msg.visibility !== "public" && msg.visibility !== "shared") {
    return "unreadable-space";
  }
  return "ok";
}

function emptySkipped() {
  return { private: 0, dm: 0, unreadableSpace: 0 };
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
    skippedPrivate: 0, skippedDm: 0, skippedUnreadableSpace: 0, ...extra,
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
  let skippedPrivate = 0, skippedDm = 0, skippedUnreadableSpace = 0;
  let indexDirty = false;

  for (const [idx, msg] of messages.entries()) {
    const cls = classifySpace(msg);
    if (cls === "private") { skippedPrivate += 1; continue; }
    if (cls === "dm") { skippedDm += 1; continue; }
    if (cls === "unreadable-space") { skippedUnreadableSpace += 1; continue; }

    const id = String(msg.id ?? msg.number ?? idx + 1).trim();
    const text = typeof msg.text === "string" ? msg.text : typeof msg.body === "string" ? msg.body : "";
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

  index.skipped = { private: skippedPrivate, dm: skippedDm, unreadableSpace: skippedUnreadableSpace };
  if (indexDirty || !existsSync(join(outDir, INDEX_FILE))) {
    writeFileSync(join(outDir, INDEX_FILE), JSON.stringify(index, null, 2) + "\n", "utf8");
  }
  return { status: "ok", written, unchanged, withheld: withheldCount, skippedPrivate, skippedDm, skippedUnreadableSpace };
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
    const text = typeof m.text === "string" ? m.text : typeof m.body === "string" ? m.body : "";
    return !findSecretKind(text);
  });
  const eligibleCount = eligible.length;

  const ok = missing.length === 0 && changed.length === 0 && extra.length === 0 && matching.length >= eligibleCount;
  return {
    ok,
    status: ok ? "ok" : "mismatch",
    missing, changed, extra, matching,
    counts: {
      expected: eligibleCount,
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
