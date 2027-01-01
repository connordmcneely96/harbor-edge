// Runway 184 (part 1): pure OAuth 2.0 + PKCE helpers for an X read-only app.
// No network, no model, no clock (caller passes `now` in ms), no secrets.
export const STATE_MAX_AGE_MS = 10 * 60_000;
export const ABOUT_TO_END_WINDOW_MS = 5 * 60_000;
export const MAX_REDIRECT_URIS = 10;
/** Two hours unless offline.access is asked for. docs.x.com, authorization-code page, read 31 Dec 2026. */
export const TOKEN_LIFETIME_MS = 2 * 60 * 60_000;
/** The day X retires the old sign-in (OAuth 1.0a). docs.x.com, developer apps page, read 31 Dec 2026. */
export const OLD_SIGNIN_END_DATE = "2027-03-31";
/** docs.x.com, MCP page, read 31 Dec 2026. */
export const X_AUTH_ENDPOINT = "https://x.com/i/oauth2/authorize";

export type TokenStatus = "good" | "about to end" | "ended" | "no date on record";

const ALLOWED_READ_SCOPES = new Set([
  "tweet.read",
  "users.read",
  "follows.read",
  "like.read",
  "list.read",
  "bookmark.read",
  "space.read",
  "block.read",
  "mute.read",
  "offline.access",
]);
const FORBIDDEN_SCOPE_RE = /(?:^|\.)(?:write|delete|manage|post)$|^dm\./i;

export interface XSignInConfig {
  clientId: string;
  testClientId?: string;
  liveClientId?: string;
  redirectUri: string;
  registeredRedirectUris: readonly string[];
  scopes: readonly string[];
}

export interface RandomSource {
  stateBytes: Uint8Array;
  verifierBytes: Uint8Array;
}

export interface KeptSignInState {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  scopes: string[];
  createdAt: number;
  used: boolean;
}

export type ConfigVerdict = { ok: true } | { ok: false; reasons: string[] };
export type StartSignInResult =
  | { ok: true; authUrl: string; kept: KeptSignInState }
  | { ok: false; reasons: string[] };
export type CheckReturnResult =
  | { ok: true; code: string; state: string; redirectUri: string; nextKept: KeptSignInState }
  | { ok: false; reason: string };

export interface ReturnParams {
  code?: unknown;
  state?: unknown;
  error?: unknown;
}

export interface TokenRecord {
  expiresAt?: number | null;
  accessToken?: string;
  refreshToken?: string;
}

// Pure synchronous SHA-256 (FIPS 180-4) so PKCE works identically in Workers and Node with no async.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(input);
  buf[input.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

const B64URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64URL_CHARS[(triplet >> 18) & 63];
    out += B64URL_CHARS[(triplet >> 12) & 63];
    if (i + 1 < bytes.length) out += B64URL_CHARS[(triplet >> 6) & 63];
    if (i + 2 < bytes.length) out += B64URL_CHARS[triplet & 63];
  }
  return out;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isValidRedirectUri(raw: string): boolean {
  if (!raw || raw !== raw.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol === "http:" && parsed.hostname === "127.0.0.1") return true;
  return false;
}

/**
 * Validate redirect URIs (https, or http only on 127.0.0.1; exact match including slash; max 10),
 * separate test vs live app ids, and read-only scopes.
 */
export function checkConfig(config: XSignInConfig | null | undefined): ConfigVerdict {
  const reasons: string[] = [];
  if (!config || typeof config !== "object") {
    return { ok: false, reasons: ["could not read config."] };
  }
  if (typeof config.clientId !== "string" || !config.clientId.trim()) {
    reasons.push("clientId is missing.");
  }
  if (
    typeof config.testClientId === "string" &&
    typeof config.liveClientId === "string" &&
    config.testClientId.trim() &&
    config.testClientId.trim() === config.liveClientId.trim()
  ) {
    reasons.push("test and live app ids must be different.");
  }
  if (!Array.isArray(config.registeredRedirectUris) || config.registeredRedirectUris.length === 0) {
    reasons.push("no registered redirect URIs on record.");
  } else {
    if (config.registeredRedirectUris.length > MAX_REDIRECT_URIS) {
      reasons.push(`too many redirect URIs (${config.registeredRedirectUris.length} > ${MAX_REDIRECT_URIS}).`);
    }
    for (const uri of config.registeredRedirectUris) {
      if (typeof uri !== "string" || !isValidRedirectUri(uri)) {
        reasons.push(`invalid redirect URI: ${String(uri)} (must be https, or http on 127.0.0.1).`);
      }
    }
  }
  if (typeof config.redirectUri !== "string" || !isValidRedirectUri(config.redirectUri)) {
    reasons.push("redirectUri must be https (or http only on 127.0.0.1).");
  } else if (
    Array.isArray(config.registeredRedirectUris) &&
    !config.registeredRedirectUris.includes(config.redirectUri)
  ) {
    reasons.push("redirectUri does not exactly match any registered redirect URI (trailing slash included).");
  }
  if (!Array.isArray(config.scopes) || config.scopes.length === 0) {
    reasons.push("at least one read-only scope is required.");
  } else {
    for (const rawScope of config.scopes) {
      const scope = typeof rawScope === "string" ? rawScope.trim().toLowerCase() : "";
      if (!scope) {
        reasons.push("empty scope is not allowed.");
        continue;
      }
      if (FORBIDDEN_SCOPE_RE.test(scope)) {
        reasons.push(`scope "${scope}" is refused because it writes, posts, or reads direct messages.`);
        continue;
      }
      if (!ALLOWED_READ_SCOPES.has(scope)) {
        reasons.push(`scope "${scope}" is not on the read-only allowlist.`);
      }
    }
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/**
 * Start OAuth 2.0 + PKCE using caller-provided random bytes and timestamp.
 */
export function startSignIn(
  random: RandomSource | null | undefined,
  config: XSignInConfig | null | undefined,
  now: number,
): StartSignInResult {
  const verdict = checkConfig(config);
  if (!verdict.ok) {
    return verdict;
  }
  if (!Number.isFinite(now)) {
    return { ok: false, reasons: ["timestamp is invalid."] };
  }
  if (
    !random ||
    !(random.stateBytes instanceof Uint8Array) ||
    random.stateBytes.length < 16 ||
    !(random.verifierBytes instanceof Uint8Array) ||
    random.verifierBytes.length < 32
  ) {
    return { ok: false, reasons: ["random source needs at least 16 state bytes and 32 verifier bytes."] };
  }
  const state = base64UrlEncode(random.stateBytes);
  const codeVerifier = base64UrlEncode(random.verifierBytes);
  const challengeBytes = sha256Bytes(new TextEncoder().encode(codeVerifier));
  const codeChallenge = base64UrlEncode(challengeBytes);
  const scopes = [...new Set(config!.scopes.map((s) => s.trim()))];
  const url = new URL(X_AUTH_ENDPOINT);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config!.clientId.trim());
  url.searchParams.set("redirect_uri", config!.redirectUri);
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return {
    ok: true,
    authUrl: url.toString(),
    kept: {
      state,
      codeVerifier,
      redirectUri: config!.redirectUri,
      scopes,
      createdAt: now,
      used: false,
    },
  };
}

/**
 * Verify OAuth return params against kept state.
 * Never includes the code or verifier in error reasons.
 */
export function checkReturn(
  params: ReturnParams | null | undefined,
  kept: KeptSignInState | null | undefined,
  now: number,
): CheckReturnResult {
  if (!params || typeof params !== "object") {
    return { ok: false, reason: "could not read return parameters." };
  }
  if (!kept || typeof kept !== "object" || typeof kept.state !== "string" || !Number.isFinite(kept.createdAt)) {
    return { ok: false, reason: "no saved sign-in state on record." };
  }
  if (!Number.isFinite(now)) {
    return { ok: false, reason: "timestamp is invalid." };
  }
  if (kept.used === true) {
    return { ok: false, reason: "sign-in state was already used." };
  }
  if (now < kept.createdAt) {
    return { ok: false, reason: "return timestamp is earlier than sign-in start." };
  }
  if (now - kept.createdAt >= STATE_MAX_AGE_MS) {
    return { ok: false, reason: "sign-in state expired (10 minute limit)." };
  }
  if (typeof params.error === "string" && params.error.trim()) {
    return { ok: false, reason: "provider returned a sign-in error." };
  }
  if (typeof params.state !== "string" || !params.state || !timingSafeEqual(params.state, kept.state)) {
    return { ok: false, reason: "state does not match." };
  }
  if (typeof params.code !== "string" || !params.code.trim() || /\s/.test(params.code)) {
    return { ok: false, reason: "authorization code is missing or invalid." };
  }
  return {
    ok: true,
    code: params.code,
    state: kept.state,
    redirectUri: kept.redirectUri,
    nextKept: { ...kept, used: true },
  };
}

/**
 * Classify token freshness without guessing lifetimes when no expiry date is on record.
 */
export function tokenState(
  token: TokenRecord | null | undefined,
  now: number,
  soonMs = ABOUT_TO_END_WINDOW_MS,
): TokenStatus {
  if (!token || typeof token !== "object" || token.expiresAt === null || token.expiresAt === undefined) {
    return "no date on record";
  }
  if (!Number.isFinite(token.expiresAt) || !Number.isFinite(now)) {
    return "no date on record";
  }
  if (now >= token.expiresAt) {
    return "ended";
  }
  if (token.expiresAt - now <= soonMs) {
    return "about to end";
  }
  return "good";
}

const SENSITIVE_KEY_RE =
  /^(?:code|verifier|codeverifier|code_verifier|token|accesstoken|access_token|refreshtoken|refresh_token|secret|clientsecret|client_secret|authorization|password)$/i;
const SENSITIVE_PARAM_RE =
  /([?&](?:code|code_verifier|access_token|refresh_token|client_secret|token|secret)=)[^&#\s]*/gi;

/**
 * Redact verifiers, codes, tokens, and secrets so they are never printed, even in errors.
 */
export function safeToShow(value: unknown, secrets: readonly string[] = []): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: String(safeToShow(value.message, secrets)) };
  }
  if (typeof value === "string") {
    let out = value;
    for (const s of secrets) {
      if (s && s.length >= 4) {
        out = out.split(s).join("[redacted]");
      }
    }
    return out.replace(SENSITIVE_PARAM_RE, "$1[redacted]").replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, "$1 [redacted]");
  }
  if (Array.isArray(value)) {
    return value.map((item) => safeToShow(item, secrets));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[redacted]";
      } else {
        out[k] = safeToShow(v, secrets);
      }
    }
    return out;
  }
  return value;
}
