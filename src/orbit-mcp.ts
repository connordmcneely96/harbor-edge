// Orbit MCP server as a tool in NEXUS Prime (H-NV1HH6, session S6; nodes NP-FABRIC-MCP-IN / REGISTRY / ADAPTER / CONFORM).
//
// Orbit (github.com/coollabsio/orbit) is a self-hosted team workspace (tasks, docs, chat, mail) with its own MCP server.
// Harbor does not run or change Orbit: it is deployed separately (Docker image ghcr.io/coollabsio/orbit:latest) and
// Harbor connects to it at ORBIT_MCP_URL. Data rule: Orbit holds team data, so this connector is read-only and
// metadata-only in v1. It lists the server's tools (tools/list) and never calls a tool, so no Orbit content
// leaves the server, and none of it reaches a model. HTTPS only, no credentials in the URL.
//
// Runs in the Worker (GET /_intake/orbit, HARBOR_INTERNAL_KEY) and from a shell: `npm run start-orbit`
// (ORBIT_MCP_URL in the environment). No imports, so Node can run the file directly.

export const ORBIT_MCP_VERSION = "orbit-mcp-v1";
export const ORBIT_IMAGE = "ghcr.io/coollabsio/orbit:latest";
/** Orbit is a team workspace: its content is team data (see AGENTS.md data rules). */
export const ORBIT_DATA_CLASS = "team" as const;

export type OrbitEnv = { ORBIT_MCP_URL?: string };
export type OrbitTool = { name: string; description: string };
type Fetch = (req: Request) => Promise<Response>;
type Rpc = { id?: number; result?: { tools?: Array<{ name?: unknown; description?: unknown }> }; error?: { message?: string } };

/** The MCP endpoint from ORBIT_MCP_URL, or null when unset or unsafe (not https, or user:pass in the URL). */
export function orbitEndpoint(env: OrbitEnv): string | null {
  const raw = (env.ORBIT_MCP_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
    return u.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function readRpc(contentType: string, text: string, id: number): Rpc | null {
  const out: Rpc[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try {
        out.push(JSON.parse(line.slice(5).trim()) as Rpc);
      } catch {
        /* keep-alive or partial line */
      }
    }
  } else if (text.trim()) {
    const parsed = JSON.parse(text) as Rpc | Rpc[];
    out.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  return out.find((m) => m.id === id) ?? null;
}

/** initialize → initialized → tools/list. Returns only tool names and descriptions (no tool is ever called). */
export async function listOrbitTools(endpoint: string, send: Fetch = (r) => fetch(r)): Promise<OrbitTool[]> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  const post = (body: unknown) => send(new Request(endpoint, { method: "POST", headers, body: JSON.stringify(body), redirect: "manual" }));
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "harbor-edge", version: "1" } } });
  if (!init.ok) throw new Error(`Orbit initialize ${init.status}`);
  const session = init.headers.get("mcp-session-id");
  if (session) headers["mcp-session-id"] = session;
  await init.text().catch(() => "");
  await (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).text().catch(() => "");
  const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  if (!res.ok) throw new Error(`Orbit tools/list ${res.status}`);
  const reply = readRpc(res.headers.get("content-type") ?? "", await res.text(), 2);
  if (!reply) throw new Error("Orbit tools/list: no reply");
  if (reply.error) throw new Error(`Orbit tools/list: ${reply.error.message ?? "error"}`);
  return (reply.result?.tools ?? [])
    .filter((t) => typeof t.name === "string" && t.name)
    .map((t) => ({ name: String(t.name).slice(0, 100), description: typeof t.description === "string" ? t.description.slice(0, 300) : "" }));
}

/** GET/HEAD /_intake/orbit: whether Orbit is configured and, if so, its tool list. The caller checks the key. */
export async function orbitRoute(request: Request, env: OrbitEnv, send?: Fetch): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const json = (body: Record<string, unknown>, status = 200) =>
    new Response(request.method === "HEAD" ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const base = { version: ORBIT_MCP_VERSION, image: ORBIT_IMAGE, dataClass: ORBIT_DATA_CLASS, readOnly: true };
  const endpoint = orbitEndpoint(env);
  if (!endpoint) {
    const set = !!(env.ORBIT_MCP_URL ?? "").trim();
    return json({ ok: true, ...base, configured: false, note: set ? "ORBIT_MCP_URL must be an https URL without credentials, query or fragment." : "Orbit is off: set ORBIT_MCP_URL in harbor.config.env." });
  }
  const host = new URL(endpoint).host;
  try {
    const tools = await listOrbitTools(endpoint, send);
    return json({ ok: true, ...base, configured: true, host, tools });
  } catch (e) {
    return json({ ok: false, ...base, configured: true, host, error: String((e as Error).message ?? e).slice(0, 200) }, 502);
  }
}

async function main(): Promise<number> {
  const endpoint = orbitEndpoint({ ORBIT_MCP_URL: process.env.ORBIT_MCP_URL });
  if (!endpoint) {
    console.error("Set ORBIT_MCP_URL to Orbit's https MCP endpoint (no credentials in the URL).");
    return 1;
  }
  try {
    const tools = await listOrbitTools(endpoint);
    console.log(`${ORBIT_MCP_VERSION}: ${tools.length} tool(s) at ${new URL(endpoint).host}`);
    for (const t of tools) console.log(`- ${t.name}${t.description ? `: ${t.description}` : ""}`);
    return 0;
  } catch (e) {
    console.error(String((e as Error).message ?? e));
    return 1;
  }
}

const entry = typeof process !== "undefined" ? process.argv?.[1] : undefined;
if (entry && import.meta.url === new URL(`file://${entry}`).href) {
  main().then((code) => { process.exitCode = code; });
}
