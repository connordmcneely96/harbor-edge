// 632E · the skills registry (runway 22). One list of every skill an agent may read in this repo:
// Harbor's own (skills/) and the vendored packs (.claude/skills/), each with where it came from.
//
//   node scripts/build-registry.mjs          writes skills/registry.json and src/skills-data.ts
//   node scripts/build-registry.mjs --check  exits 1 if either file is out of date
//
// The Worker cannot read the repo at run time, so the same list is written as a TypeScript file it can import.
// Nothing here fetches anything: it reads committed files only.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateSkill, loadResultsFolder, readRecord, readSkillFiles } from "./skill-eval.mjs";
import { NOT_APPROVED_FOR_VERSION, NOT_ON_RECORD, fingerprintOf } from "./skill-pins.mjs";

export const REGISTRY_VERSION = "skills-registry-v1";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The top-level keys of a SKILL.md's YAML frontmatter. Handles quoted values and folded (">", "|") blocks. */
export function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const out = {};
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const top = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (top) {
      key = top[1];
      const v = top[2].trim();
      out[key] = /^[>|][+-]?$/.test(v) ? "" : v.replace(/^(["'])([\s\S]*)\1$/, "$2");
    } else if (key && /^\s+\S/.test(line) && typeof out[key] === "string" && !/^\s+[\w-]+:\s/.test(line)) {
      out[key] = `${out[key]} ${line.trim()}`.trim();
    }
  }
  return out;
}

function dirs(rel) {
  const p = join(ROOT, rel);
  if (!existsSync(p)) return [];
  return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(p, d.name, "SKILL.md"))).map((d) => d.name).sort();
}

/**
 * What docs/skill-evals/<skill>/results.json says (runway 159). No folder: nothing is written, and the skill reads "not tested".
 * A folder that cannot be read is written as evalError, never as "not tested" and never as a verdict.
 */
export async function evalFacts(base, id, root = ROOT) {
  const folder = join(root, "docs/skill-evals", id);
  if (!existsSync(folder)) return {};
  try {
    const { data, skillFiles } = loadResultsFolder(folder, { skillFiles: readSkillFiles(join(root, base, id)) });
    if (data?.skill !== undefined && data.skill !== id) throw new Error(`results name skill "${String(data.skill).slice(0, 40)}", not ${id}`);
    const record = readRecord(data);
    const res = await evaluateSkill(data, skillFiles);
    return { evalVerdict: res.verdict, evalFingerprint: record.fingerprint, evalRanBy: record.ranBy, evalModel: record.model, evalTriggers: res.triggers.status };
  } catch (err) {
    return { evalError: (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 160) };
  }
}

/** Scan the committed skill folders. Throws on a skill with no frontmatter, no description, or no recorded source. */
export async function buildRegistry() {
  const packs = JSON.parse(readFileSync(join(ROOT, "skills/packs.json"), "utf8")).packs;
  const skills = [];
  const add = async (base, id, kind) => {
    const path = `${base}/${id}/SKILL.md`;
    const fm = frontmatter(readFileSync(join(ROOT, path), "utf8"));
    if (!fm) throw new Error(`${path}: no YAML frontmatter`);
    const description = String(fm.description ?? "").replace(/\s+/g, " ").trim();
    if (!description) throw new Error(`${path}: no description`);
    const entry = { id, name: String(fm.name || id), kind, path, description, onRequestOnly: fm["disable-model-invocation"] === "true" };
    if (kind === "vendored") {
      const pack = packs.find((p) => p.skills.includes(id));
      if (!pack) throw new Error(`${path}: not listed in skills/packs.json. Record its source, pin and license there.`);
      Object.assign(entry, { source: pack.source, pin: pack.pin, license: pack.license });
    }
    // Today's fingerprint and the saved one (skills-pins.json, runway 178). A folder that cannot be read has no
    // current fingerprint at all: it is never written as equal to anything.
    try {
      entry.fingerprint = fingerprintOf(join(ROOT, base, id));
    } catch {
      // left out on purpose
    }
    const pin = pinned.get(id);
    if (pin?.fingerprint && pin.approvedBy !== NOT_APPROVED_FOR_VERSION) {
      entry.checkedFingerprint = pin.fingerprint;
      if (typeof pin.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(pin.date)) entry.checkedOn = pin.date;
      if (pin.approvedBy && pin.approvedBy !== NOT_ON_RECORD) entry.checkedBy = pin.approvedBy; // absent: saved, but no person looked
    }
    Object.assign(entry, await evalFacts(base, id));
    skills.push(entry);
  };
  const pinned = new Map();
  if (existsSync(join(ROOT, "skills-pins.json"))) {
    for (const p of JSON.parse(readFileSync(join(ROOT, "skills-pins.json"), "utf8")).skills ?? []) pinned.set(p.name, p);
  }
  for (const id of dirs("skills")) await add("skills", id, "harbor");
  const vendored = dirs(".claude/skills");
  for (const id of vendored) await add(".claude/skills", id, "vendored");
  const ghosts = packs.flatMap((p) => p.skills).filter((id) => !vendored.includes(id));
  if (ghosts.length) throw new Error(`skills/packs.json lists skills that are not in .claude/skills/: ${ghosts.join(", ")}`);
  return { version: REGISTRY_VERSION, skills };
}

export function registryJson(reg) {
  return `${JSON.stringify(reg, null, 2)}\n`;
}

export function registryTs(reg) {
  return `// GENERATED by scripts/build-registry.mjs from skills/ and .claude/skills/. Do not edit by hand:
// run \`npm run registry\`, then copy this file into its block in setup.sh (AGENTS.md rule 2).
export type SkillEntry = {
  id: string;
  name: string;
  kind: "harbor" | "vendored";
  path: string;
  description: string;
  onRequestOnly: boolean;
  source?: string;
  pin?: string;
  license?: string;
  /** Fingerprint of the folder today; absent when it could not be read. */
  fingerprint?: string;
  /** Fingerprint saved in skills-pins.json; absent when never checked. */
  checkedFingerprint?: string;
  /** Date (YYYY-MM-DD) the saved fingerprint was approved; absent when not on record. */
  checkedOn?: string;
  /** Who approved it; absent when the list was saved and no person is on record. */
  checkedBy?: string;
  /** Verdict in docs/skill-evals/<id>/results.json; absent when no results are kept (not tested). */
  evalVerdict?: string;
  /** Fingerprint of the skill version that was tried. */
  evalFingerprint?: string;
  evalRanBy?: string;
  evalModel?: string;
  /** Did it start when it should: "not tried" when there are no asks. */
  evalTriggers?: string;
  /** Why the results folder could not be read. Never written as a verdict. */
  evalError?: string;
};

export const SKILLS_VERSION = ${JSON.stringify(reg.version)};

export const SKILLS: SkillEntry[] = ${JSON.stringify(reg.skills, null, 2)};
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const reg = await buildRegistry();
  const files = [["skills/registry.json", registryJson(reg)], ["src/skills-data.ts", registryTs(reg)]];
  if (process.argv.includes("--check")) {
    const stale = files.filter(([f, want]) => !existsSync(join(ROOT, f)) || readFileSync(join(ROOT, f), "utf8") !== want).map(([f]) => f);
    if (stale.length) {
      console.error(`skills registry is out of date: ${stale.join(", ")}. Run \`npm run registry\` and update setup.sh.`);
      process.exit(1);
    }
    console.log(`skills registry: ${reg.skills.length} skill(s), up to date`);
  } else {
    for (const [f, want] of files) writeFileSync(join(ROOT, f), want);
    console.log(`skills registry: wrote ${reg.skills.length} skill(s)`);
  }
}
