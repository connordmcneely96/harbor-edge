#!/usr/bin/env bash
# Builds Rowboat's Spaces web app (rowboat/apps/x/apps/renderer, "build:web")
# against this Harbor deployment and serves it from Cloudflare (Workers static
# assets) at https://$WEB_DOMAIN. This is the app you open on your phone.
#
# Required env: CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APEX_DOMAIN WEB_DOMAIN
# Optional:     ROWBOAT_REF (default main), WORK_DIR (default ./web-build)
set -euo pipefail
log() { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APEX_DOMAIN WEB_DOMAIN; do
  [[ -n "${!v:-}" ]] || die "$v is required"
done
[[ "$WEB_DOMAIN" != *".$APEX_DOMAIN" ]] || die "WEB_DOMAIN can't sit under APEX_DOMAIN (Harbor would treat it as an org). Use e.g. app.<your-zone>."
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
WORK_DIR="${WORK_DIR:-$PWD/web-build}"
ROWBOAT_REF="${ROWBOAT_REF:-main}"
mkdir -p "$WORK_DIR" && cd "$WORK_DIR"

if [[ -d rowboat/.git ]]; then
  git -C rowboat fetch --depth 1 origin "$ROWBOAT_REF" && git -C rowboat checkout -q FETCH_HEAD
else
  git clone --depth 1 --branch "$ROWBOAT_REF" https://github.com/rowboatlabs/rowboat.git rowboat
fi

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

# Same headers as Rowboat's vercel.json, with connect-src pointed at this deployment.
cat > "$DIST/_headers" <<HDR
/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://$APEX_DOMAIN https://*.$APEX_DOMAIN wss://*.$APEX_DOMAIN https://*.supabase.co; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()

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
