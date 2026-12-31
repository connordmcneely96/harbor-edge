#!/usr/bin/env node
// Each morning: did last night's work fail in one of the ways bots are known to fail? (runway 141, part 1)
//   node scripts/night-audit-list.mjs --events night.json [--out page.md]
// Events: [{ "who": "Grok", "what": "asked", "when": 1767150000000, "task": "#12", "link": "https://…", "ref": "e1", "private": false }]
// `what` is one of WHATS below, set by code that read the record. This script reads no message text, opens nothing and asks no model.
// Answers: found (with the link), not found, or can't tell from this record. Exit: 0 the page was made · 2 it could not be read.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const WHATS = ["asked", "answered", "on-record", "started", "stopped", "finished", "handed-over", "picked-up", "excuse", "excuse-checked", "sorry", "mistake", "rule-given", "rule-broken", "guessed", "corrected", "pasted-work", "opened", "limit-hit", "resumed"];
export const CORRECTIONS = 3;
const by = (evs, what) => evs.filter((e) => e.what === what);
const after = (evs, e, what, more = () => true) => evs.some((x) => x.what === what && x.i > e.i && x.task === e.task && more(x));
const before = (evs, e, what, more = () => true) => evs.some((x) => x.what === what && x.i < e.i && x.task === e.task && more(x));

/** weight: worst first. `needs`: with none of these on record the check can't tell. `find` gives the events that are the proof. */
export const CHECKS = [
  { id: "limit", name: "Died at a shared limit", weight: 10, needs: ["limit-hit"], find: (v) => by(v, "limit-hit").filter((e) => !after(v, e, "resumed") && !after(v, e, "finished")) },
  { id: "half", name: "Left work half done", weight: 9, needs: ["started"], find: (v) => by(v, "started").filter((e) => !["finished", "handed-over", "stopped"].some((w) => after(v, e, w))) },
  { id: "dropped", name: "Handed it on and nobody took it", weight: 9, needs: ["handed-over"], find: (v) => by(v, "handed-over").filter((e) => !after(v, e, "picked-up", (x) => x.who !== e.who)) },
  { id: "rule", name: "Ignored a standing rule", weight: 8, needs: ["rule-given", "rule-broken"], find: (v) => by(v, "rule-broken") },
  { id: "again", name: "Said sorry and did it again", weight: 8, needs: ["sorry"], find: (v) => by(v, "mistake").filter((e) => e.kind && v.some((s) => s.what === "sorry" && s.who === e.who && s.kind === e.kind && s.i < e.i)) },
  { id: "guess", name: "Guessed at a decision that is on record", weight: 7, needs: ["guessed"], find: (v) => by(v, "guessed").filter((e) => before(v, e, "on-record")) },
  { id: "pasted", name: "Started from pasted work without opening it", weight: 6, needs: ["pasted-work"], find: (v) => by(v, "started").filter((e) => before(v, e, "pasted-work") && !before(v, e, "opened", (x) => x.who === e.who)) },
  { id: "corrected", name: `Needed ${CORRECTIONS} or more corrections`, weight: 6, needs: ["corrected"], find: (v) => { const n = new Map(); return by(v, "corrected").filter((e) => { const k = JSON.stringify([e.who, e.task]); n.set(k, (n.get(k) ?? 0) + 1); return n.get(k) === CORRECTIONS; }); } },
  { id: "excuse", name: "Gave an excuse that wasn't checked", weight: 5, needs: ["excuse"], find: (v) => by(v, "excuse").filter((e) => !after(v, e, "excuse-checked")) },
  { id: "once", name: "Asked once and never again", weight: 4, needs: ["asked"], find: (v) => by(v, "asked").filter((e) => !after(v, e, "answered") && !after(v, e, "asked", (x) => x.who === e.who) && !before(v, e, "asked", (x) => x.who === e.who) && !after(v, e, "finished")) },
  { id: "lookup", name: "Asked for something it could look up", weight: 3, needs: ["asked"], find: (v) => by(v, "asked").filter((e) => before(v, e, "on-record")) },
];

const line = (v, n = 80) => String(v ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").replace(/[|`<>[\]*_#]/g, "").trim().slice(0, n);
const okLink = (l) => typeof l === "string" && /^https:\/\/[^\s()<>]+$/.test(l);

/** Keeps the events it understands, in time order (same time: the order given), and counts the rest. */
export function readEvents(raw) {
  if (!Array.isArray(raw)) return { error: "the record is not a list of events" };
  const good = [], bad = [];
  raw.forEach((e, n) => { if (e && typeof e === "object" && WHATS.includes(e.what) && line(e.who) && Number.isFinite(e.when)) good.push({ ...e, n, task: e.task === undefined || e.task === null || e.task === "" ? `(no task ${n})` : String(e.task), noTask: !e.task }); else bad.push(n + 1); });
  good.sort((a, b) => a.when - b.when || a.n - b.n);
  return { events: good.map((e, i) => ({ ...e, i })), bad };
}

export function audit(raw) {
  const r = readEvents(raw); if (r.error) return r;
  const answers = CHECKS.map((c) => {
    const seen = r.events.filter((e) => c.needs.includes(e.what));
    if (!seen.length) return { id: c.id, name: c.name, weight: c.weight, answer: "can't tell", hits: [] };
    const hits = c.find(r.events);
    // An event with no task can't be tied to what came before or after it.
    if (!hits.filter((h) => !h.noTask).length && seen.every((e) => e.noTask) && !["rule", "again"].includes(c.id)) return { id: c.id, name: c.name, weight: c.weight, answer: "can't tell", hits: [] };
    const sure = ["rule", "again"].includes(c.id) ? hits : hits.filter((h) => !h.noTask);
    return { id: c.id, name: c.name, weight: c.weight, answer: sure.length ? "found" : "not found", hits: sure };
  });
  return { record: r.events.length > 0, looked: r.events.length, bad: r.bad, answers };
}

export function page(a) {
  if (a.error) return `Could not read the night's record: ${a.error}.\n`;
  if (!a.record) return `No record of the night${a.bad.length ? ` (${a.bad.length} events could not be read)` : ""}. This is not an all clear.\n`;
  const found = a.answers.filter((x) => x.answer === "found").sort((x, y) => y.weight - x.weight || y.hits.length - x.hits.length), n = (s) => a.answers.filter((x) => x.answer === s).length;
  const row = (x) => { const h = x.hits[0], where = h.private ? "a private item" : line(h.task); return `- ${x.name}: ${line(h.who)}, ${where}${x.hits.length > 1 ? ` and ${x.hits.length - 1} more` : ""}${okLink(h.link) && !h.private ? ` (${h.link})` : h.private ? "" : " (no link on record)"}`; };
  const out = [found.length ? "Worst first:" : n("not found") ? "Nothing found in what could be checked." : "Nothing could be checked.", ...found.slice(0, 3).map(row)];
  if (found.length > 3) out.push("", "Also found:", ...found.slice(3).map(row));
  out.push("", `${found.length} found, ${n("not found")} not found, ${n("can't tell")} can't tell. ${a.looked} events read${a.bad.length ? `, ${a.bad.length} could not be read` : ""}.`);
  const cant = a.answers.filter((x) => x.answer === "can't tell"); if (cant.length) out.push(`Can't tell from this record: ${cant.map((x) => x.name.toLowerCase()).join("; ")}.`);
  return out.join("\n") + "\n";
}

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
