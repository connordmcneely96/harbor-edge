#!/usr/bin/env bash
# Builds Rowboat's Spaces web app (rowboat/apps/x/apps/renderer, "build:web")
# against this Harbor deployment and serves it from Cloudflare (Workers static
# assets) at https://$WEB_DOMAIN. This is the app you open on your phone.
#
# Required env: CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APEX_DOMAIN WEB_DOMAIN
# Optional:     ROWBOAT_REF (commit SHA pinned in harbor.config.env; default main), WORK_DIR (default ./web-build)
set -euo pipefail
log() { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*" >&2; }
die() { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APEX_DOMAIN WEB_DOMAIN; do
  [[ -n "${!v:-}" ]] || die "$v is required"
done
[[ "$WEB_DOMAIN" != *".$APEX_DOMAIN" ]] || die "WEB_DOMAIN can't sit under APEX_DOMAIN (Harbor would treat it as an org). Use e.g. app.<your-zone>."
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
HARBOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="${WORK_DIR:-$PWD/web-build}"
ROWBOAT_REF="${ROWBOAT_REF:-main}"
mkdir -p "$WORK_DIR" && cd "$WORK_DIR"

if [[ ! -d rowboat/.git ]]; then
  log "Fetching rowboatlabs/rowboat ($ROWBOAT_REF)"
  git init -q rowboat && git -C rowboat remote add origin https://github.com/rowboatlabs/rowboat.git
else
  log "Updating rowboat ($ROWBOAT_REF)"
fi
# Fetch by ref so a full commit SHA works as well as a branch or tag.
git -C rowboat fetch -q --depth 1 origin "$ROWBOAT_REF" || die "can't fetch rowboat at $ROWBOAT_REF"
git -C rowboat checkout -q --force FETCH_HEAD
# Contract check: everything this deploy relies on must exist at the pinned commit.
rowboat_contract() {
  local missing=0 p
  for p in apps/harbor/Dockerfile apps/harbor/packages/protocol apps/harbor/examples/echo-agent.mjs apps/x/apps/renderer/package.json; do
    [[ -e "rowboat/$p" ]] || { warn "rowboat contract: $p is missing at $ROWBOAT_REF"; missing=1; }
  done
  grep -q '"build:web"' rowboat/apps/x/apps/renderer/package.json 2>/dev/null || { warn "rowboat contract: renderer has no build:web script"; missing=1; }
  if [[ "$ROWBOAT_REF" =~ ^[0-9a-f]{40}$ && "$(git -C rowboat rev-parse HEAD)" != "$ROWBOAT_REF" ]]; then
    warn "rowboat contract: checked out $(git -C rowboat rev-parse HEAD), expected $ROWBOAT_REF"; missing=1
  fi
  [[ "$ROWBOAT_REF" =~ ^[0-9a-f]{40}$ ]] || warn "ROWBOAT_REF=$ROWBOAT_REF is not a commit SHA — this deploy is not pinned"
  [[ $missing -eq 0 ]] || die "rowboat at $ROWBOAT_REF breaks the deploy contract — keep the previous ROWBOAT_REF"
  log "rowboat contract OK at $(git -C rowboat rev-parse --short HEAD)"
}
rowboat_contract

log "Building the Spaces web app for https://$APEX_DOMAIN"
(
  cd rowboat/apps/x/apps/renderer
  export VITE_SPACES_APEX_URL="https://$APEX_DOMAIN"
  sh scripts/vercel-install.sh
  sh scripts/vercel-build.sh
)
DIST="$WORK_DIR/rowboat/apps/x/apps/renderer/dist-web"
[[ -f "$DIST/web.html" ]] || die "build produced no web.html"
cp "$DIST/web.html" "$DIST/index.html"   # SPA fallback serves index.html
# 18a–18c: the Harbor look (brand kit, Night HUD theme, glow), applied after the build; Rowboat's source is untouched.
node "$HARBOR_DIR/web-theme/apply.mjs" "$DIST" || die "couldn't apply the Harbor look (web-theme/apply.mjs)"

# Same headers as Rowboat's vercel.json, with connect-src pointed at this deployment.
cat > "$DIST/_headers" <<HDR
/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://$APEX_DOMAIN https://*.$APEX_DOMAIN wss://*.$APEX_DOMAIN https://*.supabase.co; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(self), geolocation=()

/assets/*
  Cache-Control: public, max-age=31536000, immutable
HDR

cat > "$WORK_DIR/wrangler.toml" <<TOML
name = "harbor-spaces-web"
compatibility_date = "2026-03-01"
routes = [ { pattern = "$WEB_DOMAIN", custom_domain = true } ]

[assets]
directory = "$DIST"
not_found_handling = "single-page-application"
TOML

log "Deploying to https://$WEB_DOMAIN"
npx -y wrangler@4 deploy --config "$WORK_DIR/wrangler.toml"
log "Spaces web app: https://$WEB_DOMAIN"
