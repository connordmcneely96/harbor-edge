# Shared skills (runway 22 / 632E)

One folder every agent reads: Claude Code, Codex, Gemini, Jules, Cursor, and Harbor's own builders. Harbor-owned skills live here. Third-party packs stay vendored under `.claude/skills/` (pinned commits; do not edit those folders).

`AGENTS.md` and `CLAUDE.md` win over any skill.

## Index

| Skill | When to use |
|---|---|
| [`harbor-ship`](harbor-ship/SKILL.md) | Opening or finishing a PR in this repo: checks, embeds, handoff note, phone verify |
| [`harbor-decide`](harbor-decide/SKILL.md) | Card → spec → approve → build: what a person taps vs what an agent may do |
| [`mcp-allowlist`](mcp-allowlist/SKILL.md) | Calling tools through Harbor's MCP allowlist only (`MCP_SERVERS`, `src/mcp.ts`) |

## Vendored packs (Claude path)

Pinned upstream skills under `.claude/skills/` (see that folder's README for pins and licenses). Use them when the task matches; Harbor rules still win.

| Skill | Harbor fit |
|---|---|
| `to-spec` | Shape the spec writer aims for (`src/spec.ts` + gate stay the judge) |
| `implement-spec`, `tdd` | Builder method on an intake issue |
| `code-review` | Advisory review only; never approve |
| `pr` | PR body shape (pair with `harbor-ship` for this repo's checks) |
| `writing-for-agents` | Editing `AGENTS.md`, `CLAUDE.md`, or skills |

## MCP allowlist (same runway item)

Agents only see MCP servers listed in `MCP_SERVERS` (`harbor.config.env`). Code: `src/mcp.ts`. Tokens are Worker secrets `MCP_TOKEN_<NAME>`, never committed. In Rowboat: `@LLD Agent tools` and `@LLD Agent ask <server>: …` (read-only tools only).

## Rules for adding a skill here

1. One folder per skill with a `SKILL.md` (YAML frontmatter: `name`, `description`).
2. Ground steps in this repo's real workflow (phone-only owner, Actions deploy, no secrets in git).
3. Link out to `AGENTS.md` for long policy; keep the skill short and checkable.
4. No secrets, tokens, or private URLs in skill text.
