# harbor-edge

Self-hosted [Rowboat](https://github.com/rowboatlabs/rowboat) **Spaces** on Cloudflare: a shared workspace for two people and their AI agents, run entirely from a phone.

The Harbor engine hub is live.

| What | Where |
|---|---|
| Spaces web app (open this on your phone) | `https://$WEB_DOMAIN` |
| Harbor server, one hostname per org | `https://<org>.$APEX_DOMAIN` |
| MCP endpoint for Claude / other agents | `https://<org>.$APEX_DOMAIN/mcp` |
| Health check | `https://$APEX_DOMAIN/healthz` |

The domains are set in [`harbor.config.env`](harbor.config.env).

## How it fits together

```
phone browser ─▶ app.yourdomain.com   (Spaces web app, Workers static assets)
                     │ REST + WebSocket
                     ▼
phone Claude  ─▶ <org>.spaces.yourdomain.com ─▶ Worker (src/worker.ts) ─▶ Harbor container
   (MCP)                                                                  ├─ Neon Postgres
                                                                          └─ Supabase login (harbor-auth)
```

Deploys run on GitHub's servers (`.github/workflows/deploy.yml`), so no computer is needed. Phone steps:

## One-time setup (phone only)

Already done for you:
- ✅ This repo
- ✅ Supabase project `harbor-auth` (login), with its URL and key in `harbor.config.env`

Your part:
1. **Domain.** Tell an AI (or edit `harbor.config.env` in the GitHub app) which Cloudflare domain to use. Replace the three `CHANGE_ME` lines.
2. **Cloudflare.** Upgrade to Workers Paid ($5/mo; Containers need it). Then go to My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template, and add **Edit** for Hyperdrive, Containers and Zone DNS. Add **D1 Edit** too if you will set up EveryApp.
3. **Neon** (neon.tech). Create a project and tap Connect. Copy the string with pooling **on** and the one with pooling **off**.
4. **GitHub secrets.** In this repo, open Settings → Secrets and variables → Actions → *New repository secret*, and add:

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | token from step 2 |
   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers → right side |
   | `NEON_POOLED_URL` | Neon string, pooling on (host has `-pooler`) |
   | `NEON_DIRECT_URL` | Neon string, pooling off |
   | `HARBOR_INTERNAL_KEY` | any long random password |

5. **Supabase login settings** (supabase.com → project `harbor-auth` → Authentication):
   - **URL Configuration.** Set Site URL to `https://<APEX_DOMAIN>`. Under Redirect URLs, add all three:
     - `https://<APEX_DOMAIN>/**`
     - `https://*.<APEX_DOMAIN>/**`
     - `https://<WEB_DOMAIN>/**`
   - **Sign In / Providers → GitHub → enable.**
     - Supabase shows a callback URL; copy it.
     - On github.com go to Settings → Developer settings → OAuth Apps → New. Use that callback URL.
     - Paste the app's Client ID and Secret back into Supabase.
   - **OAuth Server.** Enable it, turn on **dynamic client registration**, and set the authorization path to `/oauth/consent`.
6. **Deploy.** Go to Actions → **Deploy Harbor** → Run workflow (target: `both`). It takes about 10–15 minutes.
7. **Use it.**
   - Open `https://<APEX_DOMAIN>/healthz` and check it shows `{"ok":true}`.
   - Open `https://<APEX_DOMAIN>`, sign in with GitHub, and create your org (e.g. `team`).
   - Open `https://<WEB_DOMAIN>` and add it to your home screen.
   - Invite your partner from inside the org.
   - Connect Claude: in claude.ai (phone browser works), go to Settings → Connectors → Add custom connector and enter `https://team.<APEX_DOMAIN>/mcp`.

## Day to day

- **Redeploy:** Actions → Deploy Harbor → Run workflow.
- **Knowledge → Nexus Prime builds (automatic):** each morning the intake reads your Nexus Inbox playlist, X bookmarks and #inbox links, scores each against the current Nexus MVP session, and posts a digest in Rowboat. Sunday evening it proposes the next sprint (Space file `sprints/<week>-<session>.md`). React ✅ on any card or story → a GOAL.md issue in Nexus-Prime-AI-OS → Claude Code opens a PR. Run now: `/_intake/run` or `/_intake/sprint` on `https://<APEX_DOMAIN>` with `?key=<HARBOR_INTERNAL_KEY>`; check `/_intake/status?key=…`.
- **Knowledge → sprints (by hand):** see [`knowledge/README.md`](knowledge/README.md).
- **Sprint plan:** [`sprints/sprint-01-mvp.md`](sprints/sprint-01-mvp.md).
- **AI agents working in this repo:** read [`AGENTS.md`](AGENTS.md).
