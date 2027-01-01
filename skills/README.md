# Shared skills (runway 22 / 632E)

One folder every agent reads: Claude Code, Codex, Gemini, Jules, Cursor, and Harbor's own builders. Harbor-owned skills live here. Third-party packs stay vendored under `.claude/skills/` (pinned commits; do not edit those folders).

`AGENTS.md` and `CLAUDE.md` win over any skill.

## Index

| Skill | When to use |
|---|---|
| [`clock-in`](clock-in/SKILL.md) | Start, stuck, hand over, stop: the same page for every engine |
| [`harbor-ship`](harbor-ship/SKILL.md) | Opening or finishing a PR in this repo: checks, embeds, handoff note, phone verify |
| [`harbor-decide`](harbor-decide/SKILL.md) | Card → spec → approve → build: what a person taps vs what an agent may do |
| [`harbor-ui`](harbor-ui/SKILL.md) | Changing `harbor-app/` or `web-theme/`: the steps, Google's web guides and the review rules |
| [`mcp-allowlist`](mcp-allowlist/SKILL.md) | Calling tools through Harbor's MCP allowlist only (`MCP_SERVERS`, `src/mcp.ts`) |
| [`spells`](spells/SKILL.md) | Writing a spec: borrow the wording of issues that merged clean, and name them (`scripts/spells.mjs`) |

## Vendored packs (Claude path)

Pinned upstream skills under `.claude/skills/` (see that folder's README for pins and licenses). Use them when the task matches; Harbor rules still win.

| Skill | Harbor fit |
|---|---|
| `to-spec` | Shape the spec writer aims for (`src/spec.ts` + gate stay the judge) |
| `implement-spec`, `tdd` | Builder method on an intake issue |
| `code-review` | Advisory review only; never approve |
| `pr` | PR body shape (pair with `harbor-ship` for this repo's checks) |
| `frontend-design`, `emil-design-eng`, `mobile-native`, `break-ui`, `fix-layout-shift`, `make-interfaces-feel-better`, `gestures`, `improve-animations`, `accessibility`, `pwa-review`, `impeccable`, `ui-ux-pro-max`, `taste-brand-mark`, `taste-data-picture`, `taste-style-operations`, `taste-style-type` | Any change to `harbor-app/`. Start at `harbor-ui`; `DESIGN.md` wins |
| `hallmark` | A brand new web page, never an existing screen |
| `writing-for-agents` | Editing `AGENTS.md`, `CLAUDE.md`, or skills |

## MCP allowlist (same runway item)

Agents only see MCP servers listed in `MCP_SERVERS` (`harbor.config.env`). Code: `src/mcp.ts`. Tokens are Worker secrets `MCP_TOKEN_<NAME>`, never committed. In Rowboat: `@LLD Agent tools` and `@LLD Agent ask <server>: …` (read-only tools only).

## Registry

`registry.json` in this folder is the machine-readable list of every skill here and under `.claude/skills/`: id, description, file, and for vendored skills the source repo, commit pin and license. Read it instead of walking the folders.

- It is generated. Run `npm run registry` after adding, removing or re-pinning a skill; `npm test` fails if it is stale.
- `packs.json` is the hand-kept record of where each vendored pack came from. A vendored skill missing from it fails the build.
- In Rowboat: `@LLD Agent skills` shows the registry and the MCP allowlist; `@LLD Agent skill <name>` shows one.

## Rules for adding a skill here

1. One folder per skill with a `SKILL.md` (YAML frontmatter: `name`, `description`).
2. Ground steps in this repo's real workflow (phone-only owner, Actions deploy, no secrets in git).
3. Link out to `AGENTS.md` for long policy; keep the skill short and checkable.
4. No secrets, tokens, or private URLs in skill text.
5. Run `npm run registry`, then copy `src/skills-data.ts` into its block in `setup.sh` (`npm run check-embeds` tells you if you missed it).

## Saved fingerprints (runway 178)

`skills-pins.json` holds one fingerprint per skill folder here and in `.claude/skills/`. `npm test` checks it: a changed, added or removed skill fails with its name and file. Line endings (Windows or Linux) do not change a fingerprint. Approver, licence and date come from `skills/registry.json`; where it is silent the list says "not on record", and no name is ever guessed.

To accept a change, a person reads the files the test names, then runs `node scripts/skill-pins.mjs --write --approve <skill>=<their name>` once for each changed skill (one name for many skills is refused), then `npm run registry` and copies the two generated `src/` files into `setup.sh`. In Rowboat, `@LLD Agent skill <name>` and `@LLD Agent skills` show "same as checked", "changed since checked" or "never checked". A version checked under three days ago says "new, wait a little": advice only, it blocks nothing.
