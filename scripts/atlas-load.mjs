#!/usr/bin/env node
// Check and prepare the Atlas for loading (runway 56, part 1, #495).
// Pure local code: no network, no model, loads nothing. Reuses parseAtlas from src/atlas.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseAtlas } from "../src/atlas.ts";

export const MAX_CHUNK_ROWS = 100;

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "mc_cid", "mc_eid", "ref", "ref_src", "si", "feature", "igshid",
]);

/** RFC 4180 CSV parser preserving quoted commas, escaped quotes, and embedded line breaks. */
export function parseCsv(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error("could not read CSV: unclosed quote");
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ""));
}

/** Canonicalize links: strip tracking params and unify x.com / youtube.com forms. */
export function normalizeLink(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  let url;
  try {
    url = new URL(s);
  } catch {
    return s;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "twitter.com" || host === "mobile.twitter.com" || host === "x.com") {
    url.hostname = "x.com";
    url.protocol = "https:";
    url.searchParams.delete("s");
    url.searchParams.delete("t");
  } else if (host === "youtu.be") {
    const id = url.pathname.replace(/^\/+/, "").split("/")[0];
    if (id) return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  } else if (host === "youtube.com" || host === "m.youtube.com") {
    const v = url.searchParams.get("v");
    if (v && url.pathname === "/watch") {
      return `https://www.youtube.com/watch?v=${encodeURIComponent(v)}`;
    }
    url.hostname = "www.youtube.com";
    url.protocol = "https:";
  }
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith("utm_") || TRACKING_PARAMS.has(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }
  url.hash = "";
  const out = url.toString();
  return out.endsWith("/") && url.pathname !== "/" ? out.slice(0, -1) : out;
}

function isReadableSection(section) {
  if (typeof section !== "string") return false;
  const s = section.trim();
  if (!s) return false;
  if (/^[\s?*\-—–]+$/.test(s)) return false;
  if (/^(?:unknown|unreadable|tbd|\?+)$/i.test(s)) return false;
  return true;
}

/**
 * Prepare Atlas rows for loading without touching any external system.
 * Returns `{ status, ok, chunks, report }` where counts always reconcile or `ok` is false.
 */
export function prepareAtlas(input) {
  const table = parseAtlas(input);
  if (table.counts.input === 0) {
    return {
      status: "nothing found",
      ok: false,
      chunks: [],
      report: {
        status: "nothing found",
        input: 0,
        written: 0,
        excludedHeld: 0,
        excludedCareList: 0,
        duplicate: 0,
        unreadable: table.counts.unreadable,
        badSection: 0,
        byPhase: {},
        duplicates: [],
        problems: [...table.problems, "file has no data rows"],
      },
    };
  }

  // If a link is Held or Care List in ANY row, exclude it everywhere.
  const heldKeys = new Set();
  const careKeys = new Set();
  for (const r of table.rows) {
    const k = normalizeLink(r.link);
    if (r.held) heldKeys.add(k);
    if (r.careList) careKeys.add(k);
  }

  const seenByLink = new Map();
  const prepared = [];
  const duplicates = [];
  const byPhase = {};
  let excludedHeld = 0;
  let excludedCareList = 0;
  let duplicate = 0;
  let badSection = 0;

  for (const r of table.rows) {
    const normLink = normalizeLink(r.link);
    if (r.held || heldKeys.has(normLink)) {
      excludedHeld += 1;
      continue;
    }
    if (r.careList || careKeys.has(normLink)) {
      excludedCareList += 1;
      continue;
    }
    if (!isReadableSection(r.section)) {
      badSection += 1;
      continue;
    }
    if (seenByLink.has(normLink)) {
      duplicate += 1;
      duplicates.push({ link: normLink, keptId: seenByLink.get(normLink), droppedId: r.id });
      continue;
    }
    seenByLink.set(normLink, r.id);
    prepared.push({
      id: r.id,
      title: r.title,
      link: normLink,
      phase: r.phase,
      section: r.section.trim(),
      // Part 2 fix: the licence word was dropped here, so a sprint's links could not show it. The flags are
      // always false for a row that gets this far; the door checks them again and refuses a row that does not say.
      licence: r.licence,
      held: false,
      careList: false,
    });
    byPhase[r.phase] = (byPhase[r.phase] ?? 0) + 1;
  }

  const chunks = [];
  for (let i = 0; i < prepared.length; i += MAX_CHUNK_ROWS) {
    chunks.push(prepared.slice(i, i + MAX_CHUNK_ROWS));
  }

  const totalAccounted =
    prepared.length + excludedHeld + excludedCareList + duplicate + table.counts.unreadable + badSection;
  const countsMatch = totalAccounted === table.counts.input;
  // A list where nothing could be written (a missing column makes every row unreadable) is a failure, not a small success.
  const status = !countsMatch ? "count mismatch" : prepared.length === 0 ? "nothing written" : "ok";

  return {
    status,
    ok: status === "ok",
    chunks,
    // Links of Held and care-list rows: sent so the door also removes a copy an earlier load stored.
    withdraw: [...new Set([...heldKeys, ...careKeys])],
    report: {
      status,
      input: table.counts.input,
      written: prepared.length,
      excludedHeld,
      excludedCareList,
      duplicate,
      unreadable: table.counts.unreadable,
      badSection,
      byPhase,
      duplicates,
      problems: table.problems,
    },
  };
}

/**
 * Sends chunks to Harbor's one Atlas route (runway 56, part 2). Idempotent: a stop halfway and a second run end with the
 * same table. The key comes from the environment, never an argument, and is never printed.
 * Returns { ok, door, failed } where door counts add up or ok is false.
 */
export async function sendChunks(chunks, withdraw, { url, key, fetchImpl = fetch, timeoutMs = 30000 }) {
  const door = { received: 0, taken: 0, replaced: 0, refused: 0, unreadable: 0, same: 0, withdrawn: 0 };
  if (!key) return { ok: false, door, failed: "no key: set HARBOR_INTERNAL_KEY" };
  let target;
  try { target = new URL(url); } catch { return { ok: false, door, failed: "the address is not a web address" }; }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
  if (target.protocol !== "https:" && !(local && target.protocol === "http:")) return { ok: false, door, failed: "the address must be https" };
  if (target.username || target.password || target.search) return { ok: false, door, failed: "no key or login in the address" };
  const parts = chunks.length ? chunks : [];
  for (let i = 0; i < parts.length; i++) {
    const body = { rows: parts[i], ...(i === 0 && withdraw?.length ? { withdraw } : {}) };
    let res, data;
    try {
      res = await fetchImpl(target, { method: "POST", redirect: "error", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 401) return { ok: false, door, failed: "the key was refused (401)" };
      data = await res.json();
    } catch {
      return { ok: false, door, failed: `chunk ${i + 1} of ${parts.length}: no answer (not on record). Run it again; the same rows change nothing` };
    }
    const c = data?.counts;
    const sum = c && c.taken + c.refused + c.unreadable + c.same;
    if (!res.ok || !data?.ok || !c || sum !== parts[i].length || c.received !== parts[i].length) return { ok: false, door, failed: `chunk ${i + 1} of ${parts.length}: HTTP ${res.status}, ${String(data?.error ?? "counts do not add up").slice(0, 120)}` };
    for (const k of Object.keys(door)) door[k] += Number(c[k] ?? 0);
  }
  return { ok: true, door, failed: null };
}

function readInputFile(filePath) {
  if (!existsSync(filePath)) return { ok: false, reason: "nothing found" };
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return { ok: false, reason: "could not read" };
  }
  if (!raw.trim()) return { ok: false, reason: "file is empty" };
  const ext = extname(filePath).toLowerCase();
  if (ext === ".json") {
    try {
      return { ok: true, data: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: "could not read JSON" };
    }
  }
  if (ext === ".csv") {
    try {
      return { ok: true, data: parseCsv(raw) };
    } catch (err) {
      return { ok: false, reason: String(err?.message || "could not read CSV") };
    }
  }
  return { ok: true, data: raw };
}

async function main() {
  const argv = process.argv.slice(2);
  let inputFile = null;
  let outDir = null;
  let sendTo = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--send") sendTo = argv[++i] ?? null;
    else if (argv[i] === "--out") outDir = argv[++i] ?? null;
    else if (!inputFile) inputFile = argv[i];
  }
  if (!inputFile || !outDir) {
    console.error("usage: node scripts/atlas-load.mjs <atlas .csv or .json> --out <folder> [--send https://<apex>/_intake/atlas]   (key in HARBOR_INTERNAL_KEY)");
    process.exitCode = 1;
    return;
  }
  const loaded = readInputFile(inputFile);
  if (!loaded.ok) {
    console.error(loaded.reason);
    process.exitCode = 1;
    return;
  }
  const result = prepareAtlas(loaded.data);
  if (!result.ok) {
    console.error(JSON.stringify(result.report, null, 2));
    process.exitCode = 1;
    return;
  }
  mkdirSync(outDir, { recursive: true });
  // Load files of an earlier run go first: a link held since then would still be in one of them.
  for (const f of readdirSync(outDir)) if (/^chunk-\d{3,}\.json$/.test(f)) rmSync(join(outDir, f));
  result.chunks.forEach((chunk, idx) => {
    const name = `chunk-${String(idx + 1).padStart(3, "0")}.json`;
    writeFileSync(join(outDir, name), JSON.stringify(chunk, null, 2) + "\n", "utf8");
  });
  writeFileSync(join(outDir, "report.json"), JSON.stringify(result.report, null, 2) + "\n", "utf8");
  process.stdout.write(JSON.stringify(result.report, null, 2) + "\n");
  if (sendTo) {
    const sent = await sendChunks(result.chunks, result.withdraw, { url: sendTo, key: process.env.HARBOR_INTERNAL_KEY });
    process.stdout.write(JSON.stringify({ sent: sent.ok, door: sent.door, failed: sent.failed }, null, 2) + "\n");
    if (!sent.ok) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(String(e?.message || e)); process.exitCode = 1; });
}
