/**
 * 640C · the agent-key door, for engines that can't send a header.
 *
 * Some MCP clients take only a server address and an optional sign-in, with no field for a key
 * (the Gemini app's custom apps, read 17 Dec 2026). Pointed at plain /mcp, such a client
 * signs in through Harbor's OAuth as whoever completes the sign-in, which is a person, often an
 * admin. This door lets an agent member's own key ride in the address instead:
 *
 *   https://<org>.<apex>/mcp/k/rbk_<43 chars>
 *
 * The Worker turns it into a normal /mcp request with `Authorization: Bearer <key>`, so Rowboat
 * resolves the agent member exactly as it does for a header (one door for keys, auth.ts). The key
 * is revocable from the Agents tab like any other.
 *
 * Safety rules, all enforced here:
 * - Only an exact `rbk_` key shape opens it; anything else under /mcp/k/ is 404.
 * - The door never leads to a person's sign-in: a 401 through it loses its WWW-Authenticate
 *   header, and the OAuth discovery path for a door address is 404. A wrong key fails; it never
 *   falls back to signing in as Connor.
 * - Cookies are dropped, so a browser session can't ride along.
 * - The rewritten request carries only /mcp, so nothing downstream logs the key.
 *
 * Gemini custom-app checker: a GET on a valid door key returns a minimal MCP-compatible
 * response (no OAuth advertisement) so the client accepts the URL. All other safety rules
 * remain unchanged.
 */

export const DOOR_PREFIX = "/mcp/k/";
const KEY = /^rbk_[A-Za-z0-9_-]{43}$/;

/** The agent key in a door address, or null when the address is not exactly /mcp/k/<key>. */
export function doorKey(pathname: string): string | null {
  if (!pathname.startsWith(DOOR_PREFIX)) return null;
  const key = pathname.slice(DOOR_PREFIX.length);
  return KEY.test(key) ? key : null;
}

/** RFC 9728 discovery for a door address. Answered 404 so no client starts a person's sign-in from it. */
export function isDoorDiscovery(pathname: string): boolean {
  return pathname.startsWith(`/.well-known/oauth-protected-resource${DOOR_PREFIX}`) || pathname.startsWith(`/.well-known/oauth-authorization-server${DOOR_PREFIX}`);
}

/** The same request, sent to /mcp with the key as the bearer and no cookies. Body and method are kept (POST, GET for SSE, DELETE). */
export function doorRequest(request: Request, key: string): Request {
  const url = new URL(request.url);
  url.pathname = "/mcp";
  const headers = new Headers(request.headers);
  headers.set("Authorization", `Bearer ${key}`);
  headers.delete("Cookie");
  return new Request(url, { method: request.method, headers, body: request.body, ...(request.body ? { duplex: "half" } : {}) } as RequestInit);
}

/** A 401 through the door must not point anyone at a sign-in. Other responses pass untouched (SSE stays a stream). */
export function doorResponse(response: Response): Response {
  if (response.status !== 401 || !response.headers.has("WWW-Authenticate")) return response;
  const headers = new Headers(response.headers);
  headers.delete("WWW-Authenticate");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Minimal MCP-compatible response for Gemini’s custom-app checker on a valid door GET.
 *  Does not advertise OAuth or person sign-in. Only used when the key shape is exact.
 */
export function doorProbeResponse(): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: null,
    result: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      serverInfo: { name: "harbor-agent-door", version: "1.0" }
    }
  }, {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

/** The threads an MCP call replies in. Empty for anything that isn't a reply. */
export function doorReplies(body: string): { spaceId: string; threadRoot: string }[] {
  try {
    const parsed = JSON.parse(body) as unknown;
    return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((m) => {
      const c = m as { method?: string; params?: { name?: string; arguments?: { spaceId?: unknown; threadRoot?: unknown } } };
      const a = c?.params?.arguments;
      return c?.method === "tools/call" && c.params?.name === "post_message" && typeof a?.spaceId === "string" && typeof a.threadRoot === "string" ? [{ spaceId: a.spaceId, threadRoot: a.threadRoot }] : [];
    });
  } catch { return []; }
}

interface OpenJob { id: string; agentId: string; state: string; createdAt: string; conversation: { spaceId: string; threadRootId: string } }

/**
 * Close the agent's open job in a thread it has just answered, so "Waiting for … to pick this up" goes away. MCP has no
 * tool for that: only Rowboat's agent API can take or finish a job, and a client behind the door never calls it. A job is
 * closed only when the agent's own message, newer than the job, is really in the thread.
 */
export async function finishAnswered(replies: { spaceId: string; threadRoot: string }[], ask: (method: string, path: string, body?: unknown) => Promise<Response>): Promise<number> {
  const get = async (path: string) => { const r = await ask("GET", path); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  const { invocations } = (await get("/v1/agent/invocations")) as { invocations: OpenJob[] };
  let done = 0;
  for (const { spaceId, threadRoot } of replies) {
    const jobs = invocations.filter((i) => (i.state === "pending" || i.state === "working") && i.conversation.spaceId === spaceId && i.conversation.threadRootId === threadRoot);
    if (!jobs.length) continue;
    const { messages } = (await get(`/v1/spaces/${encodeURIComponent(spaceId)}/threads/${encodeURIComponent(threadRoot)}?limit=200`)) as { messages: { author?: { memberId?: string }; postedAt: string }[] };
    for (const job of jobs) {
      if (!messages.some((m) => m.author?.memberId === job.agentId && Date.parse(m.postedAt) >= Date.parse(job.createdAt))) continue;
      const path = `/v1/agent/invocations/${encodeURIComponent(job.id)}`;
      if (job.state === "pending" && !(await ask("POST", `${path}/ack`, {})).ok) continue;
      if ((await ask("POST", `${path}/update`, { state: "done" })).ok) done++;
    }
  }
  return done;
}
