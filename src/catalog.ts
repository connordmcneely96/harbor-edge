/**
 * Tool catalog, first slice (runway 255 / 647Y): read only.
 *
 * Every tool Harbor has today as one list: MCP servers (MCP_SERVERS), skills (the generated registry) and agents
 * (src/agent-records.ts). Built from those, never from a second hand-kept list. Who pays comes from the provider rules.
 *
 * Say only what is known: a missing value is "Not recorded", a server the gate has not approved is "Not checked yet".
 * Nothing here holds a key, a token or a full address: an MCP server is named by its host only.
 * Descriptions are other people's text. They are plain strings; the screen must show them as text, never as HTML.
 */

import { AGENT_RECORDS, type AgentRecord } from "./agent-records";
import { listGated, mcpServers, safeUrl, type McpServer } from "./mcp";
import { checkPayment, providerOfEngine } from "./provider-rules";
import { SKILLS, type SkillEntry } from "./skills-data";

export const CATALOG_VERSION = "catalog-v1";
export const NOT_RECORDED = "Not recorded";
export const NOT_CHECKED = "Not checked yet";
export const NOT_REACHED = "Not reached";
export const A_PERSON_DECIDES = "A person decides";

export type CatalogKind = "mcp" | "skill" | "agent";
/** What the tool gate holds for a server. `null` = the gate's records were not read, which is never shown as approved. */
export type GateState = "approved" | "changed" | "revoked" | "none" | null;
/** Whether a server answered. `null` = not asked. */
export type Reached = "yes" | "sign-in" | "no" | null;

export interface CatalogEntry {
  id: string;
  name: string;
  kind: CatalogKind;
  /** Who made it, or where it comes from. */
  maker: string;
  license: string;
  description: string;
  /** What it can read or change. */
  can: string;
  /** Who pays. */
  pays: string;
  state: { code: string; label: string };
  /** MCP servers only: whether the screen may offer Check / Turn on / Turn off. False while a server isn't set up. */
  switch?: boolean;
  /** Approved by a person, whether or not it answers right now: a server that is down can still be turned off. */
  on?: boolean;
}

export interface Catalog {
  version: string;
  entries: CatalogEntry[];
}

export interface CatalogInput {
  /** The MCP_SERVERS value. */
  servers?: string;
  /** Harbor's own app servers. Listed, never asked: asking would start a sleeping container just to draw a page. */
  own?: McpServer[];
  /** Names of own servers whose set-up isn't finished. */
  notSetUp?: string[];
  /** A server's token by name; never leaves this file. Only used to ask the server whether it answers. */
  token?: (name: string) => string | undefined;
  /** What the tool gate says for a server. Leave out when the gate's records can't be read. */
  gate?: (name: string) => GateState;
  /** Test seam for the network. */
  send?: (req: Request) => Promise<Response>;
  skills?: SkillEntry[];
  agents?: AgentRecord[];
  /** How long to wait for all servers together, in ms. */
  waitMs?: number;
}

const text = (s: unknown, max = 300): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");
const orNotRecorded = (s: unknown): string => text(s) || NOT_RECORDED;

const PAYER_WORDS: Record<string, string> = {
  "own-runtime": "The person's own plan, on their side",
  "own-key": "The person's own API key",
  "free-pool": "The free pool (public work only)",
};

export function skillEntry(s: SkillEntry): CatalogEntry {
  return {
    id: `skill:${s.id}`,
    name: text(s.name, 80) || text(s.id, 80),
    kind: "skill",
    maker: s.kind === "harbor" ? "Harbor (this repo)" : orNotRecorded(s.source),
    license: orNotRecorded(s.license),
    description: orNotRecorded(s.description),
    can: "Instructions only. Harbor lists a skill; it never fetches, installs or runs one.",
    pays: "Nobody: a file in this repo",
    state: { code: "listed", label: "Listed" },
  };
}

export function agentEntry(r: AgentRecord): CatalogEntry {
  const provider = providerOfEngine(r.engine);
  let pays = NOT_RECORDED;
  if (r.pays) {
    pays = PAYER_WORDS[r.pays] ?? NOT_RECORDED;
    if (!provider) pays += `. ${NOT_RECORDED}: no payment rule for this engine`;
    else {
      const d = checkPayment({ provider, way: r.pays });
      pays += d.allowed ? `. Allowed by the rules (${provider})` : d.answer === "ask" ? `. ${A_PERSON_DECIDES}` : `. Refused by the rules (${provider})`;
    }
  }
  return {
    id: `agent:${r.id}`,
    name: text(r.names[0], 80) || text(r.id, 80),
    kind: "agent",
    maker: provider ? provider[0]!.toUpperCase() + provider.slice(1) + " (engine)" : NOT_RECORDED,
    license: NOT_RECORDED,
    description: r.harness ? `Runs on ${text(r.harness, 80)}. Reached by ${r.reach}.` : `Reached by ${r.reach}.`,
    can: r.work?.length ? `Takes work of kind: ${r.work.map((w) => text(w, 30)).join(", ")}` : NOT_RECORDED,
    pays,
    state: { code: "listed", label: "Listed" },
  };
}

/** The host only: the path may carry an id, and credentials never belong here. */
const hostOf = (url: string): string => { try { return new URL(safeUrl(url) ?? "").host || NOT_RECORDED; } catch { return NOT_RECORDED; } };

export function mcpEntry(s: McpServer, reached: Reached, gate: GateState): CatalogEntry {
  const state =
    reached === "no" ? { code: "not-reached", label: NOT_REACHED }
    : reached === "sign-in" ? { code: "not-reached", label: "Needs sign-in" }
    : gate === "changed" ? { code: "off", label: "Changed, so it is off" }
    : gate === "approved" ? { code: "approved", label: "Approved by a person" }
    : gate === "revoked" ? { code: "off", label: "Turned off" }
    : { code: "not-checked", label: NOT_CHECKED };
  return {
    id: `mcp:${s.name}`,
    name: s.name,
    kind: "mcp",
    maker: `Served from ${hostOf(s.url)}`,
    license: NOT_RECORDED,
    // A server's own words are not shown until the gate has approved what it lists.
    description: NOT_RECORDED,
    can: gate === "approved" ? "Read-only tools only; Harbor never runs one that changes things" : "Not known until a person checks it",
    pays: NOT_RECORDED,
    state,
    switch: true,
    on: gate === "approved",
  };
}

/** Whether a server answers a tool listing. Never throws; says nothing about what it lists. */
async function reaches(s: McpServer, input: CatalogInput): Promise<Reached> {
  try {
    await listGated(s, input.token?.(s.name), input.send, async () => "not checked");
    return "yes";
  } catch (err) {
    return /needs sign-in/.test(String((err as Error)?.message)) ? "sign-in" : "no";
  }
}

/** One server that fails or hangs never stops the rest. */
async function probe(servers: McpServer[], input: CatalogInput): Promise<Reached[]> {
  const wait = new Promise<Reached>((resolve) => setTimeout(() => resolve("no"), input.waitMs ?? 8_000));
  return Promise.all(servers.map((s) => Promise.race([reaches(s, input), wait])));
}

export async function buildCatalog(input: CatalogInput = {}): Promise<Catalog> {
  const servers = mcpServers(input.servers);
  const reached = await probe(servers, input);
  return {
    version: CATALOG_VERSION,
    entries: [
      ...servers.map((s, i) => mcpEntry(s, reached[i]!, input.gate?.(s.name) ?? null)),
      ...(input.own ?? []).filter((o) => !servers.some((s) => s.name === o.name)).map((s) => {
        const e = mcpEntry(s, null, input.gate?.(s.name) ?? null);
        return input.notSetUp?.includes(s.name) ? { ...e, can: "Nothing yet", switch: false, state: { code: "not-reached", label: "Not set up yet" } } : e;
      }),
      ...(input.skills ?? SKILLS).map(skillEntry),
      ...(input.agents ?? AGENT_RECORDS).map(agentEntry),
    ],
  };
}
