// Alerts on the phone from Harbor itself (runway 300 / 649R): the Web Push standard (RFC 8030, 8188, 8291, 8292), no
// library and no outside account. The message is encrypted for one browser, so the push service in between can't read it.
// Harbor makes its own signing key on first use and keeps it in the intake brain's storage; it is never shown or logged.
import type { Alert } from "./notify";

export type PushSub = { endpoint: string; p256dh: string; auth: string; memberId: string; at: number };
export type VapidKeys = { publicKey: string; privateJwk: JsonWebKey };
type Bytes = Uint8Array<ArrayBuffer>;

const enc = new TextEncoder();
export const b64u = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s: string): Bytes => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]): Bytes => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };

/** Only the browsers' own push services, so a made-up address can't make Harbor call somewhere else. */
export function pushHostOk(endpoint: string): boolean {
  let u: URL; try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.port || u.username || endpoint.length > 1024) return false;
  return u.hostname === "fcm.googleapis.com" || u.hostname === "web.push.apple.com" || u.hostname.endsWith(".push.services.mozilla.com") || u.hostname.endsWith(".notify.windows.com");
}

/** A browser's subscription, checked: a known push service, a 65-byte key and a 16-byte secret. */
export function readSub(v: unknown): Pick<PushSub, "endpoint" | "p256dh" | "auth"> | null {
  const s = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== "string" || !pushHostOk(s.endpoint) || typeof s.keys?.p256dh !== "string" || typeof s.keys.auth !== "string") return null;
  try { const k = unb64u(s.keys.p256dh); if (k.length !== 65 || k[0] !== 4 || unb64u(s.keys.auth).length !== 16) return null; } catch { return null; }
  return { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth };
}

export async function newVapid(): Promise<VapidKeys> {
  const k = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { publicKey: b64u(new Uint8Array((await crypto.subtle.exportKey("raw", k.publicKey)) as ArrayBuffer)), privateJwk: (await crypto.subtle.exportKey("jwk", k.privateKey)) as JsonWebKey };
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** RFC 8291: the text, encrypted for one browser (aes128gcm, one record). */
export async function encryptFor(sub: Pick<PushSub, "p256dh" | "auth">, text: string): Promise<Bytes> {
  const theirs = unb64u(sub.p256dh), salt = crypto.getRandomValues(new Uint8Array(16));
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const mine = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const their = await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: their } as unknown as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256));
  const ikm = await hkdf(unb64u(sub.auth), shared, join(enc.encode("WebPush: info\0"), theirs, mine), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0") as Bytes, 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0") as Bytes, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(enc.encode(text), new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt); new DataView(head.buffer).setUint32(16, 4096); head[20] = mine.length;
  return join(head, mine, body);
}

/** RFC 8292: a short-lived signed note that says who is sending. */
export async function vapidHeader(endpoint: string, keys: VapidKeys, contact: string, now = Date.now()): Promise<string> {
  const part = (o: object) => b64u(enc.encode(JSON.stringify(o)));
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(body)));
  return `vapid t=${body}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** What the phone shows. Quiet alerts don't buzz a phone; the rest carry their words and where they open. */
export function pushText(a: Alert): string | null {
  if (a.level === "quiet") return null;
  return JSON.stringify({ title: a.title.slice(0, 120), body: a.body.slice(0, 400), url: a.url ?? null, urgent: a.level !== "normal" });
}

/**
 * "sent", "gone" (the browser unsubscribed: forget it) or "failed: why". Never throws.
 * redirect is "manual", never "error": Cloudflare refuses "error" when the request is made, though Node accepts it. That broke
 * every alert on 29 Dec 2026. A redirect is not a 2xx, so it still counts as failed and is never followed.
 */
export async function sendPush(sub: PushSub, text: string, keys: VapidKeys, contact: string, urgent: boolean, send: (r: Request) => Promise<Response> = (r) => fetch(r)): Promise<"sent" | "gone" | `failed: ${string}`> {
  try {
    const res = await send(new Request(sub.endpoint, {
      method: "POST", redirect: "manual",
      headers: { authorization: await vapidHeader(sub.endpoint, keys, contact), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "43200", urgency: urgent ? "high" : "normal" },
      body: await encryptFor(sub, text),
    }));
    return res.ok ? "sent" : res.status === 404 || res.status === 410 ? "gone" : `failed: HTTP ${res.status}`;
  } catch (err) { return `failed: ${String((err as Error)?.message ?? err).slice(0, 80)}`; }
}
