// NEXUS Prime adapter: api-anything (NP-FABRIC-ADAPTER, registry metadata for NP-FABRIC-REGISTRY).
// Source: https://github.com/goodnight000/api-anything (turns a website into operations an agent calls over MCP).
// Basic structure only: registry entry, the operation shape, and pure helpers that describe an operation
// as an MCP tool and as a plain HTTP request. It never fetches, holds no secrets and is not wired to agents.
// Out of scope here: self-healing, community-shared fixes, the full MCP bridge (NP-FABRIC-MCP-IN),
// conformance tests (NP-FABRIC-CONFORM).
// Not imported by the Worker yet; setup.sh still embeds it, like every file under src/ (637K).

import type { CapabilityPerms } from "../capabilities/hume";

/** One learned website operation, as api-anything's catalog describes it (subset we rely on). */
export interface ApiAnythingOperation {
  /** Stable id, e.g. "example.com/search". Becomes the MCP tool name (sanitized). */
  id: string;
  /** Site the operation belongs to (https origin). */
  site: string;
  description: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path on `site`, with `{param}` placeholders filled from `params`. */
  path: string;
  /** Parameters the caller supplies. `in` says where each one goes. */
  params: { name: string; in: "path" | "query" | "body"; required: boolean; description?: string }[];
  /** "http" = plain HTTP replay (fast, cheap); "browser" = needs the headless-browser fallback. */
  transport: "http" | "browser";
}

/** MCP tool definition (name, description, JSON Schema input), the shape `tools/list` returns. */
export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: "string"; description?: string }>;
    required: string[];
  };
}

/** Registry metadata for the adapter itself. */
export interface AdapterRegistryEntry {
  id: string;
  version: string;
  name: string;
  description: string;
  provider: string;
  type: "adapter";
  protocol: "mcp";
  sourceUrl: string;
  /** Estimated USD per call. `costVerified: false` = placeholder. */
  cost: number;
  costVerified: boolean;
  risk: "low" | "medium" | "high";
  riskReason: string;
  perms: CapabilityPerms;
  /** "metadata" = registered, no runtime calls yet. */
  status: "metadata" | "live";
}

export const apiAnythingAdapter: AdapterRegistryEntry = {
  id: "adapter.api-anything",
  version: "0.1.0",
  name: "api-anything",
  description:
    "Turns a website into callable operations learned from the site's own frontend, exposed to agents as MCP tools. Plain HTTP first, headless browser as fallback.",
  provider: "goodnight000/api-anything (open source)",
  type: "adapter",
  protocol: "mcp",
  sourceUrl: "https://github.com/goodnight000/api-anything",
  cost: 0,
  costVerified: false,
  risk: "medium",
  riskReason: "Calls arbitrary third-party sites on an agent's behalf; operations may have side effects (POST/PUT/DELETE).",
  perms: {
    secrets: [],
    egress: [],
    dataSent: "operation parameters, to the operation's own site only",
    allowedData: ["public"],
  },
  status: "metadata",
};

/** MCP tool names allow [A-Za-z0-9_-], max 64 chars. */
export function toolName(op: Pick<ApiAnythingOperation, "id">): string {
  return op.id.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "operation";
}

/** Describe an operation as an MCP tool. Pure. */
export function toMcpTool(op: ApiAnythingOperation): McpToolDef {
  const properties: McpToolDef["inputSchema"]["properties"] = {};
  for (const p of op.params) properties[p.name] = p.description ? { type: "string", description: p.description } : { type: "string" };
  return {
    name: toolName(op),
    description: `${op.description} (${op.method} ${new URL(op.site).host}${op.path})`,
    inputSchema: { type: "object", properties, required: op.params.filter((p) => p.required).map((p) => p.name) },
  };
}

/** The plain HTTP request an operation maps to. Pure; never sends it. Throws on a missing required param or a non-https site. */
export function buildRequest(
  op: ApiAnythingOperation,
  args: Record<string, string>,
): { url: string; method: ApiAnythingOperation["method"]; body?: string } {
  const site = new URL(op.site);
  if (site.protocol !== "https:") throw new Error(`api-anything: site must be https: ${op.site}`);
  for (const p of op.params) {
    if (p.required && !(p.name in args)) throw new Error(`api-anything: missing required param "${p.name}"`);
  }
  let path = op.path;
  const query = new URLSearchParams();
  const body: Record<string, string> = {};
  for (const p of op.params) {
    if (!(p.name in args)) continue;
    const v = args[p.name];
    if (p.in === "path") path = path.split(`{${p.name}}`).join(encodeURIComponent(v));
    else if (p.in === "query") query.set(p.name, v);
    else body[p.name] = v;
  }
  const url = new URL(path, site.origin);
  // Keep the request on the operation's own site, whatever the path says.
  if (url.origin !== site.origin) throw new Error("api-anything: path leaves the operation's site");
  for (const [k, v] of query) url.searchParams.set(k, v);
  return Object.keys(body).length ? { url: url.toString(), method: op.method, body: JSON.stringify(body) } : { url: url.toString(), method: op.method };
}

export default apiAnythingAdapter;
