#!/usr/bin/env bash
# Harbor → Cloudflare Workers + Containers, one-shot deploy.
# Runs on a CI runner (Linux + Docker) or in Termux on Android.
#
# Required env:
#   CLOUDFLARE_API_TOKEN   token with Workers Scripts, Containers, Hyperdrive,
#                          Workers Routes (+ DNS:Edit for auto DNS) permissions
#   CLOUDFLARE_ACCOUNT_ID
#   APEX_DOMAIN            e.g. spaces.example.com (orgs become <slug>.spaces.example.com)
#   ZONE_NAME              the Cloudflare zone that contains APEX_DOMAIN, e.g. example.com
#   AUTH_ISSUER            your OIDC issuer URL (Harbor's authorization server)
#   AUTH_PUBLISHABLE_KEY   the AS publishable key Harbor's consent page uses
#   NEON_POOLED_URL        Neon pooled string (host contains "-pooler"); the container uses it
#   NEON_DIRECT_URL        Neon direct string; Hyperdrive uses it (skip if HYPERDRIVE_ID is set)
#
# Optional env:
#   HYPERDRIVE_ID          reuse an existing Hyperdrive config instead of creating one
#   HARBOR_IMAGE           prebuilt image (registry.cloudflare.com/<acct>/harbor:<tag>); required where Docker is unavailable (Termux)
#   HARBOR_INTERNAL_KEY  HARBOR_INTEGRATION_KEY  HARBOR_WEB_ORIGINS  HARBOR_WEB_APP_URL
#   BLOBS_S3_BUCKET  BLOBS_S3_ENDPOINT  BLOBS_S3_ACCESS_KEY_ID  BLOBS_S3_SECRET_ACCESS_KEY   (R2 via its S3 API)
#   ACCESS_TEAM_DOMAIN  ACCESS_AUD   enable the Worker-side Zero Trust JWT check
#   AGENT_ORG  AGENT_KEY  GEMINI_API_KEY   the group agent (org slug, its rbk_ key, optional Gemini key)
#   WORK_DIR               default: ./harbor-edge
#   ROWBOAT_REF            git ref to deploy, default: main
#   SKIP_DNS=1             don't create proxied DNS records
set -euo pipefail

log()  { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

# ── 0. Termux: hop into a glibc Ubuntu (wrangler's workerd/esbuild need glibc) ──
if [[ -n "${TERMUX_VERSION:-}" || "${PREFIX:-}" == *com.termux* ]] && [[ -z "${HARBOR_IN_PROOT:-}" ]]; then
  log "Termux detected — running the deploy inside proot-distro Ubuntu"
  [[ -n "${HARBOR_IMAGE:-}" ]] || die "Docker can't run on Android. Build the image once on a CI runner (this script, or:
    npx wrangler containers build rowboat/apps/harbor -t harbor:<tag> --push)
  then re-run here with HARBOR_IMAGE=registry.cloudflare.com/<account-id>/harbor:<tag>"
  pkg install -y proot-distro >/dev/null
  proot-distro login ubuntu -- true >/dev/null 2>&1 || proot-distro install ubuntu
  ENV_FILE="$(dirname "$SCRIPT_PATH")/.harbor-env"
  umask 077
  : > "$ENV_FILE"
  for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APEX_DOMAIN ZONE_NAME AUTH_ISSUER AUTH_PUBLISHABLE_KEY \
           NEON_POOLED_URL NEON_DIRECT_URL HYPERDRIVE_ID HARBOR_IMAGE HARBOR_INTERNAL_KEY HARBOR_INTEGRATION_KEY \
           HARBOR_WEB_ORIGINS HARBOR_WEB_APP_URL BLOBS_S3_BUCKET BLOBS_S3_ENDPOINT BLOBS_S3_ACCESS_KEY_ID \
           BLOBS_S3_SECRET_ACCESS_KEY ACCESS_TEAM_DOMAIN ACCESS_AUD AGENT_ORG AGENT_KEY GEMINI_API_KEY WORK_DIR ROWBOAT_REF SKIP_DNS; do
    [[ -n "${!v:-}" ]] && printf 'export %s=%q\n' "$v" "${!v}" >> "$ENV_FILE"
  done
  trap 'rm -f "$ENV_FILE"' EXIT
  HOST_DIR="$(dirname "$SCRIPT_PATH")"
  proot-distro login ubuntu --bind "$HOST_DIR:/harbor-host" -- \
    bash -c "export HARBOR_IN_PROOT=1; source /harbor-host/.harbor-env; cd /harbor-host; bash /harbor-host/$(basename "$SCRIPT_PATH")"
  exit $?
fi

# ── 1. Inputs ───────────────────────────────────────────────────────────────
for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID APEX_DOMAIN ZONE_NAME AUTH_ISSUER AUTH_PUBLISHABLE_KEY NEON_POOLED_URL; do
  [[ -n "${!v:-}" ]] || die "$v is required (see the header of this script)"
done
[[ -n "${HYPERDRIVE_ID:-}" || -n "${NEON_DIRECT_URL:-}" ]] || die "set NEON_DIRECT_URL (to create Hyperdrive) or HYPERDRIVE_ID"
[[ "$NEON_POOLED_URL" == *-pooler* ]] || warn "NEON_POOLED_URL has no '-pooler' host — the container will hold direct Neon connections"
[[ "$APEX_DOMAIN" == *"$ZONE_NAME" ]] || die "APEX_DOMAIN ($APEX_DOMAIN) must sit inside ZONE_NAME ($ZONE_NAME)"
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
WORK_DIR="${WORK_DIR:-$PWD/harbor-edge}"
ROWBOAT_REF="${ROWBOAT_REF:-main}"

# ── 2. Toolchain ────────────────────────────────────────────────────────────
need_node() { command -v node >/dev/null && [[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]]; }
if ! command -v git >/dev/null || ! need_node || ! command -v curl >/dev/null; then
  if command -v apt-get >/dev/null; then
    log "Installing git, curl, Node.js 22"
    SUDO=""; [[ $EUID -ne 0 ]] && SUDO="sudo"
    $SUDO apt-get update -qq && $SUDO apt-get install -y -qq git curl ca-certificates >/dev/null
    if ! need_node; then
      curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO bash - >/dev/null
      $SUDO apt-get install -y -qq nodejs >/dev/null
    fi
  else
    die "need git, curl and Node.js >= 20 on PATH"
  fi
fi

# ── 3. Clone rowboat ────────────────────────────────────────────────────────
mkdir -p "$WORK_DIR/src"
cd "$WORK_DIR"
if [[ -d rowboat/.git ]]; then
  log "Updating rowboat ($ROWBOAT_REF)"
  git -C rowboat fetch --depth 1 origin "$ROWBOAT_REF" && git -C rowboat checkout -q FETCH_HEAD
else
  log "Cloning rowboatlabs/rowboat ($ROWBOAT_REF)"
  git clone --depth 1 --branch "$ROWBOAT_REF" https://github.com/rowboatlabs/rowboat.git rowboat
fi
[[ -f rowboat/apps/harbor/Dockerfile ]] || die "rowboat/apps/harbor/Dockerfile not found — repo layout changed?"
ROWBOAT_SHA="$(git -C rowboat rev-parse --short HEAD)"

# ── 4. Write project files ──────────────────────────────────────────────────
log "Writing wrangler.toml, src/worker.ts, src/agent.ts, package.json, tsconfig.json"
cat > wrangler.toml <<'HARBOR_EOF'
# Harbor (rowboatlabs/rowboat/apps/harbor) on Cloudflare Workers + Containers
#
# Placeholders (__LIKE_THIS__) are filled in by setup.sh. If you edit by hand,
# replace every one before `wrangler deploy`.
#
# Topology:
#   client ──TLS──▶ Worker (this file) ──DO stub──▶ HarborContainer (Node 22, :4272)
#                     │                                   │
#                     └─ Hyperdrive "DATABASE" (edge)     └─ Neon pooler (DATABASE_URL secret)

name = "harbor-edge"
main = "src/worker.ts"
compatibility_date = "2026-03-01"
compatibility_flags = ["nodejs_compat"]
upload_source_maps = true
workers_dev = true

# Harbor resolves the org from the hostname: the apex serves "create org / my
# orgs", every org lives at <slug>.<apex>. Both patterns must route here, and
# both need proxied DNS records (setup.sh creates them when it has an API token).
# Use a hostname Universal SSL covers: a wildcard one level below the zone
# (*.zone.com) is free; two levels (*.harbor.zone.com) needs Advanced Certificate Manager.
routes = [
  { pattern = "__APEX_DOMAIN__/*", zone_name = "__ZONE_NAME__" },
  { pattern = "*.__APEX_DOMAIN__/*", zone_name = "__ZONE_NAME__" },
]

[observability]
enabled = true

[vars]
PORT = "4272"
AUTH_PUBLISHABLE_KEY = "__AUTH_PUBLISHABLE_KEY__"
APEX_DOMAIN = "__APEX_DOMAIN__"
AUTH_ISSUER = "__AUTH_ISSUER__"
# Harbor's pg pool ceiling. Keep it below your Neon plan's pooler limit.
DATABASE_POOL_MAX = "5"
# Optional: the Spaces web app's origin(s), comma-separated, and its URL.
HARBOR_WEB_ORIGINS = ""
HARBOR_WEB_APP_URL = ""
# Optional edge-side Zero Trust check (defence in depth behind an Access app).
# Empty ACCESS_TEAM_DOMAIN = check disabled.
ACCESS_TEAM_DOMAIN = ""
ACCESS_AUD = ""
ACCESS_PROTECTED_PATHS = "/internal,/_edge/db"
ACCESS_PROTECT_APEX = "false"
# The group's agent (src/agent.ts): the org slug it lives in, and its model.
# Off until the AGENT_KEY secret is set. GEMINI_API_KEY (secret) switches it to Gemini.
AGENT_ORG = ""
AGENT_MODEL = "@cf/google/gemma-4-26b-a4b-it"

# Secrets, set with `wrangler secret put` or `wrangler secret bulk` and never kept in this file:
#   DATABASE_URL            Neon *pooled* connection string (…-pooler.….neon.tech, sslmode=require)
#   HARBOR_INTERNAL_KEY     bearer for GET /internal/stats and /_edge/db (optional)
#   HARBOR_INTEGRATION_KEY  64 hex chars, `openssl rand -hex 32` (optional)
#   BLOBS_S3_BUCKET / BLOBS_S3_ENDPOINT / BLOBS_S3_ACCESS_KEY_ID / BLOBS_S3_SECRET_ACCESS_KEY
#                           R2 via its S3 API, for uploads (optional; uploads are refused without it)
#   AGENT_KEY               the group agent's rbk_ key (optional; agent off without it)
#   GEMINI_API_KEY          use Gemini instead of Workers AI for the agent (optional)

# Edge connection pooling for queries made *from the Worker*. The container
# cannot use this binding: Hyperdrive only works inside the Workers runtime.
[[hyperdrive]]
binding = "DATABASE"
id = "__HYPERDRIVE_ID__"

[[containers]]
class_name = "HarborContainer"
image = "./rowboat/apps/harbor/Dockerfile"
# The Dockerfile COPYs pnpm-workspace.yaml etc. relative to apps/harbor.
image_build_context = "./rowboat/apps/harbor"
# Harbor keeps its live fan-out hub in process memory, so exactly one instance.
# More instances would split WebSocket subscribers across hubs.
max_instances = 1
# Requested spec was 512 MB / 1 vCPU, but custom types need >= 3 GiB per vCPU.
# This is the smallest valid 1-vCPU shape; the Node heap is still capped at
# 512 MB via NODE_OPTIONS (see src/worker.ts). Cheaper option: instance_type = "basic"
# (1/4 vCPU, 1 GiB).
instance_type = { vcpu = 1, memory_mib = 3072, disk_mb = 4000 }

[[durable_objects.bindings]]
name = "HARBOR"
class_name = "HarborContainer"

# The group agent's single brain: answers each @mention exactly once.
[[durable_objects.bindings]]
name = "AGENT_BRAIN"
class_name = "AgentBrain"

# Workers AI: the agent's default model (free daily allowance on this account).
[ai]
binding = "AI"

[exports.HarborContainer]
type = "durable-object"
storage = "sqlite"

[exports.AgentBrain]
type = "durable-object"
storage = "sqlite"
HARBOR_EOF

cat > src/worker.ts <<'HARBOR_EOF'
/**
 * Harbor edge gateway: a reverse proxy Worker in front of the Harbor container.
 *
 *   /v1/live   WebSocket upgrade → container (101 + socket passed through untouched)
 *   /mcp       MCP streamable HTTP (POST + SSE) → container, streamed, never buffered
 *   /*         everything else (REST /v1/*, apex org admin, OAuth consent) → container
 *   /_edge/*   answered by the Worker itself (health, Hyperdrive probe)
 *
 * Harbor picks the org from the hostname (<slug>.<APEX_DOMAIN>). The container
 * sees the request arrive on localhost, so the Worker stamps X-Forwarded-Host
 * and X-Forwarded-Proto. Harbor trusts both (deployment.ts, origin.ts, ws.ts),
 * so org resolution and self-described URLs (MCP and OAuth metadata) stay correct.
 */
import { Container, getContainer } from "@cloudflare/containers";
import { Client } from "pg";
import { AgentBrain } from "./agent";

export { AgentBrain };

export interface Env {
  HARBOR: DurableObjectNamespace<HarborContainer>;
  DATABASE: Hyperdrive;
  AI: Ai;
  AGENT_BRAIN: DurableObjectNamespace<AgentBrain>;

  // vars
  PORT: string;
  AUTH_PUBLISHABLE_KEY: string;
  APEX_DOMAIN: string;
  AUTH_ISSUER: string;
  DATABASE_POOL_MAX?: string;
  HARBOR_WEB_ORIGINS?: string;
  HARBOR_WEB_APP_URL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_PROTECTED_PATHS?: string;
  ACCESS_PROTECT_APEX?: string;

  // secrets
  DATABASE_URL: string;
  HARBOR_INTERNAL_KEY?: string;
  HARBOR_INTEGRATION_KEY?: string;
  BLOBS_S3_BUCKET?: string;
  BLOBS_S3_ENDPOINT?: string;
  BLOBS_S3_ACCESS_KEY_ID?: string;
  BLOBS_S3_SECRET_ACCESS_KEY?: string;

  // the group's agent (src/agent.ts); off unless AGENT_KEY and AGENT_ORG are set
  AGENT_KEY?: string;
  AGENT_ORG?: string;
  AGENT_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

/** Harbor holds its live hub in memory, so every request goes to one instance. */
const INSTANCE = "harbor-primary";

/** Drop unset/empty values so Harbor's `process.env.X ?? default` logic still applies. */
function compact(vars: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) if (v !== undefined && v !== "") out[k] = v;
  return out;
}

export class HarborContainer extends Container<Env> {
  defaultPort = 4272;
  // Long idle window: an open /v1/live socket or MCP SSE stream keeps it awake
  // anyway; this only decides how fast an idle Harbor goes to sleep.
  sleepAfter = "6h";
  // Outbound is required: Neon, the OIDC issuer's JWKS, R2/S3, platform agents.
  enableInternet = true;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.defaultPort = Number(env.PORT || 4272);
    this.envVars = compact({
      HARBOR_MODE: "deployment",
      NODE_ENV: "production",
      // Holds the Node heap to the 512 MB the deployment was sized for.
      NODE_OPTIONS: "--max-old-space-size=512",
      PORT: String(this.defaultPort),
      DATABASE_URL: env.DATABASE_URL,
      DATABASE_POOL_MAX: env.DATABASE_POOL_MAX,
      APEX_DOMAIN: env.APEX_DOMAIN,
      AUTH_ISSUER: env.AUTH_ISSUER,
      AUTH_PUBLISHABLE_KEY: env.AUTH_PUBLISHABLE_KEY,
      HARBOR_WEB_ORIGINS: env.HARBOR_WEB_ORIGINS,
      HARBOR_WEB_APP_URL: env.HARBOR_WEB_APP_URL,
      HARBOR_INTERNAL_KEY: env.HARBOR_INTERNAL_KEY,
      HARBOR_INTEGRATION_KEY: env.HARBOR_INTEGRATION_KEY,
      BLOBS_S3_BUCKET: env.BLOBS_S3_BUCKET,
      BLOBS_S3_ENDPOINT: env.BLOBS_S3_ENDPOINT,
      BLOBS_S3_REGION: env.BLOBS_S3_BUCKET ? "auto" : undefined,
      BLOBS_S3_FORCE_PATH_STYLE: env.BLOBS_S3_BUCKET ? "1" : undefined,
      BLOBS_S3_ACCESS_KEY_ID: env.BLOBS_S3_ACCESS_KEY_ID,
      BLOBS_S3_SECRET_ACCESS_KEY: env.BLOBS_S3_SECRET_ACCESS_KEY,
    });
  }

  override onStart(): void {
    console.log(JSON.stringify({ msg: "harbor container started", port: this.defaultPort }));
  }

  override onError(error: unknown): never {
    console.error(JSON.stringify({ msg: "harbor container error", error: String(error) }));
    throw error;
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/_edge/health") {
      return Response.json({ ok: true, edge: true, at: new Date().toISOString() });
    }

    const denied = await enforceAccess(request, env, url);
    if (denied) return denied;

    if (url.pathname === "/_edge/db") return dbProbe(request, env);

    if (request.method === "POST" && url.pathname === "/v1/orgs" && url.hostname === env.APEX_DOMAIN) {
      return proxyToHarbor(await withOrgSlug(request), env, url);
    }

    // A posted message (app/REST) or any MCP call may have @mentioned the agent:
    // nudge it after the response is on its way. Never touches the response.
    const mayMention =
      request.method === "POST" && (url.pathname === "/mcp" || /^\/v1\/spaces\/[^/]+\/messages$/.test(url.pathname));
    if (mayMention && env.AGENT_KEY && env.AGENT_ORG && url.hostname === `${env.AGENT_ORG}.${env.APEX_DOMAIN}`) {
      const response = await proxyToHarbor(request, env, url);
      if (response.ok) ctx.waitUntil(env.AGENT_BRAIN.get(env.AGENT_BRAIN.idFromName("brain")).kick().catch(() => {}));
      return response;
    }

    return proxyToHarbor(request, env, url);
  },
} satisfies ExportedHandler<Env>;

// ── org creation shim ───────────────────────────────────────────────────────
//
// Harbor's POST /v1/orgs requires {name, slug}, but the Spaces web app sends
// only {name} (upstream version skew). When slug is missing, derive one from
// the name with Harbor's own rule: /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.

const RESERVED_SLUGS = new Set([
  "www", "api", "app", "apex", "internal", "admin", "mail", "smtp", "ftp",
  "auth", "oauth", "consent", "status", "docs", "help", "support", "billing",
]);

export function slugify(name: string): string {
  let slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  if (!slug) slug = "team";
  if (RESERVED_SLUGS.has(slug)) slug = `${slug}-team`;
  return slug;
}

async function withOrgSlug(request: Request): Promise<Request> {
  let body: Record<string, unknown>;
  try {
    body = (await request.clone().json()) as Record<string, unknown>;
  } catch {
    return request; // not JSON: let Harbor answer
  }
  if (typeof body.slug === "string" && body.slug.trim() !== "") return request;
  if (typeof body.name !== "string") return request;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, slug: slugify(body.name) }),
  });
}

// ── proxy ───────────────────────────────────────────────────────────────────

async function proxyToHarbor(request: Request, env: Env, url: URL): Promise<Response> {
  const isUpgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";

  // Harbor only accepts upgrades on /v1/live (ws.ts). Reject others at the edge
  // so they never wake the container.
  if (isUpgrade && url.pathname !== "/v1/live") {
    return new Response("WebSocket upgrades are only served on /v1/live", { status: 426 });
  }

  // Copy the request as-is (method, body stream, Upgrade/Connection,
  // Sec-WebSocket-*, Origin, Authorization, cookies) and add forwarding headers.
  const headers = new Headers(request.headers);
  headers.set("X-Forwarded-Host", url.host);
  headers.set("X-Forwarded-Proto", "https");
  const clientIp = request.headers.get("CF-Connecting-IP");
  if (clientIp) headers.set("X-Forwarded-For", clientIp);

  const upstream = new Request(request, { headers });

  try {
    // Return the container's Response object unchanged. Rebuilding it would
    // drop `webSocket` on a 101 and buffer MCP's SSE stream.
    return await getContainer(env.HARBOR, INSTANCE).fetch(upstream);
  } catch (err) {
    console.error(JSON.stringify({ msg: "container fetch failed", path: url.pathname, error: String(err) }));
    return Response.json(
      { code: "unavailable", message: "Harbor is starting or unavailable", retryable: true },
      { status: 503, headers: { "Retry-After": "5" } },
    );
  }
}

// ── Hyperdrive probe (edge pooling health) ──────────────────────────────────

async function dbProbe(request: Request, env: Env): Promise<Response> {
  if (!env.HARBOR_INTERNAL_KEY || request.headers.get("Authorization") !== `Bearer ${env.HARBOR_INTERNAL_KEY}`) {
    return new Response("Not found", { status: 404 });
  }
  const started = Date.now();
  const client = new Client({ connectionString: env.DATABASE.connectionString });
  try {
    await client.connect();
    const { rows } = await client.query("select now() as now, current_database() as db");
    return Response.json({ ok: true, via: "hyperdrive", ms: Date.now() - started, ...rows[0] });
  } catch (err) {
    return Response.json({ ok: false, via: "hyperdrive", error: String(err) }, { status: 502 });
  } finally {
    await client.end().catch(() => {});
  }
}

// ── Zero Trust (Cloudflare Access) JWT check ────────────────────────────────
//
// An Access application on the hostname is enforced by Cloudflare before the
// Worker runs. This check is the second lock: it rejects requests that reach
// the Worker without a valid Access token (workers.dev, a misconfigured
// policy). Scope is deliberately narrow: /mcp, /v1/live and the OAuth
// endpoints must stay reachable by mobile MCP clients, which authenticate with
// Harbor's own OIDC tokens and can't complete an Access login.

type Jwk = JsonWebKey & { kid: string };
let jwksCache: { keys: Jwk[]; fetchedAt: number } | undefined;

function needsAccess(env: Env, url: URL): boolean {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  const paths = (env.ACCESS_PROTECTED_PATHS ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (paths.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return true;
  return env.ACCESS_PROTECT_APEX === "true" && url.hostname === env.APEX_DOMAIN;
}

async function enforceAccess(request: Request, env: Env, url: URL): Promise<Response | undefined> {
  if (!needsAccess(env, url)) return undefined;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return new Response("Forbidden: Cloudflare Access token missing", { status: 403 });
  try {
    await verifyAccessJwt(token, env);
    return undefined;
  } catch (err) {
    return new Response(`Forbidden: ${String(err instanceof Error ? err.message : err)}`, { status: 403 });
  }
}

function b64urlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function accessKeys(env: Env, force = false): Promise<Jwk[]> {
  if (!force && jwksCache && Date.now() - jwksCache.fetchedAt < 10 * 60_000) return jwksCache.keys;
  const team = env.ACCESS_TEAM_DOMAIN!.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs fetch failed (${res.status})`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyAccessJwt(token: string, env: Env): Promise<void> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("malformed token");
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h))) as { kid?: string; alg?: string };
  if (header.alg !== "RS256") throw new Error("unexpected alg");

  let jwk = (await accessKeys(env)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await accessKeys(env, true)).find((k) => k.kid === header.kid); // key rotation
  if (!jwk) throw new Error("unknown signing key");

  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("bad signature");

  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(p))) as { aud?: string | string[]; exp?: number; nbf?: number };
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error("audience mismatch");
  if (!claims.exp || claims.exp < now) throw new Error("token expired");
  if (claims.nbf && claims.nbf > now + 60) throw new Error("token not yet valid");
}
HARBOR_EOF

cat > src/agent.ts <<'HARBOR_EOF'
/**
 * The group's own agent: a Harbor agent member that answers @mentions.
 *
 * It follows Harbor's agent contract (SPEC.md §8, CONTRACT.md "Agent
 * invocations"; the reference is rowboat/apps/harbor/examples/echo-agent.mjs):
 * list pending invocations → ack → read the thread → reply in the thread →
 * report done. One Durable Object handles every invocation, so a mention is
 * answered exactly once even when several kicks arrive together.
 *
 * Nothing polls on a timer: the gateway kicks the agent when a message or an
 * MCP call goes through it (a timer would keep the Harbor container awake).
 * A failed kick is caught by the next one; a 2-minute alarm re-sweeps once
 * after each kick as a safety net.
 *
 * The model is Workers AI (free daily allowance) unless GEMINI_API_KEY is set,
 * then Gemini. Whoever owns this Cloudflare / Google account pays; the person
 * who @mentions the agent pays nothing.
 */
import { DurableObject } from "cloudflare:workers";
import { getContainer } from "@cloudflare/containers";
import type { Env } from "./worker";

const INSTANCE = "harbor-primary";
const DEFAULT_WORKERS_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";
const THREAD_WINDOW = 40;
const STALE_WORKING_MS = 10 * 60_000;

type Member = { id: string; displayName: string; kind?: string };
type Message = { id: string; author: { memberId: string }; body: string; deletedAt?: string };
type Invocation = {
  id: string;
  state: string;
  conversation: { spaceId: string; threadRootId: string };
  trigger: { messageId: string; authorId: string; body: string };
  where: { spaceKind: string; spaceName: string };
  answers?: string;
  updatedAt: string;
};
type ChatTurn = { role: "user" | "assistant"; content: string };

/** Mention tokens → readable "@Name" (what the model sees). */
const plain = (body: string) =>
  body
    .replace(/\[@([^\]]+)\]\(#member:[^)]+\)/g, "@$1")
    .replace(/\[@here\]\(#here\)/g, "@here")
    .replace(/\[#([^\]]+)\]\(#space:[^)]+\)/g, "#$1");

export class AgentBrain extends DurableObject<Env> {
  private sweeping: Promise<void> | null = null;
  private again = false;
  private me: Member | null = null;
  private names = new Map<string, string>();

  /** Called by the gateway after traffic that may have mentioned the agent. */
  async kick(): Promise<void> {
    if (!this.env.AGENT_KEY || !this.env.AGENT_ORG) return;
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null) await this.ctx.storage.setAlarm(Date.now() + 2 * 60_000);
    await this.sweep();
  }

  async alarm(): Promise<void> {
    await this.sweep();
  }

  /** Coalesces overlapping kicks into one pass plus at most one follow-up. */
  private async sweep(): Promise<void> {
    if (this.sweeping) {
      this.again = true;
      return this.sweeping;
    }
    this.sweeping = (async () => {
      do {
        this.again = false;
        try {
          await this.sweepOnce();
        } catch (err) {
          console.error(JSON.stringify({ msg: "agent sweep failed", error: String(err) }));
        }
      } while (this.again);
    })().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  private async sweepOnce(): Promise<void> {
    const { invocations } = (await this.harbor("GET", "/v1/agent/invocations")) as { invocations: Invocation[] };
    for (const inv of invocations) {
      if (inv.state === "pending") {
        await this.handle(inv);
      } else if (inv.state === "working" && Date.now() - Date.parse(inv.updatedAt) > STALE_WORKING_MS) {
        // A turn a previous run acknowledged and never finished: release the thread.
        await this.report(inv.id, { state: "failed", error: "The agent restarted before finishing this." }).catch(() => {});
      }
    }
  }

  private async handle(inv: Invocation): Promise<void> {
    const key = `done:${inv.id}`;
    if (await this.ctx.storage.get(key)) return;

    try {
      // Sweeps run one at a time, so ack-then-mark can't double-handle.
      await this.harbor("POST", `/v1/agent/invocations/${inv.id}/ack`);
      await this.ctx.storage.put(key, Date.now());
      // This agent never waits on a person, so an "answer" has nothing to resume.
      if (inv.answers) return void (await this.report(inv.id, { state: "done" }));

      await this.report(inv.id, { state: "working", activity: "Reading the thread" });
      const me = await this.self();
      const { spaceId, threadRootId } = inv.conversation;
      const thread = (await this.harbor(
        "GET",
        `/v1/spaces/${spaceId}/threads/${threadRootId}?limit=${THREAD_WINDOW}`,
      )) as { root: Message; messages: Message[] };
      await this.loadNames();

      const history: ChatTurn[] = [];
      for (const m of [thread.root, ...thread.messages]) {
        if (!m || m.deletedAt || !m.body) continue;
        if (m.author.memberId === me.id) history.push({ role: "assistant", content: plain(m.body) });
        else history.push({ role: "user", content: `${this.names.get(m.author.memberId) ?? "Someone"}: ${plain(m.body)}` });
      }
      // The triggering message is always last, even if the window cut it off.
      if (!history.length || !history[history.length - 1]!.content.endsWith(plain(inv.trigger.body))) {
        history.push({ role: "user", content: `${this.names.get(inv.trigger.authorId) ?? "Someone"}: ${plain(inv.trigger.body)}` });
      }

      await this.report(inv.id, { state: "working", activity: "Thinking" });
      const system = [
        `You are ${me.displayName}, an AI teammate in a shared workspace (Rowboat Spaces) used by a small team building a product MVP.`,
        `You are replying in a thread in "${inv.where.spaceName}". Messages from people are prefixed with their name.`,
        "Be direct and useful: answer the question, propose next steps, draft text, break work into sprint tasks, or summarize the thread when asked.",
        "Keep replies short enough to read on a phone unless asked for detail. Use Markdown lists and headings sparingly.",
        "Never invent facts about the team's work; if something isn't in the thread, say what you'd need.",
        "Don't write @mentions of people; just use their names.",
      ].join("\n");

      const reply = (await this.complete(system, history)).trim() || "I couldn't come up with a reply to that.";
      await this.harbor("POST", `/v1/spaces/${spaceId}/messages`, {
        threadRoot: threadRootId,
        body: reply.slice(0, 60_000),
        actingMode: "direct",
      });
      await this.report(inv.id, { state: "done" });
    } catch (err) {
      console.error(JSON.stringify({ msg: "agent invocation failed", invocation: inv.id, error: String(err) }));
      await this.report(inv.id, { state: "failed", error: String(err).slice(0, 900) }).catch(() => {});
    }
  }

  // ── model ──────────────────────────────────────────────────────────────────

  private async complete(system: string, history: ChatTurn[]): Promise<string> {
    if (this.env.GEMINI_API_KEY) return this.gemini(system, history);
    const model = this.env.AGENT_MODEL || DEFAULT_WORKERS_AI_MODEL;
    const out = (await this.env.AI.run(model as Parameters<Ai["run"]>[0], {
      messages: [{ role: "system", content: system }, ...history],
      max_tokens: 1200,
    } as never)) as { response?: string; choices?: { message?: { content?: string } }[] };
    return out.response ?? out.choices?.[0]?.message?.content ?? "";
  }

  private async gemini(system: string, history: ChatTurn[]): Promise<string> {
    const model = this.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: history.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] })),
        generationConfig: { maxOutputTokens: 1200 },
      }),
    });
    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${json.error?.message ?? "request failed"}`);
    return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  }

  // ── Harbor ─────────────────────────────────────────────────────────────────

  private async self(): Promise<Member> {
    if (!this.me) this.me = ((await this.harbor("GET", "/v1/me")) as { member: Member }).member;
    return this.me;
  }

  private async loadNames(): Promise<void> {
    const { members } = (await this.harbor("GET", "/v1/members")) as { members: Member[] };
    for (const m of members) this.names.set(m.id, m.displayName);
  }

  private report(id: string, update: Record<string, unknown>) {
    return this.harbor("POST", `/v1/agent/invocations/${id}/update`, update);
  }

  /** Straight to the container (no public round trip), as the agent, on its org's host. */
  private async harbor(method: string, path: string, body?: unknown): Promise<unknown> {
    const host = `${this.env.AGENT_ORG}.${this.env.APEX_DOMAIN}`;
    const res = await getContainer(this.env.HARBOR, INSTANCE).fetch(
      new Request(`https://${host}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.env.AGENT_KEY}`,
          "content-type": "application/json",
          "x-forwarded-host": host,
          "x-forwarded-proto": "https",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
    return json;
  }
}
HARBOR_EOF

cat > package.json <<'HARBOR_EOF'
{
  "name": "harbor-edge",
  "private": true,
  "type": "module",
  "scripts": {
    "deploy": "wrangler deploy",
    "typecheck": "tsc --noEmit",
    "tail": "wrangler tail"
  },
  "dependencies": {
    "@cloudflare/containers": "^0.3.7",
    "pg": "^8.16.3"
  },
  "devDependencies": {
    "@cloudflare/workers-types": "^5.20261025.1",
    "@types/node": "^26.6.5",
    "@types/pg": "^8.11.0",
    "typescript": "^5.6.0",
    "wrangler": "^4.152.0"
  }
}
HARBOR_EOF

cat > tsconfig.json <<'HARBOR_EOF'
{
  "compilerOptions": {
    "target": "es2022",
    "module": "es2022",
    "moduleResolution": "bundler",
    "lib": ["es2022"],
    "types": ["@cloudflare/workers-types", "node"],
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src"]
}
HARBOR_EOF

# ── 5. Dependencies ─────────────────────────────────────────────────────────
log "Installing dependencies (wrangler, @cloudflare/containers, pg)"
npm install --no-audit --no-fund --loglevel=error

# ── 6. Hyperdrive ───────────────────────────────────────────────────────────
if [[ -z "${HYPERDRIVE_ID:-}" ]]; then
  log "Creating Hyperdrive config 'harbor-neon'"
  if out="$(npx wrangler hyperdrive create harbor-neon --connection-string="$NEON_DIRECT_URL" 2>&1)"; then
    HYPERDRIVE_ID="$(grep -oE '[0-9a-f]{32}' <<<"$out" | head -1)"
  else
    grep -qi "already exists" <<<"$out" || { echo "$out" >&2; die "Hyperdrive create failed"; }
    HYPERDRIVE_ID="$(npx wrangler hyperdrive list 2>/dev/null | grep harbor-neon | grep -oE '[0-9a-f]{32}' | head -1)"
  fi
  [[ -n "$HYPERDRIVE_ID" ]] || die "could not determine the Hyperdrive id — set HYPERDRIVE_ID"
fi
log "Hyperdrive: $HYPERDRIVE_ID"

# ── 7. Fill placeholders ────────────────────────────────────────────────────
esc() { printf '%s' "$1" | sed -e 's/[\/&|]/\\&/g'; }
sed -i.bak \
  -e "s|__APEX_DOMAIN__|$(esc "$APEX_DOMAIN")|g" \
  -e "s|__ZONE_NAME__|$(esc "$ZONE_NAME")|g" \
  -e "s|__AUTH_ISSUER__|$(esc "$AUTH_ISSUER")|g" \
  -e "s|__AUTH_PUBLISHABLE_KEY__|$(esc "$AUTH_PUBLISHABLE_KEY")|g" \
  -e "s|__HYPERDRIVE_ID__|$(esc "$HYPERDRIVE_ID")|g" \
  -e "s|^HARBOR_WEB_ORIGINS = \"\"|HARBOR_WEB_ORIGINS = \"$(esc "${HARBOR_WEB_ORIGINS:-}")\"|" \
  -e "s|^HARBOR_WEB_APP_URL = \"\"|HARBOR_WEB_APP_URL = \"$(esc "${HARBOR_WEB_APP_URL:-}")\"|" \
  -e "s|^ACCESS_TEAM_DOMAIN = \"\"|ACCESS_TEAM_DOMAIN = \"$(esc "${ACCESS_TEAM_DOMAIN:-}")\"|" \
  -e "s|^ACCESS_AUD = \"\"|ACCESS_AUD = \"$(esc "${ACCESS_AUD:-}")\"|" \
  -e "s|^AGENT_ORG = \"\"|AGENT_ORG = \"$(esc "${AGENT_ORG:-}")\"|" \
  wrangler.toml && rm -f wrangler.toml.bak

# Image: build from the Dockerfile where Docker works, else use HARBOR_IMAGE.
if [[ -n "${HARBOR_IMAGE:-}" ]]; then
  log "Using prebuilt image $HARBOR_IMAGE"
  sed -i.bak -e "s|^image = .*|image = \"$(esc "$HARBOR_IMAGE")\"|" -e '/^image_build_context/d' wrangler.toml && rm -f wrangler.toml.bak
elif ! docker info >/dev/null 2>&1; then
  die "Docker isn't available to build rowboat/apps/harbor. Start Docker, or set HARBOR_IMAGE to a prebuilt image."
fi
grep -v '^#' wrangler.toml | grep -q '__[A-Z_]*__' && die "unfilled placeholder left in wrangler.toml"

# ── 8. Typecheck ────────────────────────────────────────────────────────────
log "Typechecking src/worker.ts"
npx tsc --noEmit -p .

# ── 9. Proxied DNS for apex + wildcard (the Worker route answers; 100:: is a placeholder) ──
if [[ -z "${SKIP_DNS:-}" ]]; then
  api() { curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" "$@"; }
  ZONE_ID="$(api "https://api.cloudflare.com/client/v4/zones?name=$ZONE_NAME" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s).result;process.stdout.write(r[0]?.id??"")})' || true)"
  if [[ -n "$ZONE_ID" ]]; then
    for name in "$APEX_DOMAIN" "*.$APEX_DOMAIN"; do
      if api "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records?name=$name" | grep -q '"count":0'; then
        api -X POST "https://api.cloudflare.com/client/v4/zones/$ZONE_ID/dns_records" \
          --data "{\"type\":\"AAAA\",\"name\":\"$name\",\"content\":\"100::\",\"proxied\":true,\"comment\":\"harbor-edge worker route\"}" >/dev/null \
          && log "DNS: created proxied AAAA $name" || warn "DNS: couldn't create $name (token needs Zone:DNS:Edit)"
      else
        log "DNS: $name already exists, leaving it (make sure it's proxied)"
      fi
    done
  else
    warn "DNS: zone $ZONE_NAME not visible to this token — create proxied records for $APEX_DOMAIN and *.$APEX_DOMAIN yourself"
  fi
fi

# ── 10. Deploy (secrets ship with the version, so the container never boots without DATABASE_URL) ──
SECRETS_FILE="$(mktemp)"; chmod 600 "$SECRETS_FILE"; trap 'rm -f "$SECRETS_FILE"' EXIT
node -e '
  const keys = ["HARBOR_INTERNAL_KEY","HARBOR_INTEGRATION_KEY","BLOBS_S3_BUCKET","BLOBS_S3_ENDPOINT","BLOBS_S3_ACCESS_KEY_ID","BLOBS_S3_SECRET_ACCESS_KEY","AGENT_KEY","GEMINI_API_KEY"];
  const out = { DATABASE_URL: process.env.NEON_POOLED_URL };
  for (const k of keys) if (process.env[k]) out[k] = process.env[k];
  require("fs").writeFileSync(process.argv[1], JSON.stringify(out));
' "$SECRETS_FILE"

log "Deploying (rowboat@$ROWBOAT_SHA) — the first container build takes a few minutes"
npx wrangler deploy --secrets-file "$SECRETS_FILE" --containers-rollout immediate

# ── 11. Smoke test ──────────────────────────────────────────────────────────
log "Smoke test"
for _ in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "https://$APEX_DOMAIN/healthz" || true)"
  [[ "$code" == "200" ]] && break
  sleep 5
done
[[ "${code:-}" == "200" ]] && log "Harbor is up: https://$APEX_DOMAIN/healthz" \
  || warn "healthz returned ${code:-nothing} — first boot can be slow; check: npx wrangler tail"

cat <<DONE

  apex     https://$APEX_DOMAIN          (create org, my orgs)
  org      https://<slug>.$APEX_DOMAIN   (REST /v1/*, live wss://<slug>.$APEX_DOMAIN/v1/live)
  MCP      https://<slug>.$APEX_DOMAIN/mcp   ← add this as a connector on mobile
  edge     https://$APEX_DOMAIN/_edge/health
  logs     cd $WORK_DIR && npx wrangler tail

DONE
