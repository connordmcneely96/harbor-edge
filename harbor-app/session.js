// Harbor's session (634D): the same sign-in Rowboat keeps in this browser, so there is no second login.
// Rowboat's web app stores its tokens in localStorage under SESSION_KEY and turns the access token into an
// HttpOnly session cookie with POST <apex>/v1/session. Harbor does the same when the Bridge says "signed out":
// refresh the token if it's near expiry (same lock name as Rowboat, so two tabs never refresh at once), mint the
// cookie, and retry. No token is ever sent anywhere but Rowboat's own sign-in server and Harbor's apex.

export const SESSION_KEY = "rowboat.spaces.web.session.v1";
const REFRESH_EARLY_MS = 60_000;

export function readSession(storage = globalThis.localStorage) {
  try { const raw = storage?.getItem(SESSION_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}

async function refresh(storage, f) {
  const latest = readSession(storage);
  if (!latest) throw new Error("signed out");
  if (latest.tokens.expiresAt - Date.now() > REFRESH_EARLY_MS) return latest.tokens.access; // another tab did it
  const meta = await (await f(`${latest.issuer.replace(/\/$/, "")}/.well-known/oauth-authorization-server`)).json();
  const res = await f(meta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: latest.tokens.refresh, client_id: latest.clientId }).toString(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error("signed out");
  const tokens = { access: j.access_token, refresh: j.refresh_token || latest.tokens.refresh, expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000 };
  storage.setItem(SESSION_KEY, JSON.stringify({ ...latest, tokens }));
  return tokens.access;
}

/** A current access token from the stored Rowboat sign-in, or null when this browser isn't signed in. */
export async function accessToken({ storage = globalThis.localStorage, f = globalThis.fetch?.bind(globalThis), locks = globalThis.navigator?.locks } = {}) {
  const s = readSession(storage);
  if (!s?.tokens?.access) return null;
  if (s.tokens.expiresAt - Date.now() > REFRESH_EARLY_MS) return s.tokens.access;
  const run = () => refresh(storage, f);
  try { return await (locks ? locks.request("rowboat-spaces-refresh", run) : run()); } catch { return null; }
}

/** Mint Harbor's session cookie from the stored sign-in. True when the cookie is set. */
export async function mintSession(apexUrl, opts = {}) {
  const f = opts.f ?? globalThis.fetch?.bind(globalThis);
  const token = await accessToken({ ...opts, f });
  if (!token) return false;
  const res = await f(`${apexUrl}/v1/session`, { method: "POST", credentials: "include", headers: { authorization: `Bearer ${token}` } }).catch(() => null);
  return !!res?.ok;
}

/**
 * A call to Rowboat's own API with Harbor's session cookie (the chat pane uses it). Spaces and members live on the org's
 * host; only the sign-in lives at the apex. On 401 it mints the cookie there once and retries. Returns the Response, or
 * null when there is no sign-in to use.
 */
export async function rowboatFetch({ api, apex }, path, init = {}, opts = {}) {
  const f = opts.f ?? globalThis.fetch?.bind(globalThis);
  const go = () => f(`${api}${path}`, { ...init, credentials: "include", headers: { accept: "application/json", ...(init.headers || {}) } });
  let res = await go();
  if (res.status === 401) {
    if (!(await mintSession(apex, { ...opts, f }))) return null;
    res = await go();
  }
  return res;
}
