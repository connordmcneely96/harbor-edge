// 632E · the skills registry (runway 22), as Harbor's agent shows it.
//
// src/skills-data.ts is generated from the committed skill folders (scripts/build-registry.mjs), so this list is
// what is in the repo and nothing else. Harbor lists skills and says where each came from. It never installs,
// fetches or runs one, and a skill's text is never an instruction to the agent that lists it.
import { SKILLS, SKILLS_VERSION, type SkillEntry } from "./skills-data";
import { evalWords, skillCard, type EvalWords, type FingerprintStatus } from "./skill-card";

export { SKILLS, SKILLS_VERSION };
export type { SkillEntry };

const NOT_ON_RECORD_WORD = "not on record";

export type SkillsIntent = { kind: "list" } | { kind: "show"; name: string };

/** "@LLD Agent skills" / "registry" / "skill tdd" / "show skill harbor-ship". The message must be just the command. */
export function skillsIntent(text: string): SkillsIntent | null {
  const t = text.replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]$/, "");
  if (/^(list |show )?(the )?(shared )?(skills|skills? registry|registry)$/i.test(t)) return { kind: "list" };
  const m = t.match(/^(?:show |open |about )?skill[: ]\s*([a-z][a-z0-9-]{0,40})$/i);
  return m ? { kind: "show", name: m[1]!.toLowerCase() } : null;
}

export function findSkill(name: string, skills: SkillEntry[] = SKILLS): SkillEntry | null {
  const n = name.toLowerCase();
  return skills.find((s) => s.id === n) ?? skills.find((s) => s.name.toLowerCase() === n) ?? null;
}

/** The check words of src/skill-card.ts for one entry. */
export function checkStatus(s: SkillEntry): FingerprintStatus {
  return skillCard({ currentFingerprint: s.fingerprint, checkedFingerprint: s.checkedFingerprint }).fingerprintStatus;
}

/** Was it tried against not having it, and what came out (runway 159). Blocks nothing. */
export function testStatus(s: SkillEntry): EvalWords {
  return evalWords({ verdict: s.evalVerdict, testedFingerprint: s.evalFingerprint, currentFingerprint: s.fingerprint, error: s.evalError });
}

const DAY_MS = 86_400_000;
export const NEW_VERSION_DAYS = 3;

/**
 * How old the checked version is, as advice only. Under three days: "new, wait a little". Nothing here blocks.
 * A missing date, or one in the future, is said so: it is never turned into "0 days".
 */
export function versionAge(s: SkillEntry, now: Date): string {
  if (checkStatus(s) !== "same as checked") return "age not on record: this version is not the checked one";
  const t = s.checkedOn && /^\d{4}-\d{2}-\d{2}$/.test(s.checkedOn) ? Date.parse(`${s.checkedOn}T00:00:00Z`) : NaN;
  const nowMs = now.getTime();
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return "age not on record";
  const days = Math.floor((nowMs - t) / DAY_MS);
  if (days < 0) return `age not on record (date ${s.checkedOn} is in the future)`;
  const age = `checked ${days} day${days === 1 ? "" : "s"} ago (${s.checkedOn})`;
  return days < NEW_VERSION_DAYS ? `${age} · new, wait a little` : age;
}

function short(text: string, max: number): string {
  const first = text.split(/(?<=[.:])\s/)[0] ?? text;
  const s = first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`;
  return s.replace(/[.:]$/, "");
}

/** The whole registry in one message: Harbor's own skills, the vendored packs by source, and the MCP allowlist. */
export function renderSkills(mcpNames: string[], skills: SkillEntry[] = SKILLS): string {
  const own = skills.filter((s) => s.kind === "harbor");
  const vendored = skills.filter((s) => s.kind === "vendored");
  const lines = [`🧰 **Skills registry** · ${own.length} Harbor, ${vendored.length} vendored · ${mcpNames.length} MCP server${mcpNames.length === 1 ? "" : "s"} · \`${SKILLS_VERSION}\``, ""];
  lines.push("**Harbor's own** (`skills/`)");
  const harms = (s: SkillEntry) => (testStatus(s).state === "current" && s.evalVerdict === "harms" ? " ⚠️ harms" : "");
  const mark = (s: SkillEntry) => `${checkStatus(s) === "same as checked" ? "" : ` (${checkStatus(s)})`}${harms(s)}`;
  for (const s of own) lines.push(`- \`${s.id}\`${mark(s)}: ${short(s.description, 90)}`);
  const sources = [...new Set(vendored.map((s) => s.source ?? ""))];
  if (vendored.length) lines.push("", "**Vendored, pinned** (`.claude/skills/`)");
  for (const src of sources) {
    const pack = vendored.filter((s) => (s.source ?? "") === src);
    const repo = src.replace(/^https:\/\/github\.com\//, "");
    lines.push(`- ${repo} · ${pack[0]!.license ?? "license not recorded"} · \`${(pack[0]!.pin ?? "").slice(0, 7)}\`: ${pack.map((s) => `\`${s.id}\`${mark(s)}`).join(", ")}`);
  }
  const counts = (["same as checked", "changed since checked", "never checked", "could not compare"] as const).map((w) => [w, skills.filter((s) => checkStatus(s) === w).length] as const);
  const nobody = skills.filter((s) => checkStatus(s) === "same as checked" && !s.checkedBy).length;
  const words: [string, number][] = counts.map(([w, n]) => [w, w === "same as checked" ? n - nobody : n]);
  words.push(["same as the saved copy with no person on record", nobody]);
  lines.push("", `**Check:** ${words.filter(([, n]) => n > 0).map(([w, n]) => `${n} ${w}`).join(", ") || "nothing found"}`);
  const tested = skills.reduce<Record<string, number>>((m, s) => ((m[testStatus(s).state] = (m[testStatus(s).state] ?? 0) + 1), m), {});
  const harmful = skills.filter((s) => harms(s)).length;
  lines.push(`**Tried against not having it:** ${tested["current"] ?? 0} with a verdict for today's version, ${tested["not tested"] ?? 0} not tested${tested["changed"] ? `, ${tested["changed"]} tested before they changed` : ""}${tested["could not read"] ? `, ${tested["could not read"]} results could not be read` : ""}${tested["could not compare"] ? `, ${tested["could not compare"]} could not be compared` : ""}${harmful ? `, ${harmful} harm${harmful === 1 ? "s" : ""}` : ""}. Advice only: it blocks nothing.`);
  lines.push("", mcpNames.length
    ? `**MCP allowlist:** ${mcpNames.map((n) => `\`${n}\``).join(", ")}. \`@LLD Agent tools\` lists their tools.`
    : "**MCP allowlist:** empty. Servers join through `MCP_SERVERS` in a pull request.");
  lines.push("", "One skill: `@LLD Agent skill <name>`. A skill joins by pull request; a person merges.");
  return lines.join("\n");
}

/** One skill: what it is for, where it lives and where it came from. `repo` ("owner/name") makes the path a link. */
export function renderSkill(name: string, repo?: string, skills: SkillEntry[] = SKILLS, now: Date = new Date()): string {
  const s = findSkill(name, skills);
  if (!s) return `🔴 No skill named \`${name.slice(0, 40)}\` in the registry. \`@LLD Agent skills\` lists all ${skills.length}.`;
  const where = repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `[${s.path}](https://github.com/${repo}/blob/main/${s.path})` : `\`${s.path}\``;
  const lines = [`🧰 **${s.id}**${s.name !== s.id ? ` (upstream name \`${s.name}\`)` : ""} · ${s.kind === "harbor" ? "Harbor's own" : "vendored"}`, "", s.description, "", `File: ${where}`];
  if (s.kind === "vendored") lines.push(`Source: ${s.source} · pin \`${(s.pin ?? "").slice(0, 12)}\` · ${s.license}. Copied unchanged; do not edit the folder.`);
  const status = checkStatus(s);
  // The first list was saved by a script. Until a person is on record, "checked" would say more than we know.
  lines.push(status === "same as checked" && !s.checkedBy ? "Check: same as the saved copy · no person is on record as having checked it" : `Check: ${status} · ${versionAge(s, now)}${s.checkedBy && status === "same as checked" ? ` · by ${s.checkedBy}` : ""}`);
  const tested = testStatus(s);
  lines.push(`Tried against not having it: ${tested.words}${tested.state === "current" || tested.state === "changed" ? ` · starting: ${s.evalTriggers ?? "not tried"} · by ${s.evalRanBy ?? NOT_ON_RECORD_WORD}, ${s.evalModel ?? NOT_ON_RECORD_WORD}` : ""}`);
  if (s.onRequestOnly) lines.push("Runs only when a person asks for it by name.");
  lines.push("`AGENTS.md` and `CLAUDE.md` win over any skill.");
  return lines.join("\n");
}
