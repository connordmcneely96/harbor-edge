// Craft Anything slice (GOAL #45, session S8; nodes NP-FABRIC-REGISTRY / ADAPTER / CONFORM).
// Idea from https://github.com/storytold/craft-anything: study how software works from the outside
// (clean room: only what any visitor sees), then craft your own. This is the "Study" step only, as a
// tiny CLI that MCP clients (or a phone browser) reach through /_intake/craft (HARBOR_INTERNAL_KEY).
// Build / Check / Ready, WebAssembly and agent integration are out of scope for now.
//
// Commands:  help  |  study <https-url>  |  scrape <https-url> (placeholder; Scrapling, GOAL #55)

import { scraplingConfig, type ScraplingConfig } from "./scrapling/config";

export const CRAFT_VERSION = "craft-cli-v1";

/** What `study` reports. Only public, outside-visible facts; never anything behind a login. */
export interface CraftStudy {
  url: string;
  status: number;
  contentType: string;
  server: string | null;
  title: string | null;
  description: string | null;
  generator: string | null;
  scripts: number;
  stylesheets: number;
  links: number;
  forms: number;
  hints: string[];
}

/** What `scrape` reports for now: a placeholder until a Scrapling MCP server is wired in. */
export interface CraftScrape {
  url: string;
  placeholder: true;
  engine: "scrapling";
  config: ScraplingConfig;
  note: string;
}

export interface CraftResult {
  ok: boolean;
  version: string;
  command: string;
  output?: string;
  study?: CraftStudy;
  scrape?: CraftScrape;
  error?: string;
}

const HELP = [
  `craft (${CRAFT_VERSION}): study how software works from the outside, clean room.`,
  "  help              this text",
  "  study <url>       fetch a public https page and report its visible structure",
  "  scrape <url>      placeholder: will scrape a public https page through Scrapling",
].join("\n");

const MAX_BYTES = 512 * 1024;

/** Framework / platform fingerprints visible in a page's HTML or headers. */
const HINTS: [string, RegExp][] = [
  ["next.js", /__NEXT_DATA__|\/_next\//],
  ["nuxt", /__NUXT__|\/_nuxt\//],
  ["react", /data-reactroot|react-dom/],
  ["vue", /data-v-[0-9a-f]{6,}|vue(\.runtime)?(\.global)?(\.prod)?\.js/],
  ["svelte", /svelte-[a-z0-9]{5,}|__sveltekit/],
  ["angular", /ng-version=/],
  ["astro", /astro-island|data-astro-/],
  ["wordpress", /wp-content\/|wp-includes\//],
  ["webassembly", /\.wasm\b/],
  ["service-worker", /serviceWorker\.register/],
];

/** Splits a command line into words; "double quotes" keep spaces. */
export function parseCommand(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? "");
}

const pick = (html: string, re: RegExp): string | null => {
  const v = html.match(re)?.[1]?.replace(/\s+/g, " ").trim();
  return v ? v.slice(0, 300) : null;
};
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

/** Pure: turns a page's HTML and headers into a study. */
export function studyHtml(url: string, status: number, headers: Headers, html: string): CraftStudy {
  const head = [...headers].map(([k, v]) => `${k}: ${v}`).join("\n");
  const hints = HINTS.filter(([, re]) => re.test(html) || re.test(head)).map(([name]) => name);
  const powered = headers.get("x-powered-by");
  if (powered) hints.push(`x-powered-by: ${powered.slice(0, 60)}`);
  return {
    url,
    status,
    contentType: headers.get("content-type") ?? "",
    server: headers.get("server"),
    title: pick(html, /<title[^>]*>([\s\S]*?)<\/title>/i),
    description: pick(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i),
    generator: pick(html, /<meta[^>]+name=["']generator["'][^>]+content=["']([^"']*)["']/i),
    scripts: count(html, /<script\b/gi),
    stylesheets: count(html, /<link\b[^>]*rel=["']?stylesheet/gi),
    links: count(html, /<a\b[^>]*href=/gi),
    forms: count(html, /<form\b/gi),
    hints,
  };
}

/** Only public https URLs on a named host; no IP literals, localhost or internal names. */
export function publicUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || /\.(local|internal|localhost)$/.test(host)) return null;
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  return u;
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, MAX_BYTES));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, all.length - at);
    all.set(part, at);
    at += part.length;
    if (at >= all.length) break;
  }
  return new TextDecoder().decode(all);
}

/** Runs one CLI command. `fetcher` is injectable so tests stay offline. */
export async function runCraft(line: string, fetcher: typeof fetch = fetch, env: { SCRAPLING_MCP_URL?: string } = {}): Promise<CraftResult> {
  const [cmd = "help", ...args] = parseCommand(line.trim());
  const base = { version: CRAFT_VERSION, command: cmd };
  if (cmd === "help" || cmd === "--help") return { ...base, ok: true, output: HELP };
  if (cmd === "study") {
    const target = args[0] ? publicUrl(args[0]) : null;
    if (!target) return { ...base, ok: false, error: "study needs a public https URL, e.g. study https://example.com" };
    try {
      const res = await fetcher(target.toString(), { redirect: "follow", headers: { "user-agent": `harbor-craft/${CRAFT_VERSION}`, accept: "text/html,*/*;q=0.5" } });
      const html = await readCapped(res);
      return { ...base, ok: true, study: studyHtml(target.toString(), res.status, res.headers, html) };
    } catch (err) {
      return { ...base, ok: false, error: `fetch failed: ${String(err).slice(0, 200)}` };
    }
  }
  if (cmd === "scrape") {
    const target = args[0] ? publicUrl(args[0]) : null;
    if (!target) return { ...base, ok: false, error: "scrape needs a public https URL, e.g. scrape https://example.com" };
    const config = scraplingConfig(env);
    const note = config.enabled
      ? "Scrapling server configured; scraping through it is not built yet (placeholder)."
      : "Scrapling is not set up yet (no SCRAPLING_MCP_URL); nothing was fetched (placeholder).";
    return { ...base, ok: true, scrape: { url: target.toString(), placeholder: true, engine: "scrapling", config, note } };
  }
  return { ...base, ok: false, error: `unknown command "${cmd}". Try: help` };
}

/** /_intake/scrape: GET alone = Scrapling setup status (200); GET ?url=<https-url> = the `scrape` placeholder. */
export async function scrapeRoute(url: URL, env: { SCRAPLING_MCP_URL?: string } = {}): Promise<Response> {
  const target = url.searchParams.get("url");
  if (target === null) return Response.json({ ok: true, version: CRAFT_VERSION, command: "scrape", config: scraplingConfig(env) });
  const result = await runCraft(`scrape ${target.replace(/\s+/g, "").slice(0, 2000)}`, fetch, env);
  console.log(JSON.stringify({ route: "/_intake/scrape", ok: result.ok }));
  return Response.json(result, { status: result.ok ? 200 : 400 });
}

/** The route body: GET ?cmd=… or POST {"command": "…"} (what an MCP tool sends). */
export async function craftRoute(request: Request, url: URL, fetcher: typeof fetch = fetch): Promise<Response> {
  let line = url.searchParams.get("cmd") ?? "";
  if (request.method === "POST") {
    const body = (await request.json().catch(() => null)) as { command?: unknown } | null;
    if (!body || typeof body.command !== "string") return Response.json({ ok: false, version: CRAFT_VERSION, error: 'POST {"command": "…"}' }, { status: 400 });
    line = body.command;
  }
  const result = await runCraft(line.slice(0, 2000), fetcher);
  console.log(JSON.stringify({ route: "/_intake/craft", command: result.command, ok: result.ok }));
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
