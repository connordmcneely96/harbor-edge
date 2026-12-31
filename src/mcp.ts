// 639E · MCP servers as tools for Harbor's agents (runway 22, "MCP allowlist"; 632E).
//
// MCP_SERVERS (harbor.config.env) is the allowlist: "name=https://host/path,name2=https://…". Only these servers
// are ever contacted. HTTPS only, no credentials, query or fragment in the URL. A bearer token, when a server
// needs one, comes from a Worker secret MCP_TOKEN_<NAME> and never appears in config or chat.
//
// Calls are read-only by pinned rule: a tool runs only if the server doesn't mark it as changing anything
// (annotations.readOnlyHint !== false, destructiveHint !== true) and its name doesn't look like a write
// (create, update, delete, send, post…). Tool results are untrusted text: shown or summarized, never followed.
// The model may pick a tool and its arguments; this code checks the pick against the server's own list.

import { WRITE_WORDS, inspect, stopText, type HookRecord, type HookRule } from "./tool-hook";

export const MCP_VERSION = "mcp-allowlist-v1";

export type McpServer = { name: string; url: string };
export type McpTool = { name: string; description: string; readOnly: boolean; inputSchema?: Record<string, unknown> };
type Fetch = (req: Request) => Promise<Response>;
type Rpc = { id?: number; result?: Record<string, unknown>; error?: { message?: string } };

const NAME = /^[a-z][a-z0-9-]{0,30}$/;

/** The allowlist from MCP_SERVERS, skipping anything unsafe. Names are lowercase; duplicates keep the first. */
export function mcpServers(raw: string | undefined): McpServer[] {
  const out: McpServer[] = [];
  for (const part of (raw ?? "").split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const name = part.slice(0, i).trim().toLowerCase();
    const url = safeUrl(part.slice(i + 1).trim());
    if (!NAME.test(name) || !url || out.some((s) => s.name === name)) continue;
    out.push({ name, url });
  }
  return out;
}

/** A server's HTTP failure in plain words, for a person. Anything else is already words, and comes back as it is. */
export function toolErrorWords(err: unknown): string {
  const msg = String((err as Error)?.message ?? err).slice(0, 200);
  const m = msg.match(/^(\S+) \S+ (\d{3})$/);
  if (!m) return msg;
  const [, name, code] = m;
  if (code === "530") return `Nothing answers at **${name}**'s address (error 530). It may not be set up yet, or the address is wrong. It stays off.`;
  if (code === "404") return `**${name}**'s address is there, but it has no tool server at that path (error 404).`;
  if (code!.startsWith("5")) return `**${name}** isn't working right now (error ${code}). Try again in a few minutes.`;
  return `**${name}** refused the request (error ${code}).`;
}

export function safeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
    return u.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** The Worker secret for a server's token: MCP_TOKEN_GROKBOT for "grokbot". */
export function tokenVar(name: string): string {
  return `MCP_TOKEN_${name.toUpperCase().replace(/-/g, "_")}`;
}

/** Whether pinned code lets a tool run. */
export function isReadOnly(t: { name: string; annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown } }): boolean {
  if (t.annotations?.readOnlyHint === false || t.annotations?.destructiveHint === true) return false;
  if (t.annotations?.readOnlyHint === true) return true;
  return !WRITE_WORDS.test(t.name);
}

function readRpc(contentType: string, text: string, id: number): Rpc | null {
  const out: Rpc[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try { out.push(JSON.parse(line.slice(5).trim()) as Rpc); } catch { /* keep-alive */ }
    }
  } else if (text.trim()) {
    const parsed = JSON.parse(text) as Rpc | Rpc[];
    out.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  return out.find((m) => m.id === id) ?? null;
}

/** One MCP session over Streamable HTTP: initialize → initialized → the given calls. */
export async function mcpSession<T>(server: McpServer, token: string | undefined, body: (rpc: (method: string, params: unknown) => Promise<Record<string, unknown>>, init: Record<string, unknown>) => Promise<T>, send: Fetch = (r) => fetch(r)): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) headers.authorization = `Bearer ${token}`;
  let id = 0;
  const post = (msg: unknown) => send(new Request(server.url, { method: "POST", headers, body: JSON.stringify(msg), redirect: "manual", signal: AbortSignal.timeout(20_000) }));
  const call = async (method: string, params: unknown) => {
    const n = ++id;
    const res = await post({ jsonrpc: "2.0", id: n, method, params });
    if (res.status === 401 || res.status === 403) throw new Error(`${server.name} needs sign-in (${res.status}): set the Worker secret ${tokenVar(server.name)}`);
    if (!res.ok) throw new Error(`${server.name} ${method} ${res.status}`);
    if (method === "initialize") { const s = res.headers.get("mcp-session-id"); if (s) headers["mcp-session-id"] = s; }
    const reply = readRpc(res.headers.get("content-type") ?? "", await res.text(), n);
    if (!reply) throw new Error(`${server.name} ${method}: no reply`);
    if (reply.error) throw new Error(`${server.name} ${method}: ${String(reply.error.message ?? "error").slice(0, 200)}`);
    return reply.result ?? {};
  };
  const init = await call("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "harbor-edge", version: "1" } });
  await (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).text().catch(() => "");
  return body(call, init);
}

/** What a server lists, uncut: the version it gives at initialize and each tool as sent (runway 259, the tool gate reads this). */
export type FullListing = { version: string; tools: Array<{ name: string; description?: string; inputSchema?: unknown; annotations?: unknown }> };
/** The tool gate's verdict on a listing: null when the server may be used, else why not. */
export type GateCheck = (listing: FullListing) => Promise<string | null>;

const fullListing = (init: Record<string, unknown>, r: Record<string, unknown>): FullListing => {
  const info = init.serverInfo && typeof init.serverInfo === "object" ? (init.serverInfo as { version?: unknown }) : {};
  const raw = Array.isArray(r.tools) ? (r.tools as Array<Record<string, unknown>>) : [];
  return {
    version: typeof info.version === "string" ? info.version : "",
    tools: raw.filter((t) => t && typeof t.name === "string" && t.name).map((t) => ({
      name: t.name as string,
      ...(t.description !== undefined ? { description: t.description as string } : {}),
      ...(t.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}),
      ...(t.annotations !== undefined ? { annotations: t.annotations } : {}),
    })),
  };
};

const cut = (t: Record<string, unknown>): McpTool => ({
  name: String(t.name).slice(0, 100),
  description: typeof t.description === "string" ? t.description.slice(0, 300) : "",
  readOnly: isReadOnly(t as { name: string; annotations?: Record<string, unknown> }),
  inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? (t.inputSchema as Record<string, unknown>) : undefined,
});

/** One session: the full, uncut listing for the gate, and the cut tools only if the gate lets the server through. */
export async function listGated(server: McpServer, token: string | undefined, send: Fetch | undefined, gate: GateCheck): Promise<{ listing: FullListing; refused: string | null; tools: McpTool[] }> {
  return mcpSession(server, token, async (rpc, init) => {
    const listing = fullListing(init, await rpc("tools/list", {}));
    const refused = await gate(listing);
    return { listing, refused, tools: refused ? [] : listing.tools.map((t) => cut(t as Record<string, unknown>)) };
  }, send);
}

export async function listTools(server: McpServer, token?: string, send?: Fetch): Promise<McpTool[]> {
  return mcpSession(server, token, async (rpc) => {
    const r = await rpc("tools/list", {});
    const tools = Array.isArray(r.tools) ? (r.tools as Array<Record<string, unknown>>) : [];
    return tools.filter((t) => typeof t.name === "string" && t.name).map(cut);
  }, send);
}

/** Call one tool after checking it against the server's own list and the read-only rule. Returns its text. */
/** Runway 133 part 2: Harbor's call rules. `rules` undefined = Harbor's own; null = could not be read (stops every call). `record` gets one record per call; if it fails the call goes on. */
export type HookOptions = { rules?: readonly HookRule[] | null; record?: (r: HookRecord) => Promise<void> | void; now?: () => number };

export async function callTool(server: McpServer, tool: string, args: Record<string, unknown>, token?: string, send?: Fetch, gate?: GateCheck, hook?: HookOptions): Promise<{ text: string; isError: boolean }> {
  return mcpSession(server, token, async (rpc, init) => {
    const list = await rpc("tools/list", {});
    // Runway 259: the gate checks this same list, inside this call. Off means the tool is not called.
    if (gate) {
      const refused = await gate(fullListing(init, list));
      if (refused) throw new Error(`${server.name} is off: ${refused}`);
    }
    const t = (Array.isArray(list.tools) ? (list.tools as Array<Record<string, unknown>>) : []).find((x) => x.name === tool);
    if (!t) throw new Error(`${server.name} has no tool "${tool}"`);
    // Runway 133 part 2: after the gate, before the network. A stop reaches the agent as words, never as an empty result.
    const seen = inspect({ tool, args }, hook?.rules === undefined ? undefined : hook.rules, (hook?.now ?? Date.now)());
    try { await hook?.record?.(seen.record); } catch { /* the log is a record, not a gate: the call goes on */ }
    if (seen.outcome === "stop") throw new Error(stopText(seen, tool));
    args = seen.call.args ?? {}; // send what was checked
    if (!isReadOnly(t as { name: string; annotations?: Record<string, unknown> })) throw new Error(`${server.name}/${tool} can change things, and Harbor only runs read-only tools`);
    const r = await rpc("tools/call", { name: tool, arguments: args });
    const content = Array.isArray(r.content) ? (r.content as Array<Record<string, unknown>>) : [];
    const text = content.map((c) => (c.type === "text" ? String(c.text ?? "") : c.type === "resource" ? JSON.stringify(c.resource ?? {}).slice(0, 2000) : `[${String(c.type)}]`)).join("\n").slice(0, 12_000);
    return { text, isError: r.isError === true };
  }, send);
}

/** The model's plan: which tool and what arguments. Pinned check against the listed tools; null if it doesn't fit. */
export function checkPlan(plan: unknown, tools: McpTool[]): { tool: string; args: Record<string, unknown> } | null {
  if (!plan || typeof plan !== "object") return null;
  const p = plan as { tool?: unknown; arguments?: unknown; args?: unknown };
  const tool = typeof p.tool === "string" ? tools.find((t) => t.name === p.tool) : undefined;
  if (!tool || !tool.readOnly) return null;
  const args = (p.arguments ?? p.args ?? {}) as Record<string, unknown>;
  if (typeof args !== "object" || Array.isArray(args)) return null;
  const required = Array.isArray(tool.inputSchema?.required) ? (tool.inputSchema!.required as string[]) : [];
  if (required.some((k) => !(k in args))) return null;
  return { tool: tool.name, args };
}

/** "@LLD Agent tools" / "ask grokbot: find a template for X" / "grokbot: …". */
export function mcpIntent(text: string, names: string[]): { kind: "list" } | { kind: "ask"; server: string; question: string } | null {
  const t = text.replace(/`/g, " ").trim().replace(/\s+/g, " ");
  if (/^(list |show )?(mcp )?(tools|servers|connected tools)[.!?]?$/i.test(t)) return { kind: "list" };
  for (const n of names) {
    const m = t.match(new RegExp(`^(?:ask|use|search)\\s+${n}\\b[:,]?\\s*(.+)$|^${n}\\s*[:,]\\s*(.+)$`, "i"));
    if (m) return { kind: "ask", server: n, question: (m[1] ?? m[2] ?? "").trim() };
  }
  return null;
}
