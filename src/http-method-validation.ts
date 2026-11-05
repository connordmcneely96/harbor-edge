/**
 * HTTP method validation for the edge's API routes (issue #59).
 *
 * Each known route lists the methods it accepts. A request on a known route with any
 * other method gets 405 Method Not Allowed and an `Allow` header (RFC 9110 §15.5.6).
 * Unknown paths and allowed methods return null, so the caller carries on unchanged
 * (the container's Response is never touched, AGENTS.md rule 4).
 */

export interface MethodRule {
  /** Matches the URL pathname; a trailing slash is ignored. */
  pattern: RegExp;
  /** Upper-case methods the route accepts. HEAD goes with GET; OPTIONS keeps CORS preflight working. */
  allow: readonly string[];
}

export const METHOD_RULES: readonly MethodRule[] = [
  { pattern: /^\/api\/bots$/, allow: ["GET", "HEAD", "OPTIONS"] },
  { pattern: /^\/api\/bots\/[^/]+$/, allow: ["GET", "HEAD", "OPTIONS"] },
  { pattern: /^\/api\/test$/, allow: ["GET", "HEAD", "OPTIONS"] },
];

/** The allowed methods for a pathname, or null when no rule covers it. */
export function allowedMethods(pathname: string, rules: readonly MethodRule[] = METHOD_RULES): readonly string[] | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return rules.find((r) => r.pattern.test(path))?.allow ?? null;
}

/** A 405 Response when `method` isn't allowed on a known route; otherwise null. */
export function validateMethod(
  pathname: string,
  method: string,
  rules: readonly MethodRule[] = METHOD_RULES,
): Response | null {
  const allow = allowedMethods(pathname, rules);
  if (!allow || allow.includes(method.toUpperCase())) return null;
  return Response.json(
    { error: "method_not_allowed", message: "Method not allowed", method: method.toUpperCase(), allow },
    { status: 405, headers: { Allow: allow.join(", ") } },
  );
}
