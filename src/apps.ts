// 639F / 639G: Orbit (tasks) and Open WebUI (chat) run as Cloudflare Containers next to Harbor.
//
// Each app has its own hostname under the apex: ORBIT_HOST (e.g. "orbit") and OPEN_WEBUI_HOST (e.g. "chat").
// The wildcard route and DNS Harbor already has (*.<apex>) send those hostnames here; the Worker hands
// them to the app's container. Empty host = the app is off and nothing wakes.
//
// Data: each app gets its OWN Neon database (ORBIT_DATABASE_URL, OPEN_WEBUI_DATABASE_URL), never Harbor's.
// Files go to R2 through the BLOBS_S3_* keys, each app in its own folder.
// Model: Open WebUI asks this Worker (src/app-models.ts), which calls Workers AI through AI Gateway. No key, no Ollama.
// Each app keeps its own sign-in. Harbor never reads their data except Orbit's read-only MCP tools (mcp.ts).
//
// Images are pinned in apps/*/Dockerfile (Cloudflare can't pull ghcr.io directly, so each starts FROM the pinned image).

import { Container, getContainer } from "@cloudflare/containers";
import { MODELS_BASE, MODELS_HOST, modelsRoute, type ModelsEnv } from "./app-models";

export const APPS_VERSION = "apps-v1";
export const ORBIT_IMAGE_REF = "ghcr.io/coollabsio/orbit:0.6.0";
export const OPEN_WEBUI_IMAGE_REF = "ghcr.io/open-webui/open-webui:v0.13.3-slim";

/** Workers AI models Open WebUI lists. Same open models Harbor's router uses (src/models.ts); no training on data. */
export const OPEN_WEBUI_MODELS = [
  "@cf/openai/gpt-oss-120b",
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/zai-org/glm-5.3-flash",
] as const;
export const OPEN_WEBUI_EMBED_MODEL = "@cf/baai/bge-m3";

export type AppName = "orbit" | "chat";

export interface AppsEnv {
  APEX_DOMAIN: string;
  AI?: Pick<Ai, "run">;
  AI_GATEWAY?: string;
  ORBIT_HOST?: string;
  OPEN_WEBUI_HOST?: string;
  ORBIT_APP_KEY?: string;
  ORBIT_DATABASE_URL?: string;
  OPEN_WEBUI_SECRET_KEY?: string;
  OPEN_WEBUI_DATABASE_URL?: string;
  BLOBS_S3_BUCKET?: string;
  BLOBS_S3_ENDPOINT?: string;
  BLOBS_S3_ACCESS_KEY_ID?: string;
  BLOBS_S3_SECRET_ACCESS_KEY?: string;
  ORBIT?: DurableObjectNamespace<OrbitContainer>;
  OPEN_WEBUI?: DurableObjectNamespace<OpenWebUIContainer>;
}

type Fetch = (req: Request) => Promise<Response>;

function compact(vars: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) if (v !== undefined && v !== "") out[k] = v;
  return out;
}

/**
 * The full hostname for an app, or null when it is off. A bare label ("orbit") becomes "orbit.<apex>".
 * A full name must sit one level under the apex, so the existing *.<apex> route, DNS and free certificate cover it.
 */
export function appHost(env: AppsEnv, app: AppName): string | null {
  const raw = ((app === "orbit" ? env.ORBIT_HOST : env.OPEN_WEBUI_HOST) ?? "").trim().toLowerCase();
  const apex = (env.APEX_DOMAIN ?? "").trim().toLowerCase();
  if (!raw || !apex) return null;
  const label = raw.endsWith(`.${apex}`) ? raw.slice(0, -(apex.length + 1)) : raw;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? `${label}.${apex}` : null;
}

/** Which app (if any) serves this hostname. */
export function appFor(env: AppsEnv, hostname: string): AppName | null {
  const h = hostname.toLowerCase();
  if (h === appHost(env, "orbit")) return "orbit";
  if (h === appHost(env, "chat")) return "chat";
  return null;
}

/** Names (never values) of the settings an app still needs before it can start. */
export function missingFor(env: AppsEnv, app: AppName): string[] {
  const need = app === "orbit"
    ? { ORBIT_APP_KEY: env.ORBIT_APP_KEY, ORBIT_DATABASE_URL: env.ORBIT_DATABASE_URL }
    : { OPEN_WEBUI_SECRET_KEY: env.OPEN_WEBUI_SECRET_KEY, OPEN_WEBUI_DATABASE_URL: env.OPEN_WEBUI_DATABASE_URL };
  const missing = Object.entries(need).filter(([, v]) => !(v ?? "").trim() || v!.startsWith("__")).map(([k]) => k);
  if (!(app === "orbit" ? env.ORBIT : env.OPEN_WEBUI)) missing.push(app === "orbit" ? "ORBIT binding" : "OPEN_WEBUI binding");
  return missing;
}

/** Harbor's R2 bucket is usable only when all four settings exist. */
function hasBucket(env: AppsEnv): boolean {
  return !!(env.BLOBS_S3_BUCKET && env.BLOBS_S3_ENDPOINT && env.BLOBS_S3_ACCESS_KEY_ID && env.BLOBS_S3_SECRET_ACCESS_KEY);
}

/** Orbit reads only ORBIT_* variables and refuses unknown ones, so this list holds documented names only. */
export function orbitEnv(env: AppsEnv): Record<string, string> {
  const host = appHost(env, "orbit");
  const s3 = hasBucket(env);
  return compact({
    ORBIT_ENV: "production",
    ORBIT_BIND: "0.0.0.0",
    ORBIT_PORT: "8080",
    ORBIT_PUBLIC_ORIGIN: host ? `https://${host}` : undefined,
    // The container has no public address: only this Worker reaches it, through Cloudflare's container proxy,
    // whose address is not fixed. So every source is trusted to set X-Forwarded-*; the Worker sets them itself.
    ORBIT_TRUSTED_PROXIES: "0.0.0.0/0,::/0",
    ORBIT_APP_KEY: env.ORBIT_APP_KEY,
    ORBIT_DATABASE_URL: env.ORBIT_DATABASE_URL,
    // The container's disk is wiped when it sleeps, so uploads go to Harbor's R2 bucket, in their own folder.
    // Orbit records this place: to change it later, first set ORBIT_S3_ATTACHMENTS to "false" and let it move the files.
    ORBIT_S3_ENDPOINT: s3 ? env.BLOBS_S3_ENDPOINT : undefined,
    ORBIT_S3_BUCKET: s3 ? env.BLOBS_S3_BUCKET : undefined,
    ORBIT_S3_PREFIX: s3 ? "orbit" : undefined,
    ORBIT_S3_REGION: s3 ? "auto" : undefined,
    ORBIT_S3_ACCESS_KEY_ID: s3 ? env.BLOBS_S3_ACCESS_KEY_ID : undefined,
    ORBIT_S3_SECRET_ACCESS_KEY: s3 ? env.BLOBS_S3_SECRET_ACCESS_KEY : undefined,
    ORBIT_S3_PATH_STYLE: s3 ? "true" : undefined,
    ORBIT_S3_ATTACHMENTS: s3 ? "true" : undefined,
  });
}

export function openWebUIEnv(env: AppsEnv): Record<string, string> {
  const host = appHost(env, "chat");
  const configs = { "0": { enable: true, model_ids: [...OPEN_WEBUI_MODELS] } };
  const s3 = hasBucket(env);
  return compact({
    PORT: "8080",
    WEBUI_URL: host ? `https://${host}` : undefined,
    WEBUI_SECRET_KEY: env.OPEN_WEBUI_SECRET_KEY,
    DATABASE_URL: env.OPEN_WEBUI_DATABASE_URL,
    VECTOR_DB: "pgvector",
    ENABLE_OLLAMA_API: "false",
    OPENAI_API_BASE_URL: MODELS_BASE,
    OPENAI_API_KEY: "harbor", // not a secret: Open WebUI wants some value, and only this container can reach that address
    OPENAI_API_CONFIGS: JSON.stringify(configs),
    RAG_EMBEDDING_ENGINE: "openai",
    RAG_EMBEDDING_MODEL: OPEN_WEBUI_EMBED_MODEL,
    // Open WebUI does not reuse the chat connection for embeddings: unset, it calls OpenAI with no key.
    RAG_OPENAI_API_BASE_URL: MODELS_BASE,
    RAG_OPENAI_API_KEY: "harbor",
    STORAGE_PROVIDER: s3 ? "s3" : undefined,
    S3_BUCKET_NAME: s3 ? env.BLOBS_S3_BUCKET : undefined,
    S3_ENDPOINT_URL: s3 ? env.BLOBS_S3_ENDPOINT : undefined,
    S3_ACCESS_KEY_ID: s3 ? env.BLOBS_S3_ACCESS_KEY_ID : undefined,
    S3_SECRET_ACCESS_KEY: s3 ? env.BLOBS_S3_SECRET_ACCESS_KEY : undefined,
    S3_REGION_NAME: s3 ? "auto" : undefined,
    S3_ADDRESSING_STYLE: s3 ? "path" : undefined,
    S3_KEY_PREFIX: s3 ? "open-webui" : undefined,
    ANONYMIZED_TELEMETRY: "false",
  });
}

export class OrbitContainer extends Container<AppsEnv> {
  defaultPort = 8080;
  sleepAfter = "30m";
  enableInternet = true; // Neon, R2, sign-in providers
  constructor(ctx: DurableObjectState<{}>, env: AppsEnv) {
    super(ctx, env);
    this.envVars = orbitEnv(env);
  }
}

export class OpenWebUIContainer extends Container<AppsEnv> {
  defaultPort = 8080;
  sleepAfter = "30m";
  enableInternet = true; // Neon and R2; the models come through outboundByHost below
  constructor(ctx: DurableObjectState<{}>, env: AppsEnv) {
    super(ctx, env);
    this.envVars = openWebUIEnv(env);
  }
}
// Assigned after the class, not as a static field: the library registers the handler in a setter.
// It needs worker.ts to export ContainerProxy.
OpenWebUIContainer.outboundByHost = {
  [MODELS_HOST]: (request: Request, env: unknown) => modelsRoute(request, env as ModelsEnv, OPEN_WEBUI_MODELS, OPEN_WEBUI_EMBED_MODEL),
};

/** The request as the app should see it: its own https host, the caller's address in X-Forwarded-For. */
export function forwarded(request: Request, host: string): Request {
  const url = new URL(request.url);
  url.protocol = "https:";
  url.host = host;
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-proto", "https");
  headers.set("x-forwarded-host", host);
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) {
    headers.set("x-forwarded-for", ip);
    headers.set("x-real-ip", ip);
  }
  return new Request(url.toString(), new Request(request, { headers }));
}

function setupPage(app: AppName, missing: string[]): Response {
  const name = app === "orbit" ? "Orbit" : "Open WebUI";
  return new Response(
    `⚪ ${name} isn't set up yet.\n\nStill needed (GitHub → Settings → Secrets and variables → Actions):\n${missing.map((m) => `- ${m}`).join("\n")}\n\nThen run "Deploy Harbor".\n`,
    { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } },
  );
}

/** The container library's own words for "not up yet": a slow first start (Open WebUI takes over 20 s) or no free instance. */
const NOT_UP = /^(Failed to start container:|There is no Container instance available)/;

/** True when the container library answered instead of the app. The app's own errors pass through untouched. */
export async function notUpYet(res: Response): Promise<boolean> {
  if (res.status !== 500 && res.status !== 503) return false;
  if (!(res.headers.get("content-type") ?? "").startsWith("text/plain")) return false;
  return NOT_UP.test(await res.clone().text());
}

/**
 * Shown while a sleeping app wakes. A page load gets a page that reloads itself every 8 s, at most 15 times
 * (so a tab left open can't keep restarting a broken app). Anything else gets a plain 503 with Retry-After.
 */
export function wakingPage(app: AppName, request: Request): Response {
  const name = app === "orbit" ? "Orbit" : "Open WebUI";
  const page = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
  const headers = { "content-type": `text/${page ? "html" : "plain"}; charset=utf-8`, "cache-control": "no-store", "retry-after": "8" };
  if (!page) return new Response(`🟡 ${name} is waking up. Try again in a few seconds.\n`, { status: 503, headers });
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} is waking up</title>
<body style="font:17px/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto;padding:0 1.25rem;color-scheme:light dark">
<p id="m">🟡 ${name} is waking up. It sleeps when nobody uses it. This page opens it by itself, usually within a minute.</p>
<script>
(function () {
  var k = "harbor-waking", now = Date.now(), s = null;
  try { s = JSON.parse(sessionStorage.getItem(k)); } catch (e) {}
  var n = s && now - s.at < 60000 ? s.n + 1 : 1;
  try { sessionStorage.setItem(k, JSON.stringify({ n: n, at: now })); } catch (e) { return; }
  if (n <= 15) setTimeout(function () { location.reload(); }, 8000);
  else document.getElementById("m").textContent = "🔴 ${name} did not start. Tell Harbor's team, then reload to try again.";
})();
</script>`,
    { status: 503, headers },
  );
}

/** Hand the request to the app's container (one instance per app). */
export async function appRoute(request: Request, env: AppsEnv, app: AppName): Promise<Response> {
  const host = appHost(env, app)!;
  const missing = missingFor(env, app);
  if (missing.length) return setupPage(app, missing);
  const ns = (app === "orbit" ? env.ORBIT : env.OPEN_WEBUI)!;
  try {
    const res = await getContainer(ns as DurableObjectNamespace<Container<AppsEnv>>, app).fetch(forwarded(request, host));
    if (!(await notUpYet(res))) return res;
    console.warn(JSON.stringify({ msg: "app container not up yet", app, status: res.status }));
    return wakingPage(app, request);
  } catch (err) {
    console.error(JSON.stringify({ msg: "app container error", app, error: String(err) }));
    return new Response(`🔴 ${app === "orbit" ? "Orbit" : "Open WebUI"} is starting or failed to start. Try again in a minute.`, { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}

/**
 * MCP calls to an app's own host go straight to its container: a Worker can't fetch a hostname its own
 * route serves. Returns undefined for any other URL (normal fetch).
 */
export function appSend(env: AppsEnv, url: string): Fetch | undefined {
  let host: string;
  try { host = new URL(url).hostname; } catch { return undefined; }
  const app = appFor(env, host);
  return app ? (req) => appRoute(req, env, app) : undefined;
}

/** Orbit's MCP endpoint when Orbit runs here, for when ORBIT_MCP_URL is not set. */
export function orbitMcpUrl(env: AppsEnv): string | undefined {
  const host = appHost(env, "orbit");
  return host ? `https://${host}/mcp` : undefined;
}

/** Open WebUI's address when it runs here, for when OPEN_WEBUI_URL is not set. */
export function openWebUIAppUrl(env: AppsEnv): string | undefined {
  const host = appHost(env, "chat");
  return host ? `https://${host}/` : undefined;
}

export type AppLink = { name: string; what: string; url: string };

/** The apps a member can open from the Bridge. Only ones that are set up; an address is never guessed. */
export function appLinks(env: AppsEnv & { MCP_SERVERS?: string }): AppLink[] {
  const out: AppLink[] = [];
  const chat = openWebUIAppUrl(env), orbit = appHost(env, "orbit");
  if (chat && !missingFor(env, "chat").length) out.push({ name: "Open WebUI", what: "Private AI chat", url: chat });
  if (orbit && !missingFor(env, "orbit").length) out.push({ name: "Orbit", what: "Client room", url: `https://${orbit}/` });
  const every = /(?:^|,)\s*everyapp=(https:\/\/[a-z0-9.-]+)\/mcp\s*(?=,|$)/i.exec(env.MCP_SERVERS ?? "")?.[1];
  if (every) out.push({ name: "EveryApp", what: "Our own small apps", url: `${every}/` });
  return out;
}
