// GET /_edge/version (H-512WNB): which build is live, checkable from a phone browser.
// Answered by the Worker itself, like /_edge/health, so it never wakes the container.
//   version      this deploy's Cloudflare version id (wrangler.toml [version_metadata]), else "unknown"
//   commit_hash  GIT_COMMIT var when the deploy sets it, else the version tag (wrangler deploy --tag), else null
// Nothing secret is read or returned.

export interface VersionEnv {
  CF_VERSION_METADATA?: { id?: string; tag?: string; timestamp?: string };
  GIT_COMMIT?: string;
}

export interface EdgeVersion {
  version: string;
  commit_hash: string | null;
  deployed_at: string | null;
}

export function edgeVersion(env: VersionEnv): EdgeVersion {
  const meta = env.CF_VERSION_METADATA;
  const commit = env.GIT_COMMIT?.trim() || meta?.tag?.trim() || null;
  return {
    version: meta?.id || "unknown",
    commit_hash: commit,
    deployed_at: meta?.timestamp || null,
  };
}

export function versionRoute(request: Request, env: VersionEnv): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json({ ok: false, error: "GET only" }, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  return Response.json(edgeVersion(env), { headers: { "cache-control": "no-store" } });
}
