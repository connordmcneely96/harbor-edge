// Scrapling setup (GOAL #55, session S6; nodes NP-FABRIC-REGISTRY / MCP-IN / ADAPTER / CONFORM).
// Scrapling (https://scrapling.readthedocs.io) is a Python scraping framework with its own MCP server.
// Python can't run inside this Worker, so Harbor will reach a Scrapling MCP server running elsewhere.
// This file is configuration only: where that server is and what Harbor may ask of it. No fetching yet.
// Out of scope here: the full Scrapling API, anti-bot (StealthyFetcher), export formats, AI extraction.

export const SCRAPLING_CONFIG_VERSION = "scrapling-config-v1";

export interface ScraplingConfig {
  version: string;
  /** The Scrapling MCP server Harbor would call, from SCRAPLING_MCP_URL. null = not set up yet. */
  mcpUrl: string | null;
  /** The plain HTTP fetcher only: no browser, no stealth. */
  fetcher: "http";
  timeoutMs: number;
  maxBytes: number;
  /** True only once a server URL is set; until then `scrape` answers as a placeholder. */
  enabled: boolean;
}

export const SCRAPLING_DEFAULTS = { fetcher: "http", timeoutMs: 15_000, maxBytes: 512 * 1024 } as const;

/** Reads the config from the environment. Only an https URL counts; anything else is ignored. */
export function scraplingConfig(env: { SCRAPLING_MCP_URL?: string } = {}): ScraplingConfig {
  let mcpUrl: string | null = null;
  try {
    const u = new URL(env.SCRAPLING_MCP_URL ?? "");
    if (u.protocol === "https:" && !u.username && !u.password) mcpUrl = u.toString();
  } catch { /* not set or not a URL */ }
  return { version: SCRAPLING_CONFIG_VERSION, mcpUrl, ...SCRAPLING_DEFAULTS, enabled: mcpUrl !== null };
}
