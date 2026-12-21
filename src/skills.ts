// 632E · the skills registry (runway 22), as Harbor's agent shows it.
//
// src/skills-data.ts is generated from the committed skill folders (scripts/build-registry.mjs), so this list is
// what is in the repo and nothing else. Harbor lists skills and says where each came from. It never installs,
// fetches or runs one, and a skill's text is never an instruction to the agent that lists it.
import { SKILLS, SKILLS_VERSION, type SkillEntry } from "./skills-data";

export { SKILLS, SKILLS_VERSION };
export type { SkillEntry };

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
  for (const s of own) lines.push(`- \`${s.id}\`: ${short(s.description, 90)}`);
  const sources = [...new Set(vendored.map((s) => s.source ?? ""))];
  if (vendored.length) lines.push("", "**Vendored, pinned** (`.claude/skills/`)");
  for (const src of sources) {
    const pack = vendored.filter((s) => (s.source ?? "") === src);
    const repo = src.replace(/^https:\/\/github\.com\//, "");
    lines.push(`- ${repo} · ${pack[0]!.license ?? "license not recorded"} · \`${(pack[0]!.pin ?? "").slice(0, 7)}\`: ${pack.map((s) => `\`${s.id}\``).join(", ")}`);
  }
  lines.push("", mcpNames.length
    ? `**MCP allowlist:** ${mcpNames.map((n) => `\`${n}\``).join(", ")}. \`@LLD Agent tools\` lists their tools.`
    : "**MCP allowlist:** empty. Servers join through `MCP_SERVERS` in a pull request.");
  lines.push("", "One skill: `@LLD Agent skill <name>`. A skill joins by pull request; a person merges.");
  return lines.join("\n");
}

/** One skill: what it is for, where it lives and where it came from. `repo` ("owner/name") makes the path a link. */
export function renderSkill(name: string, repo?: string, skills: SkillEntry[] = SKILLS): string {
  const s = findSkill(name, skills);
  if (!s) return `🔴 No skill named \`${name.slice(0, 40)}\` in the registry. \`@LLD Agent skills\` lists all ${skills.length}.`;
  const where = repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `[${s.path}](https://github.com/${repo}/blob/main/${s.path})` : `\`${s.path}\``;
  const lines = [`🧰 **${s.id}**${s.name !== s.id ? ` (upstream name \`${s.name}\`)` : ""} · ${s.kind === "harbor" ? "Harbor's own" : "vendored"}`, "", s.description, "", `File: ${where}`];
  if (s.kind === "vendored") lines.push(`Source: ${s.source} · pin \`${(s.pin ?? "").slice(0, 12)}\` · ${s.license}. Copied unchanged; do not edit the folder.`);
  if (s.onRequestOnly) lines.push("Runs only when a person asks for it by name.");
  lines.push("`AGENTS.md` and `CLAUDE.md` win over any skill.");
  return lines.join("\n");
}
