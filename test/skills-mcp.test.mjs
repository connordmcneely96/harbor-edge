// 632E · shared skills folder + MCP allowlist (runway 22).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { mcpServers } from "../src/mcp.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const SKILLS = join(ROOT, "skills");

function skillDirs() {
  return readdirSync(SKILLS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(m, "SKILL.md needs YAML frontmatter");
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 1) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

describe("shared skills folder (632E)", () => {
  test("skills/ has an index and Harbor starter skills", () => {
    assert.ok(existsSync(join(SKILLS, "README.md")), "skills/README.md");
    const index = readFileSync(join(SKILLS, "README.md"), "utf8");
    assert.match(index, /632E|runway 22/);
    assert.match(index, /MCP_SERVERS/);
    assert.deepEqual(skillDirs(), ["clock-in", "harbor-decide", "harbor-ship", "harbor-ui", "mcp-allowlist", "spells"]);
  });

  test("each skill has name + description frontmatter and is linked from the index", () => {
    const index = readFileSync(join(SKILLS, "README.md"), "utf8");
    for (const name of skillDirs()) {
      const path = join(SKILLS, name, "SKILL.md");
      assert.ok(existsSync(path), path);
      const fm = frontmatter(readFileSync(path, "utf8"));
      assert.equal(fm.name, name);
      assert.ok(fm.description && fm.description.length > 20, `${name} needs a description`);
      assert.match(index, new RegExp(`\\[\`${name}\`\\]\\(${name}/SKILL\\.md\\)`));
    }
  });

  test("AGENTS.md and CLAUDE.md point at skills/ and the MCP allowlist", () => {
    const agents = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    const claude = readFileSync(join(ROOT, "CLAUDE.md"), "utf8");
    assert.match(agents, /skills\//);
    assert.match(agents, /MCP_SERVERS/);
    assert.match(agents, /632E/);
    assert.match(claude, /skills\//);
    assert.match(claude, /MCP_SERVERS|mcp\.ts/);
  });
});

describe("MCP allowlist config (632E / 639E)", () => {
  test("harbor.config.env MCP_SERVERS parses to https-only allowlisted servers", () => {
    const env = readFileSync(join(ROOT, "harbor.config.env"), "utf8");
    const line = env.split(/\r?\n/).find((l) => /^MCP_SERVERS=/.test(l));
    assert.ok(line, "MCP_SERVERS=… in harbor.config.env");
    const raw = line.slice("MCP_SERVERS=".length);
    const servers = mcpServers(raw);
    assert.ok(servers.length >= 1, "at least one allowlisted server");
    assert.ok(servers.every((s) => s.url.startsWith("https://")));
    assert.ok(servers.some((s) => s.name === "grokbot"));
    // Unsafe entries must never survive parsing (pinned allowlist behavior).
    assert.deepEqual(
      mcpServers(`${raw},evil=http://insecure.example/mcp,leak=https://u:p@x.com/mcp`),
      servers,
    );
  });
});
