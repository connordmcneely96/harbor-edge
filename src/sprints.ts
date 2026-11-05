// One tracker, one ID (630U).
//
// Every Harbor item gets a short tracker ID ("H-7K2Q9F") derived from its Harbor ID, so the card, the Nexus Sprints
// item, the GitHub issue and the PR all carry the same few characters, and "@LLD Agent trace H-7K2Q9F" walks the chain.
//
// Nexus Sprints is the sprint_items table behind knowledge-mcp. Harbor writes to it only through knowledge-mcp's own
// tools (seed_knowledge, update_sprint_status) over MCP, never the database directly (Connor's choice, 5 Nov). It signs
// in as an OAuth public client with PKCE: a person opens the one-time connect link once, and Harbor keeps the refresh
// token in its own storage (never in GitHub, never in chat). Every call here is best-effort: a Sprints outage never
// blocks a dispatch, it only shows up in status.

export type SprintsEnv = { KNOWLEDGE_MCP_URL?: string };
export type SprintsTokens = { access: string; refresh: string; expiresAt: number };
export type SprintStatus = "todo" | "in_progress" | "done" | "superseded" | "cancelled";

export const SPRINTS_CLIENT_ID = "harbor-edge";
/** Harbor-born items live in the Harbor loop sprint (630) with this category, so they're easy to filter. */
export const SPRINTS_SPRINT = 630;
export const SPRINTS_CATEGORY = "harbor-card";

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U

/** "url:https://x.ai/bot/guides|harbor-edge" → "H-7K2Q9F". Deterministic, so old items get the same ID every time. */
export function trackerId(id: string): string {
  // FNV-1a, 32-bit, then 30 bits as six base32 characters.
  let h = 0x811c9dc5;
  for (const ch of new TextEncoder().encode(id)) {
    h ^= ch;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let out = "";
  for (let i = 0; i < 6; i++) {
    out = B32[h & 31] + out;
    h >>>= 5;
  }
  return `H-${out}`;
}

/** Accepts "H-7K2Q9F", "h-7k2q9f" or "7K2Q9F"; returns the canonical form, or null. */
export function parseTrackerId(text: string): string | null {
  const m = text.trim().match(/^(?:h-)?([0-9a-z]{6})$/i);
  if (!m) return null;
  const up = m[1]!.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  return [...up].every((c) => B32.includes(c)) ? `H-${up}` : null;
}

export function sprintsBase(env: SprintsEnv): string | null {
  const raw = (env.KNOWLEDGE_MCP_URL ?? "").trim().replace(/\/+$/, "");
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.origin : null;
  } catch {
    return null;
  }
}

// ── OAuth (public client + PKCE) ─────────────────────────────────────────────

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

export async function authorizeUrl(base: string, redirectUri: string, state: string, verifier: string): Promise<string> {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: SPRINTS_CLIENT_ID,
    redirect_uri: redirectUri,
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  });
  return `${base}/authorize?${q}`;
}

type TokenReply = { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };

async function tokenCall(base: string, form: Record<string, string>, send: Fetch): Promise<SprintsTokens> {
  const res = await send(new Request(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: SPRINTS_CLIENT_ID, ...form }),
  }));
  const j = (await res.json().catch(() => ({}))) as TokenReply;
  if (!res.ok || !j.access_token) throw new Error(`Sprints sign-in ${res.status}: ${j.error_description ?? j.error ?? "no token"}`);
  return { access: j.access_token, refresh: j.refresh_token ?? form.refresh_token ?? "", expiresAt: Date.now() + Math.max(60, (j.expires_in ?? 3600) - 60) * 1000 };
}

export function exchangeCode(base: string, code: string, verifier: string, redirectUri: string, send: Fetch = fetchIt): Promise<SprintsTokens> {
  return tokenCall(base, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri }, send);
}

export function refreshTokens(base: string, refresh: string, send: Fetch = fetchIt): Promise<SprintsTokens> {
  return tokenCall(base, { grant_type: "refresh_token", refresh_token: refresh }, send);
}

// ── MCP over streamable HTTP ─────────────────────────────────────────────────

type Fetch = (r: Request) => Promise<Response>;
const fetchIt: Fetch = (r) => fetch(r);
type RpcReply = { id?: number; result?: { content?: { type: string; text?: string }[]; isError?: boolean }; error?: { message?: string } };

/** A JSON-RPC reply arrives as plain JSON or as server-sent events; take the message with our id. */
export function readRpc(contentType: string, text: string, id: number): RpcReply | null {
  const messages: RpcReply[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try {
        messages.push(JSON.parse(line.slice(5).trim()) as RpcReply);
      } catch {
        /* keep-alive or partial line */
      }
    }
  } else if (text.trim()) {
    const parsed = JSON.parse(text) as RpcReply | RpcReply[];
    messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  return messages.find((m) => m.id === id) ?? null;
}

/** One tool call: initialize, initialized, tools/call. Returns the tool's JSON text, parsed. */
export async function callTool(base: string, access: string, tool: string, args: Record<string, unknown>, send: Fetch = fetchIt): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${access}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const post = async (body: unknown) => {
    const res = await send(new Request(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify(body) }));
    if (res.status === 401) throw new SprintsAuthError("Sprints refused Harbor's token (401)");
    return res;
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "harbor-edge", version: "1" } } });
  if (!init.ok) throw new Error(`Sprints initialize ${init.status}`);
  const session = init.headers.get("mcp-session-id");
  if (session) headers["mcp-session-id"] = session;
  await init.text().catch(() => "");
  await (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).text().catch(() => "");
  const res = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } });
  if (!res.ok) throw new Error(`Sprints ${tool} ${res.status}`);
  const reply = readRpc(res.headers.get("content-type") ?? "", await res.text(), 2);
  if (!reply) throw new Error(`Sprints ${tool}: no reply`);
  if (reply.error) throw new Error(`Sprints ${tool}: ${reply.error.message ?? "error"}`);
  const text = reply.result?.content?.find((c) => c.type === "text")?.text ?? "{}";
  const out = JSON.parse(text) as Record<string, unknown>;
  if (reply.result?.isError || out.ok === false) throw new Error(`Sprints ${tool}: ${String(out.error ?? out.note ?? "refused")}`);
  return out;
}

export class SprintsAuthError extends Error {}

/** The Sprints item for a dispatched card. The tracker ID leads the title so it shows in every Sprints view. */
export function sprintItem(tid: string, card: { title: string; priority: string; lane: string; session: string; harborId: string; issueUrl: string; cardUrl?: string; summary?: string }) {
  const pri = card.priority === "P0" ? 1 : card.priority === "P1" ? 2 : 3;
  return {
    title: `${tid} · ${card.title}`.slice(0, 200),
    description: [
      `Tracker ID: ${tid}`,
      `Harbor ID: ${card.harborId}`,
      `Issue: ${card.issueUrl}`,
      card.cardUrl ? `Card: ${card.cardUrl}` : "",
      `Lane: ${card.lane} · session ${card.session} · ${card.priority}`,
      "",
      card.summary ?? "",
      "",
      "Filed by Harbor when the card was approved. PRs and merges are noted below as they happen.",
    ].filter((l, i, a) => l || (a[i - 1] ?? "") !== "").join("\n").trim(),
    sprint_number: SPRINTS_SPRINT,
    status: "in_progress" as SprintStatus,
    priority: pri,
    agent: card.lane === "ui" ? "ui-builder" : "engine-builder",
    category: SPRINTS_CATEGORY,
    tags: `harbor,${tid},${card.lane}`,
  };
}
