/**
 * Wake on mention (runway 67, 88): an agent that waits in its own app is started the moment Harbor mentions it.
 *
 * Rowboat holds a mention as `pending` until the agent asks for it. Grok Bot can be started from outside: a routine with
 * a Webhook trigger has an address and a key, and a POST with that key runs it. Harbor sends that POST for each mention
 * Rowboat accepted, once per mention. The note names the thread and never what was said: the agent reads the thread
 * through its own seat, so what it may see is still decided by Rowboat.
 *
 * Gemini has no address to call. Its tasks can start when an email arrives that matches a Gmail filter, so for Gemini the
 * wake is a short email from Harbor's own domain to the inbox Gemini watches: the same IDs and link, never the words.
 *
 * Antigravity's web app has only a schedule, so Harbor starts the same agent through the Gemini API (src/antigravity.ts).
 *
 * Each is off until its Worker secrets are set (GROK_WAKE_URL and GROK_WAKE_KEY; GEMINI_WAKE_EMAIL). Pure decisions and one fetch; IntakeBrain keeps the
 * queue (src/inbox.ts, kind "mention"), so a failed wake waits, tries again, and ends in an alert.
 */

import { starter, type AntigravityEnv } from "./antigravity";
import { AGENT_RECORDS, WAKE_REACHES, answersTo, assertRecords, type AgentRecord, type Reach } from "./agent-records";

/** An engine name from an agent record: "grok" and "gemini" today, any record's engine tomorrow. */
export type WakeEngine = string;
/** Cloudflare's send_email binding (setup.sh adds it only when GEMINI_WAKE_EMAIL is set). */
export interface MailBinding { send(m: { from: { email: string; name: string }; to: string; subject: string; text: string }): Promise<unknown> }
export interface WakeEnv extends AntigravityEnv { GROK_WAKE_URL?: string; GROK_WAKE_KEY?: string; GEMINI_WAKE_EMAIL?: string; WAKE_FROM?: string; WAKE_MAIL?: MailBinding }
export const WAKE_ENGINES: WakeEngine[] = ["grok", "gemini", "antigravity"]; // the three Harbor has secrets for (status lines)
export const WAKE_NAME: Record<WakeEngine, string> = { grok: "Grok", gemini: "Gemini", antigravity: "Antigravity" };
export const WAKE_SUBJECT = "Harbor wake: Gemini has a mention waiting";
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export interface WakeInvocation { id: string; agentId: string; state: string; conversation: { spaceId: string; threadRootId: string } }
export interface WakeMember { id: string; displayName: string; ownerId?: string; agentKind?: string }
export interface Wake { engine: WakeEngine; id: string; spaceId: string; threadRootId: string; route?: Reach; /** Every mention this one wake carries (runway 76): set when the floor held some back. */ ids?: string[] }

/** The routine's address and key, or null when either is missing or the address is not a plain https one. */
export function wakeTarget(env: WakeEnv, engine: "grok"): { url: string; key: string } | null {
  if (engine !== "grok") return null;
  const key = (env.GROK_WAKE_KEY ?? "").trim().replace(/^Bearer\s+/i, ""); // the app also copies the whole header
  try {
    const u = new URL((env.GROK_WAKE_URL ?? "").trim());
    return u.protocol === "https:" && !u.username && !u.password && /^\S+$/.test(key) ? { url: u.href, key } : null;
  } catch {
    return null;
  }
}

/** Where Gemini's wake email goes, or null when a piece is missing. */
export function mailTarget(env: WakeEnv): { mail: MailBinding; from: string; to: string } | null {
  const to = (env.GEMINI_WAKE_EMAIL ?? "").trim(), from = (env.WAKE_FROM ?? "").trim();
  return env.WAKE_MAIL && ADDRESS.test(to) && ADDRESS.test(from) ? { mail: env.WAKE_MAIL, from, to } : null;
}

export const canWake = (env: WakeEnv, engine: WakeEngine): boolean => !!(engine === "grok" ? wakeTarget(env, "grok") : engine === "gemini" ? mailTarget(env) : engine === "antigravity" ? starter(env) : null);
export const anyWake = (env: WakeEnv): boolean => WAKE_ENGINES.some((e) => canWake(env, e));

const isAgent = (m: WakeMember) => !!(m.ownerId || m.agentKind);

/** Which mentions need a wake: accepted by Rowboat, not picked up yet, and for an agent whose record is reached by webhook or email. */
export function wakesFor(invocations: WakeInvocation[], members: WakeMember[], records: AgentRecord[] = AGENT_RECORDS): Wake[] {
  if (records !== AGENT_RECORDS) assertRecords(records);
  const wakeable = records.filter((r) => WAKE_REACHES.includes(r.reach));
  const recordOf = new Map<string, AgentRecord>();
  for (const m of members) {
    const rec = isAgent(m) ? wakeable.find((r) => answersTo(r, m.displayName)) : undefined;
    if (rec) recordOf.set(m.id, rec);
  }
  return (Array.isArray(invocations) ? invocations : [])
    .filter((i) => i?.state === "pending" && recordOf.has(i.agentId) && !!i.conversation?.spaceId)
    .map((i) => { const r = recordOf.get(i.agentId)!; return { engine: r.reach === "api" ? r.id : r.engine, route: r.reach, id: i.id, spaceId: i.conversation.spaceId, threadRootId: i.conversation.threadRootId }; });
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
    body: JSON.stringify({ source: "harbor", event: "mention", invocationId: wake.id, ...(wake.ids && wake.ids.length > 1 ? { invocationIds: wake.ids } : {}), spaceId: wake.spaceId, threadRootId: wake.threadRootId, link }),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  }));
  await res.body?.cancel().catch(() => {});
  if (res.status === 200) return;
  const why = res.status === 401 || res.status === 403 ? "the key is wrong (GROK_WAKE_KEY)" : res.status === 400 ? "the routine is switched off in Grok Bot" : res.status === 404 ? "the routine's address is wrong (GROK_WAKE_URL)" : "Grok Bot did not take it";
  throw new Error(`${why}, HTTP ${res.status}`);
}

/** Email Gemini's inbox. The task that watches for it holds the instructions; the email only says where to look. */
export async function sendWakeMail(target: { mail: MailBinding; from: string; to: string }, wake: Wake, link: string): Promise<void> {
  const text = ["A mention is waiting for the Gemini Agent in Harbor.", "", `spaceId: ${wake.spaceId}`, `threadRootId: ${wake.threadRootId}`, `invocationId: ${wake.id}`, ...(wake.ids && wake.ids.length > 1 ? [`invocationIds: ${wake.ids.join(", ")}`] : []), `link: ${link}`].join("\n");
  try {
    await target.mail.send({ from: { email: target.from, name: "Harbor" }, to: target.to, subject: WAKE_SUBJECT, text });
  } catch (err) {
    const code = String((err as { code?: unknown })?.code ?? "");
    const why = /^E_SENDER_DOMAIN|^E_EMAIL_SENDING_NOT_READY|^E_SENDER_NOT/.test(code) ? "Harbor's domain is not set up for sending yet (Cloudflare, Email Sending, Onboard Domain)"
      : /^E_RECIPIENT_(PLAN|NOT)/.test(code) ? "Gemini's inbox is not verified (Cloudflare, Email Routing, Destination addresses)"
      : "the wake email was not sent";
    throw new Error(`${why}${code ? `, ${code}` : ""}`); // never the address
  }
}
