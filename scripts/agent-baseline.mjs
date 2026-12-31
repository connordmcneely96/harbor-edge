#!/usr/bin/env node
// Which known safety controls does Harbor meet, with the proof beside each? (runway 149, part 1)
//   node scripts/agent-baseline.mjs [--controls docs/agent-baseline.json] --answers answers.json [--root .] [--out page.md]
// Controls: docs/agent-baseline.json (numbers from Agent Baseline, names in our words, licence in the file).
// Answers: { "CON-03": { "state": "met", "proof": "src/x.ts:12" or "https://…", "checkedAt": "2026-12-31", "note": "…" } }
// No network and no model: a link is shown, never opened, and the page says so.
// Exit: 0 the page was made (whatever it says) · 2 it could not be made.
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const OLD_DAYS = 90;
export const STATES = ["not met", "not checked", "met", "doesn't apply"];
const DAY = 86_400_000;
const line = (v, n = 200) => String(v ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").replace(/[|`<>[\]]/g, "").trim().slice(0, n);

/** Names what is wrong with a controls file. An empty one is an error, never a clean page. */
export function readControls(raw) {
  const list = raw?.controls;
  if (!Array.isArray(list)) return { error: "the controls file has no list of controls" };
  if (!list.length) return { error: "the controls file is empty" };
  const seen = new Set(), twice = new Set();
  for (const c of list) {
    if (!c || !line(c.id) || !line(c.name) || !line(c.outcome)) return { error: `a control has no number, name or outcome: ${line(JSON.stringify(c), 80)}` };
    if (seen.has(c.id)) twice.add(c.id);
    seen.add(c.id);
  }
  if (twice.size) return { error: `listed twice: ${[...twice].map((x) => line(x)).join(", ")}` };
  const asked = (Array.isArray(raw.questions) ? raw.questions : []).flatMap((q) => q.outcomes ?? []);
  const lost = [...new Set(list.map((c) => c.outcome))].filter((o) => !asked.includes(o));
  if (lost.length) return { error: `no question covers: ${lost.map((x) => line(x)).join(", ")}` };
  return { controls: list, questions: raw.questions };
}

/** "src/x.ts:12" must be a real file inside the repo, with that line in it. "src/x.ts#function pay" must hold those words: it survives a line that moves. A link must be https. */
export function proofOk(proof, root, fs = { readFileSync, realpathSync, statSync }) {
  if (typeof proof !== "string" || !proof.trim()) return { ok: false, why: "no proof given" };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(proof)) {
    let u; try { u = new URL(proof); } catch { return { ok: false, why: "the link can't be read" }; }
    return u.protocol === "https:" && !u.username && !/\s/.test(proof) ? { ok: true, link: true } : { ok: false, why: "the link isn't a plain https link" };
  }
  const m = /^([^#]+?)(?::(\d+)|#(.+))?$/.exec(proof.trim()); if (!m) return { ok: false, why: "no proof given" };
  try {
    const top = fs.realpathSync(resolve(root)), file = fs.realpathSync(resolve(top, m[1]));
    if (file === top || !file.startsWith(top + sep)) return { ok: false, why: "the file is outside the repo" };
    if (!fs.statSync(file).isFile()) return { ok: false, why: "that is not a file" };
    if (m[2]) {
      const rows = fs.readFileSync(file, "utf8").replace(/\n$/, "").split("\n");
      if (Number(m[2]) < 1 || Number(m[2]) > rows.length) return { ok: false, why: `the file has no line ${m[2]}` };
      if (!rows[Number(m[2]) - 1].trim()) return { ok: false, why: `line ${m[2]} is empty` };
    }
    if (m[3] && !fs.readFileSync(file, "utf8").includes(m[3])) return { ok: false, why: `the file no longer holds "${line(m[3], 60)}"` };
    return { ok: true, link: false };
  } catch (e) { return { ok: false, why: e?.code === "ENOENT" ? "the file isn't there" : "the file could not be read" }; }
}

export function judge(controls, answers, root, now, fs) {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return { error: "the answers file can't be read" };
  if (!Number.isFinite(now)) return { error: "the time is not known" };
  const known = new Set(controls.map((c) => c.id)), strays = Object.keys(answers).filter((k) => !known.has(k));
  const rows = controls.map((c) => {
    const a = Object.hasOwn(answers, c.id) ? answers[c.id] : null, row = (state, why = "", extra = {}) => ({ id: c.id, name: c.name, outcome: c.outcome, state, why, ...extra });
    if (!a) return row("not checked", "nobody looked yet");
    if (!["met", "not met", "doesn't apply", "not checked"].includes(a.state)) return row("not checked", "the answer isn't one of the four");
    if (a.state === "not checked") return row("not checked", line(a.note) || "nobody looked yet");
    if (a.state === "not met") return row("not met", line(a.note) || "no reason given");
    if (a.state === "doesn't apply" && !line(a.note)) return row("not checked", "it says it doesn't apply, but not why");
    const at = /^\d{4}-\d{2}-\d{2}/.test(String(a.checkedAt)) ? Date.parse(a.checkedAt) : NaN;
    if (!Number.isFinite(at)) return row("not checked", "it doesn't say when it was checked");
    if (at > now + DAY) return row("not checked", "it is dated later than today");
    if (now - at > OLD_DAYS * DAY) return row("not checked", `last checked ${Math.floor((now - at) / DAY)} days ago`);
    if (a.state === "doesn't apply") return row(a.state, line(a.note));
    const p = proofOk(a.proof, root, fs);
    if (!p.ok) return row("not checked", `it says met, but ${p.why}`);
    // What calls it: each named place must be real too, or "met" is for code nothing runs.
    const by = Array.isArray(a.calledBy) ? a.calledBy : [];
    if (!by.length) return row("not checked", "it says met, but not what calls it");
    for (const c of by) { const q = proofOk(c, root, fs); if (!q.ok || q.link || !/:\d+$|#./.test(String(c))) return row("not checked", `it says met, but a caller is not a file and a place in it (${line(c, 60)})`); }
    return row("met", line(a.note, 400), { proof: line(a.proof), link: p.link, calledBy: by.map((c) => line(c, 80)) });
  });
  rows.sort((x, y) => STATES.indexOf(x.state) - STATES.indexOf(y.state));
  return { rows, strays };
}

export function page(res, questions, source = "") {
  const n = (rows, s) => rows.filter((r) => r.state === s).length, all = res.rows, links = all.filter((r) => r.link).length;
  const count = (rows) => STATES.map((s) => `${n(rows, s)} ${s}`).join(", ");
  const out = ["# Agent safety controls", "", `${all.length} controls: ${count(all)}.`, ""];
  for (const q of questions) out.push(`- **${line(q.ask)}** ${count(all.filter((r) => q.outcomes.includes(r.outcome)))}`);
  for (const s of STATES) {
    const rows = all.filter((r) => r.state === s); if (!rows.length) continue;
    out.push("", `## ${s[0].toUpperCase()}${s.slice(1)} (${rows.length})`, "", ...rows.map((r) => `- **${line(r.id)}** ${line(r.name)}${r.proof ? `. Proof: ${r.proof}` : ""}${r.calledBy ? `. Called by: ${r.calledBy.join(", ")}` : ""}${r.why ? `. ${r.why}` : ""}`));
  }
  if (links) out.push("", `${links} proof link${links > 1 ? "s were" : " was"} not opened by this script.`);
  if (res.strays.length) out.push("", `Answers for controls that aren't in the list: ${res.strays.map((x) => line(x, 40)).join(", ")}.`);
  if (source) out.push("", line(source, 600));
  return out.join("\n") + "\n";
}

export function main(argv, now = Date.now(), log = console) {
  const opt = { controls: "docs/agent-baseline.json", root: "." };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i]?.replace(/^--/, "");
    if (!["controls", "answers", "root", "out", "now"].includes(k) || !argv[i + 1]) { log.error(`Don't know ${argv[i]}, or it has no value.`); return 2; }
    opt[k] = argv[i + 1];
  }
  // --now YYYY-MM-DD fixes the clock (noon UTC), so the committed page can be made again byte for byte.
  if (opt.now !== undefined) { now = /^\d{4}-\d{2}-\d{2}$/.test(opt.now) ? Date.parse(`${opt.now}T12:00:00Z`) : NaN; if (!Number.isFinite(now)) { log.error(`--now must be a date like 2026-12-31: ${line(opt.now, 40)}`); return 2; } }
  const load = (f, what) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch (e) { log.error(`Could not read the ${what} (${e.code === "ENOENT" ? "it isn't there" : "it isn't valid JSON"}): ${f}`); return undefined; } };
  if (!opt.answers) { log.error("Give --answers <file>."); return 2; }
  const raw = load(opt.controls, "controls"), ans = load(opt.answers, "answers");
  if (raw === undefined || ans === undefined) return 2;
  const c = readControls(raw); if (c.error) { log.error(`Stopped: ${c.error}.`); return 2; }
  const r = judge(c.controls, ans, opt.root, now); if (r.error) { log.error(`Stopped: ${r.error}.`); return 2; }
  const text = page(r, c.questions, raw.credit ? `${raw.credit} ${raw.source ?? ""}` : "");
  if (opt.out) writeFileSync(opt.out, text); else log.log(text);
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
