// Phone alerts (630T): one helper, four levels, free first.
// ntfy (open source, free app, no account) is the default channel: set NTFY_TOPIC (a long,
// unguessable topic name, kept as a secret). Set NTFY_TOKEN too (a free ntfy.sh account's access token):
// anonymous senders are rate-limited per IP, and a Worker shares Cloudflare's IPs with everyone else, so
// without a token ntfy.sh answers 429 (seen 4 Nov). With one, the limit is the account's own. Pushover is optional: set PUSHOVER_TOKEN and
// PUSHOVER_USER to send there too. With neither set, alerts are off and nothing is sent.
// Levels follow Kurt's JARVIS home spec v2: quiet -1, normal 0, high 1, emergency 2.
// Every alert also lands in a Rowboat thread from its caller, so the phone is never the only record.

export type AlertLevel = "quiet" | "normal" | "high" | "emergency";
export type Alert = { level: AlertLevel; title: string; body: string; url?: string };
export type NotifyEnv = { NTFY_TOPIC?: string; NTFY_SERVER?: string; NTFY_TOKEN?: string; PUSHOVER_TOKEN?: string; PUSHOVER_USER?: string };

const NTFY_PRIORITY: Record<AlertLevel, string> = { quiet: "2", normal: "3", high: "4", emergency: "5" };
const NTFY_TAGS: Record<AlertLevel, string> = { quiet: "inbox_tray", normal: "anchor", high: "warning", emergency: "rotating_light" };
const PUSHOVER_PRIORITY: Record<AlertLevel, string> = { quiet: "-1", normal: "0", high: "1", emergency: "2" };

/** Header values must be plain ASCII; emoji and accents are dropped from the title only. */
const ascii = (s: string) => s.replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim();

export function ntfyRequest(env: NotifyEnv, a: Alert): Request | null {
  const topic = (env.NTFY_TOPIC ?? "").trim();
  if (!topic) return null;
  const server = (env.NTFY_SERVER || "https://ntfy.sh").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    title: ascii(a.title).slice(0, 120) || "Harbor",
    priority: NTFY_PRIORITY[a.level],
    tags: NTFY_TAGS[a.level],
  };
  if (a.url) headers.click = a.url;
  const token = (env.NTFY_TOKEN ?? "").trim();
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`${server}/${encodeURIComponent(topic)}`, { method: "POST", headers, body: a.body.slice(0, 3500) });
}

export function pushoverRequest(env: NotifyEnv, a: Alert): Request | null {
  if (!env.PUSHOVER_TOKEN || !env.PUSHOVER_USER) return null;
  const form = new URLSearchParams({
    token: env.PUSHOVER_TOKEN, user: env.PUSHOVER_USER, title: a.title.slice(0, 250), message: a.body.slice(0, 1024),
    priority: PUSHOVER_PRIORITY[a.level],
  });
  if (a.level === "emergency") { form.set("retry", "300"); form.set("expire", "3600"); } // repeat every 5 min for an hour until acknowledged
  if (a.url) form.set("url", a.url);
  return new Request("https://api.pushover.net/1/messages.json", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
}

export function alertChannels(env: NotifyEnv): string[] {
  return [env.NTFY_TOPIC?.trim() ? "ntfy" : "", env.PUSHOVER_TOKEN && env.PUSHOVER_USER ? "Pushover" : ""].filter(Boolean);
}

/** Sends to every configured channel. Never throws; returns what happened per channel. */
export async function notify(env: NotifyEnv, a: Alert, send: (r: Request) => Promise<Response> = (r) => fetch(r)): Promise<string[]> {
  const out: string[] = [];
  for (const [name, req] of [["ntfy", ntfyRequest(env, a)], ["Pushover", pushoverRequest(env, a)]] as const) {
    if (!req) continue;
    try {
      const res = await send(req);
      out.push(res.ok ? `${name} sent` : `${name} failed (${res.status}${res.status === 429 && name === "ntfy" && !env.NTFY_TOKEN ? ": rate-limited, add the NTFY_TOKEN secret" : ""})`);
    } catch (err) {
      out.push(`${name} failed (${String(err).slice(0, 80)})`);
    }
  }
  return out;
}

/** The status line for alerts. */
export function alertsLine(env: NotifyEnv): string {
  const ch = alertChannels(env);
  const anon = ch.includes("ntfy") && !env.NTFY_TOKEN?.trim() ? " ntfy has no NTFY_TOKEN, so it shares Cloudflare's rate limit and may answer 429." : "";
  return ch.length ? `📟 Phone alerts on: ${ch.join(" + ")}.${anon}` : "📭 Phone alerts off: add the NTFY_TOPIC secret and deploy.";
}
