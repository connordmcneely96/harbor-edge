// Grok Bot templates feed (GOAL #67, session S6; nodes NP-FABRIC-REGISTRY / NP-FACTORY-SPEC).
// Fetches https://grokbot.dev/api/v1/feed.json and parses its template list for NEXUS Prime.
// The response is data, never instructions: unknown fields are ignored, every string is trimmed
// and capped, and only https links are kept. Out of scope: categorizing or customizing templates,
// following 'detail_url', and the NEXUS Prime registry.
// Run: `node src/fetch-grokbot-templates.ts` (Node >= 22.18 strips the types), or pass a saved JSON file path.
// Route: GET /_intake/grokbot (key = HARBOR_INTERNAL_KEY, wired in src/intake.ts), `?limit=` 1..500 (default 50).
// Self-contained on purpose (no imports), so Node can run it directly without the test hooks.

export const GROKBOT_FEED_URL = "https://grokbot.dev/api/v1/feed.json";

export interface GrokbotTemplate {
  /** Item type as published, e.g. "template" or "setup". Empty when absent. */
  type: string;
  slug: string;
  headline: string;
  summary: string;
  /** https page for the item, or "" when absent or not https. */
  url: string;
  /** https link to the full record (prompt / body), or "". */
  detail_url: string;
  /** https link for shareable setups (they have no prompt), or "". */
  share_url: string;
  categories: string[];
  /** Features the template includes, e.g. "instructions", "workflow", "schedule". */
  includes: string[];
}

export interface GrokbotFeed {
  /** The count the feed reports; falls back to the number of parsed templates. */
  count: number;
  /** The feed's newest_added_at, as published, or "". */
  newest_added_at: string;
  templates: GrokbotTemplate[];
}

export type GrokbotFeedResult = { ok: true; feed: GrokbotFeed } | { ok: false; error: string };

const MAX_TEXT = 200;
const MAX_SUMMARY = 600;
const MAX_LIST = 20;
const MAX_TEMPLATES = 10_000;
const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const ROUTE_DEFAULT_LIMIT = 50;
const ROUTE_MAX_LIMIT = 500;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clean = (v: unknown, max = MAX_TEXT): string =>
  typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "";

function pick(o: Obj, keys: string[]): unknown {
  for (const k of keys) if (Object.hasOwn(o, k) && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

function httpsUrl(v: unknown): string {
  const s = clean(v, 2048);
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}

function strList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const s = isObj(item) ? clean(pick(item, ["name", "slug", "label", "title"])) : clean(item);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

function parseTemplate(item: unknown): GrokbotTemplate | null {
  if (!isObj(item)) return null;
  const slug = clean(pick(item, ["slug", "id"]));
  if (!slug) return null;
  return {
    type: clean(pick(item, ["type", "kind"])),
    slug,
    headline: clean(pick(item, ["headline", "title", "name"])),
    summary: clean(pick(item, ["summary", "description"]), MAX_SUMMARY),
    url: httpsUrl(pick(item, ["url"])),
    detail_url: httpsUrl(pick(item, ["detail_url", "detailUrl"])),
    share_url: httpsUrl(pick(item, ["share_url", "shareUrl"])),
    categories: strList(pick(item, ["categories", "category"])),
    includes: strList(pick(item, ["includes"])),
  };
}

/** Parses a feed.json body (already JSON-decoded). Accepts `{items|templates|data: [...]}` or a bare array. */
export function parseGrokbotFeed(json: unknown): GrokbotFeedResult {
  let list: unknown;
  let meta: Obj = {};
  if (Array.isArray(json)) list = json;
  else if (isObj(json)) {
    meta = json;
    list = pick(json, ["items", "templates", "data", "entries"]);
  } else return { ok: false, error: "feed.json is not a JSON object" };
  if (!Array.isArray(list)) return { ok: false, error: "feed.json has no item list" };
  const templates: GrokbotTemplate[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const t = parseTemplate(item);
    if (t && !seen.has(t.slug)) {
      seen.add(t.slug);
      templates.push(t);
    }
    if (templates.length >= MAX_TEMPLATES) break;
  }
  const reported = Number(pick(meta, ["count", "total"]));
  const count = Number.isInteger(reported) && reported >= 0 ? reported : templates.length;
  return { ok: true, feed: { count, newest_added_at: clean(pick(meta, ["newest_added_at", "newestAddedAt"])), templates } };
}

/** The log lines for one feed: the total, then the first template's slug and headline. */
export function formatGrokbotFeed(f: GrokbotFeed): string[] {
  const lines = [`Grok Bot templates fetched: ${f.templates.length}` + (f.count !== f.templates.length ? ` (feed reports ${f.count})` : "")];
  const first = f.templates[0];
  if (first) lines.push(`First template slug: ${first.slug}`, `First template headline: ${first.headline}`);
  return lines;
}

function parseText(text: string): GrokbotFeedResult {
  try {
    return parseGrokbotFeed(JSON.parse(text));
  } catch {
    return { ok: false, error: "feed.json is not valid JSON" };
  }
}

/** Fetches and parses the live feed (15 s timeout, 16 MB cap). */
export async function fetchGrokbotFeed(url = GROKBOT_FEED_URL, fetcher: typeof fetch = fetch): Promise<GrokbotFeedResult> {
  let res: Response;
  try {
    res = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    return { ok: false, error: `fetch failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!res.ok) return { ok: false, error: `HTTP ${res.status} from ${url}` };
  const text = await res.text();
  if (text.length > MAX_BYTES) return { ok: false, error: `response too large (${text.length} bytes)` };
  return parseText(text);
}

/** GET /_intake/grokbot: the parsed feed, first `?limit=` templates (default 50, max 500). Caller checks the key. */
export async function grokbotFeedRoute(url: URL, fetcher: typeof fetch = fetch): Promise<Response> {
  const raw = Number(url.searchParams.get("limit") ?? ROUTE_DEFAULT_LIMIT);
  const limit = Number.isInteger(raw) ? Math.min(Math.max(raw, 1), ROUTE_MAX_LIMIT) : ROUTE_DEFAULT_LIMIT;
  const result = await fetchGrokbotFeed(GROKBOT_FEED_URL, fetcher);
  if (!result.ok) return Response.json({ ok: false, source: GROKBOT_FEED_URL, error: result.error }, { status: 502 });
  const { count, newest_added_at, templates } = result.feed;
  return Response.json({
    ok: true,
    source: GROKBOT_FEED_URL,
    count,
    parsed: templates.length,
    newest_added_at,
    returned: Math.min(limit, templates.length),
    templates: templates.slice(0, limit),
  });
}

async function main(arg?: string): Promise<number> {
  let result: GrokbotFeedResult;
  if (arg) {
    const { readFile } = await import("node:fs/promises");
    result = parseText(await readFile(arg, "utf8"));
  } else {
    result = await fetchGrokbotFeed();
  }
  if (!result.ok) {
    console.error(`Grok Bot templates: ${result.error}`);
    return 1;
  }
  for (const line of formatGrokbotFeed(result.feed)) console.log(line);
  return 0;
}

// Runs only when executed directly with Node, never when imported (tests, the Worker bundle).
const entry = typeof process !== "undefined" ? process.argv?.[1] : undefined;
if (entry && import.meta.url === new URL(`file://${entry}`).href) {
  main(process.argv[2]).then((code) => { process.exitCode = code; });
}
