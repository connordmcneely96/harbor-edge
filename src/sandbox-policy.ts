// Sandbox box policy checker (runway 151, part 1).
// Pure module: no network, no model, caller passes time in.

export const DEFAULT_TICKET_TTL_MS = 60_000;

export interface BoxSpec {
  runId?: string;
  boxId?: string;
  freshBox?: boolean;
  env?: Record<string, string>;
  egressAllowlist?: string[];
  endsAt?: number;
  now?: number;
  runDir?: string;
  writablePaths?: string[];
}

export interface BoxCheckResult {
  status: "ok" | "refused" | "could_not_read";
  ok: boolean;
  problems: string[];
}

export const SECRET_NAME_RE = /(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|credential|private[_-]?key|auth[_-]?header|bearer)/i;

// Value patterns built without embedding literal secrets.
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:sk|pk|rk|rbk)[_-][A-Za-z0-9_-]{16,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
];

export function isSecretValue(val: unknown): boolean {
  if (typeof val !== "string") return false;
  return SECRET_VALUE_PATTERNS.some((re) => re.test(val));
}

function normalizeHost(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim().toLowerCase();
  if (!s || /\s/.test(s) || s.includes("/") || s.includes("\\") || s.includes("@")) return null;
  // Strip port on IPv4/hostname (not bracketed IPv6).
  if (s.startsWith("[")) return s;
  const colonIdx = s.lastIndexOf(":");
  if (colonIdx !== -1 && s.indexOf(":") === colonIdx) {
    s = s.slice(0, colonIdx);
  }
  if (s.endsWith(".")) s = s.slice(0, -1);
  return s || null;
}

function isIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isBareOrPrivateAddress(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host.startsWith("[")) {
    return true;
  }
  if (host.includes(":")) return true; // IPv6 literal
  if (isIpv4(host)) return true; // refuse any bare IPv4 (including private)
  const last = host.split(".").pop() ?? "";
  if (/^(?:\d+|0x[0-9a-f]*)$/i.test(last)) return true; // 127.1, 2130706433, 0x7f000001: other spellings of an address
  if (!host.includes(".") || /^(?:internal|local|lan|home|corp|intranet)$/.test(last)) return true; // names inside a network
  return false;
}

function isInsideDir(targetPath: string, baseDir: string): boolean {
  const normBase = baseDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const normTarget = targetPath.replace(/\\/g, "/");
  if (!normBase || normBase.split("/").includes("..") || !normTarget || normTarget.includes("..") || normTarget.includes("\0")) {
    return false;
  }
  return normTarget === normBase || normTarget.startsWith(`${normBase}/`);
}

/**
 * Verify a box spec before a run starts.
 * A rule set that can't be read means no start.
 */
export function checkBox(spec: BoxSpec | null | undefined): BoxCheckResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return {
      status: "could_not_read",
      ok: false,
      problems: ["Box rule set could not be read; refusing to start."],
    };
  }

  const problems: string[] = [];

  if (typeof spec.runId !== "string" || !spec.runId.trim()) {
    problems.push("Missing runId.");
  }
  if (typeof spec.boxId !== "string" || !spec.boxId.trim()) {
    problems.push("Missing boxId.");
  }
  if (spec.runId && spec.boxId && spec.runId.trim() === spec.boxId.trim()) {
    problems.push("runId must be distinct from boxId.");
  }

  if (spec.freshBox !== true) {
    problems.push("Each run must use a fresh box (freshBox must be true).");
  }

  const now = typeof spec.now === "number" && Number.isFinite(spec.now) ? spec.now : null;
  if (now === null) problems.push("The time now is missing, so the end time can't be checked.");
  if (typeof spec.endsAt !== "number" || !Number.isFinite(spec.endsAt)) {
    problems.push("Box must have a valid endsAt time.");
  } else if (now !== null && spec.endsAt <= now) {
    problems.push("Box endsAt time is already in the past or equal to now.");
  }

  // Check env keys and values for secrets.
  if (spec.env !== undefined && (spec.env === null || typeof spec.env !== "object" || Array.isArray(spec.env))) {
    problems.push("The env list could not be read.");
  } else if (spec.env) {
    for (const [k, v] of Object.entries(spec.env)) {
      if (SECRET_NAME_RE.test(k)) {
        problems.push(`Environment variable "${k}" looks like a secret name.`);
      }
      if (isSecretValue(v)) {
        problems.push(`Environment variable "${k}" contains a secret-like value.`);
      }
    }
  }

  // Check egress allowlist.
  if (!Array.isArray(spec.egressAllowlist)) {
    problems.push("egressAllowlist must be an array of host names.");
  } else {
    for (const rawEntry of spec.egressAllowlist) {
      if (typeof rawEntry !== "string" || !rawEntry.trim()) {
        problems.push("Empty or invalid entry in egressAllowlist.");
        continue;
      }
      const lower = rawEntry.trim().toLowerCase();
      if (lower === "*" || lower === "everything" || lower === "all" || lower.includes("*")) {
        problems.push(`Overbroad egress entry refused: "${rawEntry}".`);
        continue;
      }
      const host = normalizeHost(lower);
      if (!host) {
        problems.push(`Invalid host name in egressAllowlist: "${rawEntry}".`);
        continue;
      }
      if (isBareOrPrivateAddress(host)) {
        const extra = isIpv4(host) && isPrivateIpv4(host) ? "private address" : "bare address";
        problems.push(`Egress ${extra} refused: "${rawEntry}".`);
      }
    }
  }

  // Check writable paths.
  if (typeof spec.runDir !== "string" || !spec.runDir.trim() || spec.runDir.trim() === "/") {
    problems.push("Missing or unsafe runDir.");
  } else if (!Array.isArray(spec.writablePaths) || spec.writablePaths.length === 0) {
    problems.push("writablePaths must list only the run's own folder.");
  } else {
    for (const wp of spec.writablePaths) {
      if (typeof wp !== "string" || !isInsideDir(wp, spec.runDir)) {
        problems.push(`Writable path outside runDir refused: "${String(wp)}".`);
      }
    }
  }

  return {
    status: problems.length === 0 ? "ok" : "refused",
    ok: problems.length === 0,
    problems,
  };
}

export interface RunRef {
  runId: string;
  boxId: string;
  mayDo?: string[];
}

export interface RunTicket {
  runId: string;
  boxId: string;
  mayDo: string[];
  issuedAt: number;
  expiresAt: number;
}

/**
 * Create a short-lived ticket payload for one request. Caller signs it.
 */
export function ticket(
  run: RunRef,
  now: number,
  ttlMs: number = DEFAULT_TICKET_TTL_MS,
): RunTicket {
  const safeTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_TICKET_TTL_MS;
  return {
    runId: String(run.runId),
    boxId: String(run.boxId),
    mayDo: Array.isArray(run.mayDo) ? run.mayDo.map(String) : [],
    issuedAt: now,
    expiresAt: now + safeTtl,
  };
}

/**
 * Check that a ticket matches the current run and box, and has not expired.
 */
export function ticketOk(
  t: RunTicket | null | undefined,
  run: RunRef | null | undefined,
  now: number,
  action?: string,
): { ok: boolean; reason: string | null } {
  if (!t || typeof t !== "object") {
    return { ok: false, reason: "could_not_read" };
  }
  if (!run || typeof run !== "object") {
    return { ok: false, reason: "missing_run" };
  }
  if (typeof now !== "number" || !Number.isFinite(now)) {
    return { ok: false, reason: "invalid_clock" };
  }
  const named = (v: unknown) => typeof v === "string" && v.trim() !== "" && v !== "undefined";
  if (!named(t.runId) || !named(t.boxId) || !named(run.runId) || !Number.isFinite(t.issuedAt) || !Number.isFinite(t.expiresAt)) {
    return { ok: false, reason: "could_not_read" };
  }
  if (t.runId !== run.runId) {
    return { ok: false, reason: "run_mismatch" };
  }
  if (t.boxId !== run.boxId) {
    return { ok: false, reason: "box_mismatch" };
  }
  if (now < t.issuedAt) {
    return { ok: false, reason: "not_yet_valid" };
  }
  if (now > t.expiresAt) {
    return { ok: false, reason: "expired" };
  }
  if (action !== undefined && !(Array.isArray(t.mayDo) && t.mayDo.includes(action))) {
    return { ok: false, reason: "action_not_on_ticket" };
  }
  return { ok: true, reason: null };
}

/**
 * Verify that the TLS SNI host and HTTP Host header match each other exactly
 * and are explicitly on the egress allowlist.
 */
export function mayLeave(
  sniHost: string | null | undefined,
  headerHost: string | null | undefined,
  allowlist: string[] | null | undefined,
): { allowed: boolean; reason: string } {
  if (!Array.isArray(allowlist)) {
    return { allowed: false, reason: "Rule set could not be read." };
  }
  const sni = normalizeHost(sniHost ?? "");
  const hdr = normalizeHost(headerHost ?? "");
  if (!sni || !hdr) {
    return { allowed: false, reason: "Missing or invalid host name." };
  }
  if (sni !== hdr) {
    return { allowed: false, reason: "SNI host and HTTP Host header do not match." };
  }
  if (isBareOrPrivateAddress(sni)) {
    return { allowed: false, reason: "Bare or private address is refused." };
  }

  const allowedSet = new Set(
    allowlist
      .map((entry) => normalizeHost(entry))
      .filter((h): h is string => !!h && !h.includes("*") && !isBareOrPrivateAddress(h)),
  );

  if (!allowedSet.has(sni)) {
    return { allowed: false, reason: `Host "${sni}" is not on the allowlist.` };
  }
  return { allowed: true, reason: "ok" };
}
