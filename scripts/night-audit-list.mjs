#!/usr/bin/env node
// Each morning: did last night's work fail in one of the ways bots are known to fail? (runway 141, part 1)
//   node scripts/night-audit-list.mjs --events night.json [--out page.md]
// Events: [{ "who": "Grok", "what": "asked", "when": 1767150000000, "task": "#12", "link": "https://…", "ref": "e1", "private": false }]
// `what` is one of WHATS below, set by code that read the record. This script reads no message text, opens nothing and asks no model.
// Answers: found (with the link), not found, or can't tell from this record. Exit: 0 the page was made · 2 it could not be read.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { audit, CHECKS, CORRECTIONS, page, readEvents, WHATS } from "../src/night-audit.ts"; // the one copy of the checks
export { audit, CHECKS, CORRECTIONS, page, readEvents, WHATS };

export function main(argv, log = console) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) { const k = argv[i].replace(/^--/, ""); if (!["events", "out"].includes(k) || !argv[i + 1]) { log.error(`Don't know ${argv[i]}, or it has no value.`); return 2; } opt[k] = argv[i + 1]; }
  if (!opt.events) { log.error("Give --events <file>."); return 2; }
  let raw; try { raw = JSON.parse(readFileSync(opt.events, "utf8")); } catch (e) { log.error(`Could not read the night's record: ${e.code === "ENOENT" ? "the file isn't there" : "it isn't valid JSON"}.`); return 2; }
  const a = audit(raw), text = page(a);
  if (opt.out) writeFileSync(opt.out, text); else log.log(text);
  return a.error ? 2 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
