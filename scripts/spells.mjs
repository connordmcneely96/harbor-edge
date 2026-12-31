// Runway 99 (641Y) · spells: spec wording learned from what merged.
//
//   node scripts/spells.mjs issues.json      reads a JSON array of issue records, prints a markdown table
//   node scripts/spells.mjs - < issues.json  same, from stdin
//
// Record: { number, body, outcome: "clean" | "reworked" | "dropped", private?: true }
//   clean    = its pull request merged with no fix after it
//   reworked = sent back, or merged and then needed a fix
//   dropped  = closed without a merge
// Plain counts, no model, no network. The text of an issue is data: it is only measured, never obeyed, and
// no text is copied into the output (section names come from a fixed list; everything else is "other").
// Records marked private (or with a missing/odd number) are skipped, so nothing private reaches this public repo.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MIN_PER_KIND = 10;
export const SECTIONS = ["goal", "depends on", "files you may touch", "files you may not touch", "what to build", "proof", "checks", "return", "sources"];

const norm = (s) => String(s).toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();

/** Measure one issue body. Pure counts. */
export function measure(body) {
  const text = typeof body === "string" ? body.replace(/\r\n?/g, "\n") : "";
  const parts = text.split(/^(?:#{1,6}[ \t]+(.*)|\*\*([^*\n]{1,60}):\*\*.*)$/m);
  // split with two capture groups: [pre, h1, bold, body, h1, bold, body, ...]
  const sections = new Map();
  for (let i = 1; i + 2 < parts.length + 1; i += 3) {
    const name = norm(parts[i] ?? parts[i + 1] ?? "");
    sections.set(name, parts[i + 2] ?? "");
  }
  const known = new Set();
  for (const k of sections.keys()) if (SECTIONS.includes(k)) known.add(k);
  const touch = sections.get("files you may touch") ?? "";
  const files = new Set((touch.match(/`[^`\n]+`/g) ?? []));
  const proof = sections.get("proof") ?? "";
  const exact = /`[^`\n]+`|"[^"\n]+"|\d/.test(proof);
  return { sections: known, length: text.length, files: files.size, exact };
}

function valid(r) {
  return r && typeof r === "object" && Number.isSafeInteger(r.number) && r.number > 0 && r.private !== true && ["clean", "reworked", "dropped"].includes(r.outcome);
}

/** Group, count and describe. Duplicates by issue number: the last record wins. */
export function spells(records) {
  const byNum = new Map();
  for (const r of Array.isArray(records) ? records : []) if (valid(r)) byNum.set(r.number, r);
  const rows = { clean: [], bad: [] };
  for (const r of byNum.values()) rows[r.outcome === "clean" ? "clean" : "bad"].push({ number: r.number, ...measure(r.body) });
  for (const k of Object.keys(rows)) rows[k].sort((a, b) => a.number - b.number);
  const enough = rows.clean.length >= MIN_PER_KIND && rows.bad.length >= MIN_PER_KIND;
  return { clean: rows.clean, bad: rows.bad, enough };
}

const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const refs = (xs) => (xs.length ? xs.map((x) => `#${x.number}`).join(" ") : "none");

/** The table. Each line names the issues behind it. */
export function table(records) {
  const { clean, bad, enough } = spells(records);
  const head = `Spells: ${clean.length} clean, ${bad.length} reworked or dropped.`;
  if (!enough) return `${head}\n\ntoo few (need ${MIN_PER_KIND} of each kind). No pattern is claimed.\n\nClean: ${refs(clean)}\nReworked or dropped: ${refs(bad)}\n`;
  const lines = ["| Pattern | Clean | Reworked or dropped | Issues behind it |", "|---|---|---|---|"];
  const pct = (g, f) => (g.length ? `${Math.round((100 * g.filter(f).length) / g.length)}%` : "0%");
  for (const s of SECTIONS) {
    const f = (x) => x.sections.has(s);
    lines.push(`| has section "${s}" | ${pct(clean, f)} | ${pct(bad, f)} | clean ${refs(clean.filter(f))}; other ${refs(bad.filter(f))} |`);
  }
  lines.push(`| median length (characters) | ${median(clean.map((x) => x.length))} | ${median(bad.map((x) => x.length))} | clean ${refs(clean)}; other ${refs(bad)} |`);
  lines.push(`| median files allowed | ${median(clean.map((x) => x.files))} | ${median(bad.map((x) => x.files))} | clean ${refs(clean)}; other ${refs(bad)} |`);
  const ex = (x) => x.exact;
  lines.push(`| proof names exact cases | ${pct(clean, ex)} | ${pct(bad, ex)} | clean ${refs(clean.filter(ex))}; other ${refs(bad.filter(ex))} |`);
  return `${head}\n\n${lines.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = process.argv[2];
  if (!src) { console.error("usage: node scripts/spells.mjs <issues.json | ->"); process.exit(2); }
  let data;
  try { data = JSON.parse(readFileSync(src === "-" ? 0 : src, "utf8")); } catch (e) { console.error(`cannot read records: ${e.message}`); process.exit(1); }
  process.stdout.write(table(data));
}
