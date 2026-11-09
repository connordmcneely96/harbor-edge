/**
 * Open WebUI for NEXUS Prime (GOAL #117, H-JX71M7; S6, lane ui; NP-SHELL-AGENTS).
 *
 * Open WebUI (https://github.com/open-webui/open-webui) is a self-hosted chat UI for Ollama and
 * OpenAI-compatible models. It ships as the Docker image below and reads OLLAMA_BASE_URL and
 * OPENAI_API_KEY from its own environment. It is a separate Python app, not part of Harbor.
 *
 * GET https://<APEX_DOMAIN>/open-webui is the entry point. When OPEN_WEBUI_URL (an https address of a
 * running Open WebUI) is set, it redirects there. Until then it answers 503 with what to set up.
 * Answered by the Worker (never wakes the Harbor container), no outbound calls, never echoes a key.
 *
 * Not here (needs Connor: deploy config): a [[containers]] entry + Durable Object binding in
 * wrangler.toml to run OPEN_WEBUI_IMAGE on Cloudflare, and wiring OPEN_WEBUI_URL / OLLAMA_BASE_URL /
 * OPENAI_API_KEY through setup.sh into the Worker and that container.
 */

/** The upstream image (tag `main` = latest build; pin a version tag before running it). */
export const OPEN_WEBUI_IMAGE = "ghcr.io/open-webui/open-webui:main";
/** Port Open WebUI listens on inside its container. */
export const OPEN_WEBUI_PORT = 8080;
export const OPEN_WEBUI_VERSION = "open-webui-v1";

export interface OpenWebUIEnv {
  /** https address of a running Open WebUI; empty = not set up yet. */
  OPEN_WEBUI_URL?: string;
}

/** The configured Open WebUI address, or null when it is unset or not https. */
export function openWebUIUrl(env: OpenWebUIEnv): string | null {
  const raw = (env.OPEN_WEBUI_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Environment Open WebUI's container reads (names only; values are set on that container). */
export const OPEN_WEBUI_ENV_VARS = [
  { name: "OLLAMA_BASE_URL", secret: false, note: "Ollama server address, e.g. http://ollama:11434" },
  { name: "OPENAI_API_KEY", secret: true, note: "OpenAI API key; a GitHub Actions secret, never in harbor.config.env" },
] as const;

export function openWebUIRoute(request: Request, env: OpenWebUIEnv): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const target = openWebUIUrl(env);
  if (target) return new Response(null, { status: 302, headers: { Location: target, "Cache-Control": "no-store" } });
  return Response.json(
    {
      version: OPEN_WEBUI_VERSION,
      configured: false,
      image: OPEN_WEBUI_IMAGE,
      port: OPEN_WEBUI_PORT,
      env: OPEN_WEBUI_ENV_VARS,
      next: "Run Open WebUI, then set OPEN_WEBUI_URL (https) for the Worker.",
    },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
