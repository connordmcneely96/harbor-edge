#!/usr/bin/env node
// Play an old event again on this computer (runway 164, part 1, #421).
// Refuses any non-local address (including redirects). Always scrubs on --save.
// Never prints REPLAY_SECRET.
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SENSITIVE_KEY = /(?:^|[_-])(api[_-]?key|access[_-]?key|private[_-]?key|secret|token|signature|sig|x-hub-signature(?:-256)?|password|passwd|authorization|auth|cookie|set-cookie|email|e-mail)(?:$|[_-])/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const VALUE_SECRET_RES = [
  /bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/gi,
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk|xai|rbk|crsr|xox[abeprs]|glpat|whsec)[_-][A-Za-z0-9_-]{8,}/gi,
  /AIza[A-Za-z0-9_-]{20,}/g,
  /(?:AKIA|ASIA)[A-Z0-9]{12,}/g,
  /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]+)?/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];
const REMOVED = "[removed]";

/** True only when `raw` is an http/https URL targeting this computer with no embedded credentials. */
export function isLocalUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  return LOCAL_HOSTS.has(u.hostname.toLowerCase());
}

function cleanLabel(v, fallback = "not on record") {
  if (typeof v !== "string") return fallback;
  const s = v
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮]/g, "")
    .replace(/[^\w .:-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function scrubString(value) {
  let out = value;
  let removed = 0;
  for (const re of VALUE_SECRET_RES) {
    re.lastIndex = 0;
    out = out.replace(re, () => {
      removed++;
      return REMOVED;
    });
  }
  EMAIL_RE.lastIndex = 0;
  out = out.replace(EMAIL_RE, () => {
    removed++;
    return REMOVED;
  });
  return { value: out, removed };
}

/**
 * Recursively remove keys, tokens, signatures, email addresses, and cookies from an event object.
 * Returns `{ event, removed }`. Does not mutate the input.
 */
const isSensitive = (k) => SENSITIVE_KEY.test(k.replace(/([a-z0-9])([A-Z])/g, "$1_$2")); // accessToken reads as access_Token

export function scrub(event) {
  let removed = 0;
  const seen = new WeakSet();
  function walk(val, keyName) {
    if (keyName && isSensitive(keyName)) {
      removed++;
      return REMOVED;
    }
    if (typeof val === "string") {
      const r = scrubString(val);
      removed += r.removed;
      return r.value;
    }
    if (val === null || typeof val !== "object") return val;
    if (seen.has(val)) return "[circular]";
    seen.add(val);
    if (Array.isArray(val)) return val.map((item) => walk(item, ""));
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (isSensitive(k)) {
        removed++;
        out[k] = REMOVED;
      } else {
        out[k] = walk(v, k);
      }
    }
    return out;
  }
  return { event: walk(event, ""), removed };
}

/** HMAC-SHA256 signature header value for a raw body string. */
export function signBody(bodyText, secret) {
  if (typeof secret !== "string" || !secret.trim()) {
    throw new Error("REPLAY_SECRET is empty; refusing to sign");
  }
  return "sha256=" + createHmac("sha256", secret).update(bodyText, "utf8").digest("hex");
}

/** Save an event file after scrubbing. */
export function saveEvent(filePath, event) {
  const { event: clean, removed } = scrub(event);
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(clean, null, 2) + "\n", "utf8");
  return { path: abs, removed };
}

const pick = (o, keys) => {
  for (const k of keys) if (typeof o?.[k] === "string") return o[k];
  return "";
};

/** List saved `.json` events in a folder with kind, time, and size. */
export function listEvents(folder) {
  if (typeof folder !== "string" || !folder.trim()) {
    return { status: "could not read", items: [], reason: "folder path is empty" };
  }
  if (!existsSync(folder)) {
    return { status: "nothing found", items: [], reason: "folder does not exist" };
  }
  let names;
  try {
    names = readdirSync(folder).filter((n) => n.endsWith(".json")).sort();
  } catch (err) {
    return { status: "could not read", items: [], reason: String(err?.message || err) };
  }
  if (names.length === 0) {
    return { status: "nothing found", items: [], reason: "no json events in folder" };
  }
  const items = [];
  for (const name of names) {
    const full = join(folder, name);
    try {
      const st = statSync(full);
      const parsed = JSON.parse(readFileSync(full, "utf8"));
      items.push({
        file: name,
        kind: cleanLabel(pick(parsed, ["kind", "event", "action"])),
        time: cleanLabel(pick(parsed, ["time", "timestamp", "at"])),
        sizeBytes: st.size,
        status: "ok",
      });
    } catch {
      items.push({ file: name, kind: "could not read", time: "could not read", sizeBytes: null, status: "could not read" });
    }
  }
  return { status: "ok", items };
}

/**
 * Send one saved event to a local URL, signed with REPLAY_SECRET.
 * Never follows redirects and refuses any non-local target or redirect destination.
 */
export async function replayEvent({ event, to, secret, fetchImpl = fetch }) {
  if (typeof secret !== "string" || !secret.trim()) {
    return { ok: false, refused: "REPLAY_SECRET is empty; refusing to send", status: null, preview: "" };
  }
  if (!isLocalUrl(to)) {
    return { ok: false, refused: "refused: target must be localhost, 127.0.0.1, or ::1", status: null, preview: "" };
  }
  let bodyText;
  try {
    bodyText = JSON.stringify(event);
    if (bodyText === undefined) throw new Error("not serializable");
  } catch {
    return { ok: false, refused: "could not read event body", status: null, preview: "" };
  }
  const sig = signBody(bodyText, secret);
  const res = await fetchImpl(to, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json", "x-hub-signature-256": sig },
    body: bodyText,
  });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers?.get?.("location") || "";
    let resolved = "";
    if (loc) {
      try {
        resolved = new URL(loc, to).href;
      } catch {
        resolved = loc;
      }
    }
    if (!isLocalUrl(resolved)) {
      return { ok: false, refused: "refused: redirect to a non-local address was not followed", status: res.status, preview: "" };
    }
    return { ok: false, refused: "redirect not followed", status: res.status, preview: "" };
  }
  let text = "";
  try {
    text = await res.text();
  } catch {
    text = "";
  }
  return { ok: res.ok, status: res.status, preview: text.slice(0, 300) };
}

function parseArgs(argv) {
  const args = { file: null, to: null, list: null, save: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--to") args.to = argv[++i] ?? null;
    else if (a === "--list") args.list = argv[++i] ?? null;
    else if (a === "--save") args.save = argv[++i] ?? null;
    else if (!args.file) args.file = a;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    const listed = listEvents(args.list);
    if (listed.status !== "ok") {
      console.log(listed.status + ": " + listed.reason);
      process.exitCode = listed.status === "nothing found" ? 0 : 1;
      return;
    }
    for (const item of listed.items) {
      console.log(`${item.file} | kind=${item.kind} | time=${item.time} | size=${item.sizeBytes ?? "not on record"}`);
    }
    return;
  }
  if (!args.file) {
    console.error("usage: node scripts/replay-event.mjs <event.json> --to http://localhost:<port>/<path> | --list <folder> | --save <out.json>");
    process.exitCode = 1;
    return;
  }
  let event;
  try {
    event = JSON.parse(readFileSync(args.file, "utf8"));
  } catch {
    console.error("could not read event file");
    process.exitCode = 1;
    return;
  }
  if (args.save) {
    const saved = saveEvent(args.save, event);
    console.log(`saved ${saved.path} (removed ${saved.removed} sensitive item${saved.removed === 1 ? "" : "s"})`);
    return;
  }
  if (!args.to) {
    console.error("missing --to http://localhost:<port>/<path>");
    process.exitCode = 1;
    return;
  }
  const secret = process.env.REPLAY_SECRET || "";
  const result = await replayEvent({ event, to: args.to, secret });
  if (result.refused) {
    console.error(result.refused);
    process.exitCode = 1;
    return;
  }
  console.log(`status=${result.status}`);
  console.log(result.preview);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
