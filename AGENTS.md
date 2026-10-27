# Instructions for AI agents (Claude Code, Codex, Gemini, Jules, …)

The owner works **only from an Android phone**. Never tell them to run something on a computer. Anything that must run goes through GitHub Actions; anything they must click is in a phone browser or the GitHub app.

## What this repo is

The deployment of Rowboat's Harbor (Spaces server) and Spaces web app to Cloudflare. Upstream code is **not** vendored. The workflow clones `rowboatlabs/rowboat` at deploy time.

| File | Purpose |
|---|---|
| `harbor.config.env` | Non-secret settings (domains, Supabase issuer and publishable key, Hyperdrive id). Safe to edit and commit. |
| `.github/workflows/deploy.yml` | The only way things get deployed. Manual trigger, target `both` / `harbor` / `web`. |
| `setup.sh` | Builds the Harbor container and deploys the edge Worker. It **embeds** copies of `wrangler.toml`, `src/worker.ts`, `package.json` and `tsconfig.json`. |
| `deploy-web.sh` | Builds `rowboat/apps/x/apps/renderer` (`build:web`) and serves it from Workers static assets. |
| `src/intake.ts` | Daily knowledge intake (cron 13:00 UTC): YouTube playlists/channels, X bookmarks and Rowboat #inbox links → Gemini cards → Rowboat digest, `knowledge/`, optional NotebookLM Google Doc. A person's ✅ on a card opens a GitHub issue that mentions @claude. Routes under `/_intake/*` on the apex (key = HARBOR_INTERNAL_KEY). |
| `.github/workflows/claude.yml` | Claude Code builds issues that mention @claude (needs ANTHROPIC_API_KEY). |
| `knowledge/context.md` | What the intake judges priority against. Keep it current. |
| `src/worker.ts`, `src/agent.ts`, `wrangler.toml` | Reference copies of what `setup.sh` writes. `agent.ts` is the group's own agent (answers @mentions; Workers AI, or Gemini when `GEMINI_API_KEY` is set). |
| `sprints/` | Sprint plans. `sprint-01-mvp.md` holds the feature matrix, TS schemas and acceptance criteria. |
| `knowledge/` | Notebook / research inbox → digest → sprint items. |

## Rules

1. **Never commit secrets.** Tokens, database URLs and keys go in GitHub Actions secrets. The Supabase *publishable* key and the issuer URL are public by design and live in `harbor.config.env`.
2. **Edit `src/worker.ts`, `src/agent.ts`, `src/intake.ts` or `wrangler.toml` → update `setup.sh` too.** It embeds them between `HARBOR_EOF` markers. Keep them byte-identical.
3. **Harbor runs as exactly one container instance** (`max_instances = 1`). Its live hub is in memory.
4. **The Worker must return the container's `Response` object untouched.** Rebuilding it breaks WebSockets (101) and MCP's SSE streaming.
5. **Don't put Cloudflare Access in front of `/mcp`, `/v1/live`, `/.well-known/*` or `/oauth/*`.** Mobile MCP clients can't complete an Access login.
6. **`WEB_DOMAIN` must not be a subdomain of `APEX_DOMAIN`.** Harbor would read it as an org slug.
7. Wire types come from `rowboat/apps/harbor/packages/protocol`. Import them; don't redeclare.
8. Keep each change small and in a PR with a one-line "how to verify from the phone" note.

## Verifying without a computer

- `https://<APEX_DOMAIN>/healthz` → `{"ok":true}`
- `https://<APEX_DOMAIN>/_edge/health` → edge only, doesn't wake the container
- Actions run logs show build and deploy output. The deploy ends with a smoke test.
