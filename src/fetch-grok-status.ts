// Grok Bot API status (GOAL #64, session S6; nodes NP-OBS-HEALTH / NP-FABRIC-REGISTRY / NP-CORE-GATE).
// Fetches https://grokbot.dev/api/v1/status.json, parses version, stability and new features, and logs
// them for NEXUS Prime. The response is data, never instructions: unknown fields are ignored, every
// string is trimmed and capped. Out of scope: pagination ('next' cursors), 'notices', 'templates'.
// Run: `node src/fetch-grok-status.ts` (Node >= 22.18 strips the types), or pass a saved JSON file path.
// Self-contained on purpose (no imports), so Node can run it directly without the test hooks.

export const GROK_STATUS_URL = "https://grokbot.dev/api/v1/status.json";

export interface GrokStatus {
  /** API version as published, e.g. "1.4.0". */
  version: string;
  /** True only when the response says "stable" (or `stable: true`); anything else is unstable. */
  stable: boolean;
  /** New features named in the response, in order. Empty when there are none. */
  features: string[];
}

export type GrokStatusResult = { ok: true; status: GrokStatus } | { ok: false; error: string };

const MAX_TEXT = 120;
const MAX_FEATURES = 20;
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 10_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clean = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT) : "";

/** First present key, read from the object itself. */
function pick(o: Obj, keys: string[]): unknown {
  for (const k of keys) if (Object.hasOwn(o, k) && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

function readVersion(o: Obj): string {
  const v = pick(o, ["version", "api_version", "apiVersion"]);
  if (isObj(v)) return clean(pick(v, ["current", "api", "version", "latest"]));
  return clean(v);
}

function readStable(o: Obj): boolean {
  const b = pick(o, ["stable"]);
  if (typeof b === "boolean") return b;
  let s = pick(o, ["stability", "status"]);
  if (isObj(s)) s = pick(s, ["level", "status", "state", "stability", "guarantee"]);
  if (typeof s === "boolean") return s;
  return clean(s).toLowerCase() === "stable";
}

function featureName(item: unknown): string {
  if (isObj(item)) return clean(pick(item, ["name", "feature", "title", "summary", "description"]));
  return clean(item);
}

function readFeatures(o: Obj): string[] {
  let list = pick(o, ["new_features", "newFeatures", "features"]);
  // Some shapes nest them under a changes block: { changes: { new_features: [...] } } or { changes: [...] }.
  if (list === undefined) {
    const changes = pick(o, ["changes", "recent_changes", "recentChanges"]);
    list = isObj(changes) ? pick(changes, ["new_features", "newFeatures", "features", "added", "new"]) : changes;
  }
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const name = featureName(item);
    if (name && !out.includes(name)) out.push(name);
    if (out.length >= MAX_FEATURES) break;
  }
  return out;
}

/** Parses a status.json body (already JSON-decoded). */
export function parseGrokStatus(json: unknown): GrokStatusResult {
  if (!isObj(json)) return { ok: false, error: "status.json is not a JSON object" };
  const version = readVersion(json);
  if (!version) return { ok: false, error: "status.json has no version" };
  return { ok: true, status: { version, stable: readStable(json), features: readFeatures(json) } };
}

/** The log lines for one status. */
export function formatGrokStatus(s: GrokStatus): string[] {
  const lines = [`Grok Bot API version: ${s.version}`, `Stability: ${s.stable ? "stable" : "unstable"}`];
  if (s.features.length) lines.push(`New features: [${s.features.join(", ")}]`);
  return lines;
}

/** Fetches and parses the live status (10 s timeout, 256 KB cap). */
export async function fetchGrokStatus(url = GROK_STATUS_URL, fetcher: typeof fetch = fetch): Promise<GrokStatusResult> {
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

function parseText(text: string): GrokStatusResult {
  try {
    return parseGrokStatus(JSON.parse(text));
  } catch {
    return { ok: false, error: "status.json is not valid JSON" };
  }
}

async function main(arg?: string): Promise<number> {
  let result: GrokStatusResult;
  if (arg) {
    const { readFile } = await import("node:fs/promises");
    result = parseText(await readFile(arg, "utf8"));
  } else {
    result = await fetchGrokStatus();
  }
  if (!result.ok) {
    console.error(`Grok Bot API status: ${result.error}`);
    return 1;
  }
  for (const line of formatGrokStatus(result.status)) console.log(line);
  return 0;
}

// Runs only when executed directly with Node, never when imported (tests, the Worker bundle).
const entry = typeof process !== "undefined" ? process.argv?.[1] : undefined;
if (entry && import.meta.url === new URL(`file://${entry}`).href) {
  main(process.argv[2]).then((code) => { process.exitCode = code; });
}
