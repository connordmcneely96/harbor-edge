/**
 * Wake on mention (runway 67, 88): an agent that waits in its own app is started the moment Harbor mentions it.
 *
 * Rowboat holds a mention as `pending` until the agent asks for it. Grok Bot can be started from outside: a routine with
 * a Webhook trigger has an address and a key, and a POST with that key runs it. Harbor sends that POST for each mention
 * Rowboat accepted, once per mention. The note names the thread and never what was said: the agent reads the thread
 * through its own seat, so what it may see is still decided by Rowboat.
 *
 * Off until both Worker secrets are set (GROK_WAKE_URL, GROK_WAKE_KEY). Pure decisions and one fetch; IntakeBrain keeps the
 * queue (src/inbox.ts, kind "mention"), so a failed wake waits, tries again, and ends in an alert.
 */

export type WakeEngine = "grok";
export interface WakeEnv { GROK_WAKE_URL?: string; GROK_WAKE_KEY?: string }
export interface WakeInvocation { id: string; agentId: string; state: string; conversation: { spaceId: string; threadRootId: string } }
export interface WakeMember { id: string; displayName: string; ownerId?: string; agentKind?: string }
export interface Wake { engine: WakeEngine; id: string; spaceId: string; threadRootId: string }

/** The routine's address and key, or null when either is missing or the address is not a plain https one. */
export function wakeTarget(env: WakeEnv, engine: WakeEngine): { url: string; key: string } | null {
  if (engine !== "grok") return null;
  const key = (env.GROK_WAKE_KEY ?? "").trim().replace(/^Bearer\s+/i, ""); // the app also copies the whole header
  try {
    const u = new URL((env.GROK_WAKE_URL ?? "").trim());
    return u.protocol === "https:" && !u.username && !u.password && /^\S+$/.test(key) ? { url: u.href, key } : null;
  } catch {
    return null;
  }
}

const isAgent = (m: WakeMember) => !!(m.ownerId || m.agentKind);

/** Which mentions need a wake: accepted by Rowboat, not picked up yet, and for an agent that can be woken. */
export function wakesFor(invocations: WakeInvocation[], members: WakeMember[]): Wake[] {
  const grok = new Set(members.filter((m) => isAgent(m) && /\bgrok\b/i.test(m.displayName)).map((m) => m.id));
  return (Array.isArray(invocations) ? invocations : [])
    .filter((i) => i?.state === "pending" && grok.has(i.agentId) && !!i.conversation?.spaceId)
    .map((i) => ({ engine: "grok" as const, id: i.id, spaceId: i.conversation.spaceId, threadRootId: i.conversation.threadRootId }));
}

/** The Space an MCP call posted in, or null when it isn't a post. The answer is a stream, so the call is what gets read. */
export function mcpPostSpace(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
      const c = m as { method?: string; params?: { name?: string; arguments?: { spaceId?: unknown } } };
      if (c?.method === "tools/call" && c.params?.name === "post_message" && typeof c.params.arguments?.spaceId === "string") return c.params.arguments.spaceId;
    }
  } catch { /* not JSON: not a post */ }
  return null;
}

/** Start the routine. Anything but 200 means no run started, and the reason is what a person can act on. */
export async function sendWake(target: { url: string; key: string }, wake: Wake, link: string, send: (r: Request) => Promise<Response> = (r) => fetch(r)): Promise<void> {
  const res = await send(new Request(target.url, {
    method: "POST",
    headers: { authorization: `Bearer ${target.key}`, "content-type": "application/json" },
    body: JSON.stringify({ source: "harbor", event: "mention", invocationId: wake.id, spaceId: wake.spaceId, threadRootId: wake.threadRootId, link }),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  }));
  await res.body?.cancel().catch(() => {});
  if (res.status === 200) return;
  const why = res.status === 401 || res.status === 403 ? "the key is wrong (GROK_WAKE_KEY)" : res.status === 400 ? "the routine is switched off in Grok Bot" : res.status === 404 ? "the routine's address is wrong (GROK_WAKE_URL)" : "Grok Bot did not take it";
  throw new Error(`${why}, HTTP ${res.status}`);
}
