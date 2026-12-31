// Runway 29c, part 1: pick an agent's model, harness, skills and tools.
// Pure code: no network, no model, no clock, no env. Nothing in Harbor calls it yet (part 2 connects it).
// Only an allowed, tested choice can be picked; a costly one, or one that can change things, needs a person.
// No key, token or address with a secret ever comes out: an entry that holds one is refused, and
// every id echoed back is checked first.

export type Kind = "model" | "harness" | "skill" | "tool";
/** Who pays. "unknown" is a real answer and is never shown as free; a missing payer is refused. */
export type Payer = "free" | "plan" | "api-key" | "unknown";

export interface Entry {
  kind: Kind;
  id: string;
  name: string;
  payer: Payer;
  /** Passed the test bake-off. Must be exactly true or false. */
  tested: boolean;
  /** Tool servers only: true = can change things. Missing = not known = treated as can change. */
  writes?: boolean;
  /** Agents that may pick it. Missing = every agent. */
  agents?: string[];
}

export interface Menu { readonly entries: readonly Readonly<Entry>[]; readonly byKey: ReadonlyMap<string, Readonly<Entry>> }
export interface LoadSet { model: string | null; harness: string | null; skills: string[]; tools: string[] }

export type MenuResult = { ok: true; menu: Menu } | { ok: false; errors: string[] };

const KINDS: readonly Kind[] = ["model", "harness", "skill", "tool"];
const PAYERS: readonly Payer[] = ["free", "plan", "api-key", "unknown"];
const FIELDS = new Set(["kind", "id", "name", "payer", "tested", "writes", "agents"]);
const ID_RE = /^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,79}$/;

const SECRET_RES: RegExp[] = [
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_/i,
  /\bxox[abprs]-/i,
  /\bAKIA[0-9A-Z]{16}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\bbearer\s+\S{8,}/i,
  /(?:api[_-]?key|token|secret|passw(?:or)?d|signature|authorization)\s*[=:]/i,
  /https?:\/\/[^\s/?#]*@/i,
  /[?&](?:key|token|secret|sig|signature|api_key|access_token|auth)=/i,
];
/** A long run with a random-looking part. A model's own name ("@cf/deepseek-ai/deepseek-r1-distill-qwen-32b") is long and is not one. */
function longRandom(s: string): boolean {
  return (s.match(/[A-Za-z0-9+/_-]{32,}/g) ?? []).some((run) => {
    const parts = run.split(/[/_+-]+/).filter(Boolean), mixed = /[a-z]/.test(run) && /[A-Z]/.test(run) && /[0-9]/.test(run);
    return parts.some((p) => p.length >= 32 || p.length >= 20 && (/[0-9]/.test(p) || (/[a-z]/.test(p) && /[A-Z]/.test(p)))) || (mixed && run.length / parts.length > 9);
  });
}
export function looksSecret(s: string): boolean {
  return SECRET_RES.some((r) => r.test(s)) || longRandom(s);
}
/** A string that is safe to print: a plain id, never secret-like, else a fixed phrase. */
function safeId(s: unknown): string {
  return typeof s === "string" && ID_RE.test(s) && !looksSecret(s) ? s : "(unreadable id)";
}
const keyOf = (s: string): string => s.normalize("NFKC").trim().toLowerCase();
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Build the menu. Never throws; refuses a bad entry, a repeated id, a missing payer and any secret. */
export function makeMenu(entries: unknown): MenuResult {
  if (!Array.isArray(entries)) return { ok: false, errors: ["could not read the entries: not a list"] };
  const errors: string[] = [];
  const out: Entry[] = [];
  const byKey = new Map<string, Readonly<Entry>>();
  entries.forEach((raw, i) => {
    const at = `entry ${i + 1}`;
    if (!isObj(raw)) return void errors.push(`${at}: not an entry`);
    const bad: string[] = [];
    for (const k of Object.keys(raw)) {
      if (looksSecret(k)) bad.push("a field name that looks like a secret");
      else if (!FIELDS.has(k)) bad.push(`unexpected field ${/^[A-Za-z_]{1,24}$/.test(k) ? k : "(odd name)"}`);
    }
    // Every string the entry holds is scanned, so a secret in any field refuses it.
    const strings: string[] = [];
    for (const v of Object.values(raw)) {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") strings.push(x);
    }
    if (strings.some(looksSecret)) bad.push("holds a key, token or address with a secret");
    if (bad.length) return void errors.push(`${at}: ${[...new Set(bad)].join("; ")}`);

    const { kind, id, name, payer, tested, writes, agents } = raw;
    if (!KINDS.includes(kind as Kind)) bad.push("kind must be model, harness, skill or tool");
    if (typeof id !== "string" || !ID_RE.test(id)) bad.push("id is missing or has odd characters");
    const nm = typeof name === "string" ? name.normalize("NFC").trim() : "";
    if (!nm || nm.length > 60 || /[\p{C}\p{Zl}\p{Zp}]/u.test(nm)) bad.push("name is missing, too long or has control characters");
    if (payer === undefined || payer === null || payer === "") bad.push("no payer");
    else if (!PAYERS.includes(payer as Payer)) bad.push("payer must be free, plan, api-key or unknown");
    if (typeof tested !== "boolean") bad.push("tested must be true or false");
    if (writes !== undefined && typeof writes !== "boolean") bad.push("writes must be true or false");
    if (agents !== undefined && (!Array.isArray(agents) || agents.some((a) => typeof a !== "string" || !ID_RE.test(a)))) bad.push("agents must be a list of agent ids");
    if (bad.length) return void errors.push(`${at}${typeof id === "string" && ID_RE.test(id) ? ` (${id})` : ""}: ${bad.join("; ")}`);

    const e: Entry = { kind: kind as Kind, id: id as string, name: nm, payer: payer as Payer, tested: tested as boolean };
    if (writes !== undefined) e.writes = writes as boolean;
    if (agents !== undefined) e.agents = [...(agents as string[])];
    const k = keyOf(e.id);
    if (byKey.has(k)) return void errors.push(`${at} (${e.id}): the id is already on the menu`);
    byKey.set(k, Object.freeze(e));
    out.push(e);
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, menu: Object.freeze({ entries: Object.freeze(out), byKey }) };
}

export interface Pickable { kind: Kind; id: string; name: string; payer: Payer; payerText: string; needsPerson: boolean }
export interface Greyed { kind: Kind; id: string; name: string; reason: string }

export const payerText = (p: Payer | undefined): string =>
  p === "free" ? "free" : p === "plan" ? "the plan" : p === "api-key" ? "an API key" : "unknown payer";

/** True when picking this entry starts a cost, or a tool that can change things. */
function costsOrChanges(e: Readonly<Entry>): string | null {
  if (e.payer === "api-key") return `${e.name} is paid by an API key`;
  if (e.payer === "unknown") return `${e.name} has an unknown payer`;
  if (e.kind === "tool" && e.writes !== false) return `${e.name} can change things`;
  return null;
}
const mayUse = (e: Readonly<Entry>, agent: string): boolean => !e.agents || e.agents.some((a) => keyOf(a) === keyOf(agent));

/** What this agent may pick now; every other entry gets the one reason it is greyed out. */
export function choices(menu: Menu, agent: string): { pickable: Pickable[]; greyed: Greyed[] } {
  const pickable: Pickable[] = [];
  const greyed: Greyed[] = [];
  const who = typeof agent === "string" ? agent : "";
  for (const e of menu.entries) {
    const g = (reason: string) => greyed.push({ kind: e.kind, id: e.id, name: e.name, reason });
    if (!who.trim()) g("no agent named");
    else if (!mayUse(e, who)) g("not allowed for this agent");
    else if (!e.tested) g("has not passed the test bake-off");
    else pickable.push({ kind: e.kind, id: e.id, name: e.name, payer: e.payer, payerText: payerText(e.payer), needsPerson: costsOrChanges(e) !== null });
  }
  return { pickable, greyed };
}

export interface Change {
  /** Whose set changes. */
  agent: string;
  /** Who asks. An agent can never change its own set. */
  by: { kind: "person" | "agent"; id: string };
  model?: string;
  harness?: string;
  addSkills?: string[];
  removeSkills?: string[];
  addTools?: string[];
  removeTools?: string[];
}
export type Proposal =
  | { status: "yes"; set: LoadSet }
  | { status: "needs-person"; set: LoadSet; reasons: string[] }
  | { status: "refused"; reason: string };

const clone = (s: LoadSet): LoadSet => ({ model: s.model, harness: s.harness, skills: [...s.skills], tools: [...s.tools] });
const uniqSorted = (a: string[]): string[] => [...new Set(a)].sort();
const readSet = (v: unknown): LoadSet | null => {
  if (!isObj(v)) return null;
  const idOrNull = (x: unknown) => (x === null || x === undefined ? null : typeof x === "string" ? x : undefined);
  const model = idOrNull(v.model), harness = idOrNull(v.harness);
  const list = (x: unknown) => (x === undefined ? [] : Array.isArray(x) && x.every((y) => typeof y === "string") ? (x as string[]) : null);
  const skills = list(v.skills), tools = list(v.tools);
  if (model === undefined || harness === undefined || !skills || !tools) return null;
  return { model, harness, skills: uniqSorted(skills), tools: uniqSorted(tools) };
};

/** The new set, or a refusal, or "needs a person". Never changes `current`. */
export function propose(current: unknown, change: unknown, menu: Menu): Proposal {
  const refuse = (reason: string): Proposal => ({ status: "refused", reason });
  const cur = readSet(current);
  if (!cur) return refuse("could not read the current set");
  if (!isObj(change) || typeof change.agent !== "string" || !change.agent.trim()) return refuse("could not read the change: no agent named");
  const by = change.by;
  if (!isObj(by) || (by.kind !== "person" && by.kind !== "agent") || typeof by.id !== "string" || !by.id.trim()) return refuse("could not read who asked");
  if (by.kind === "agent" && keyOf(by.id) === keyOf(change.agent)) return refuse("an agent cannot change its own set");

  const lists = (k: string): string[] | null => {
    const v = change[k];
    return v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;
  };
  const addSkills = lists("addSkills"), removeSkills = lists("removeSkills"), addTools = lists("addTools"), removeTools = lists("removeTools");
  if (!addSkills || !removeSkills || !addTools || !removeTools) return refuse("could not read the change: a list is not a list of ids");
  for (const k of ["model", "harness"]) if (change[k] !== undefined && typeof change[k] !== "string") return refuse(`could not read the change: ${k} is not an id`);

  const find = (id: string, kind: Kind): Readonly<Entry> | string => {
    const e = typeof id === "string" ? menu.byKey.get(keyOf(id)) : undefined;
    if (!e) return `${safeId(id)} is not on the menu`;
    if (e.kind !== kind) return `${e.name} is not a ${kind}`;
    return e;
  };
  const adds: Readonly<Entry>[] = [];
  const next = clone(cur);
  const wantAdd = (id: string, kind: Kind): string | null => {
    const e = find(id, kind);
    if (typeof e === "string") return e;
    if (!mayUse(e, change.agent as string)) return `${e.name} is not allowed for this agent`;
    if (!e.tested) return `${e.name} has not passed the test bake-off`;
    adds.push(e);
    return null;
  };

  if (typeof change.model === "string") {
    const r = wantAdd(change.model, "model");
    if (r) return refuse(r);
    next.model = (adds[adds.length - 1] as Entry).id;
  }
  if (typeof change.harness === "string") {
    const r = wantAdd(change.harness, "harness");
    if (r) return refuse(r);
    next.harness = (adds[adds.length - 1] as Entry).id;
  }
  const canon = (id: string, kind: Kind): string | null => {
    const e = find(id, kind);
    return typeof e === "string" ? null : e.id;
  };
  const addIds: string[] = [];
  for (const [ids, kind] of [[addSkills, "skill"], [addTools, "tool"]] as const) {
    for (const id of ids) {
      const r = wantAdd(id, kind);
      if (r) return refuse(r);
      addIds.push(keyOf(id));
    }
  }
  const remIds: string[] = [];
  for (const [ids, kind] of [[removeSkills, "skill"], [removeTools, "tool"]] as const) {
    for (const id of ids) {
      const e = find(id, kind);
      if (typeof e === "string") return refuse(e);
      remIds.push(keyOf(id));
    }
  }
  // Two events at once that disagree: the same id added and removed.
  if (addIds.some((a) => remIds.includes(a))) return refuse("the same id is added and removed in one change");

  const merged = (have: string[], add: string[], rem: string[], kind: Kind): string[] => {
    const keep = have.filter((h) => !rem.some((r) => keyOf(r) === keyOf(h)));
    const plus = add.map((a) => canon(a, kind) as string);
    return uniqSorted([...keep, ...plus]);
  };
  next.skills = merged(cur.skills, addSkills, removeSkills, "skill");
  next.tools = merged(cur.tools, addTools, removeTools, "tool");

  if (same(cur, next)) return refuse("nothing would change");

  // What is really new: an entry already in the set starts no cost.
  const had = new Set([cur.model, cur.harness, ...cur.skills, ...cur.tools].filter((x): x is string => !!x).map(keyOf));
  const reasons: string[] = [];
  for (const e of adds) if (!had.has(keyOf(e.id))) { const r = costsOrChanges(e); if (r) reasons.push(r); }
  if (by.kind === "agent") reasons.push("an agent asked for a change to another agent's set");
  return reasons.length ? { status: "needs-person", set: next, reasons } : { status: "yes", set: next };
}

function same(a: LoadSet, b: LoadSet): boolean {
  return a.model === b.model && a.harness === b.harness && a.skills.join("\n") === b.skills.join("\n") && a.tools.join("\n") === b.tools.join("\n");
}

/** Who pays for a whole set, in words. An id not on the menu is an unknown payer, never free. */
function payersOf(set: LoadSet, menu: Menu | undefined): string {
  const ids = [set.model, set.harness, ...set.skills, ...set.tools].filter((x): x is string => !!x);
  if (!ids.length) return "nothing picked";
  const seen = new Set<string>();
  for (const id of ids) seen.add(payerText(menu?.byKey.get(keyOf(id))?.payer ?? "unknown"));
  return [...seen].sort().join(" + ");
}
const label = (id: string | null, menu: Menu | undefined): string => {
  if (!id) return "none";
  const e = menu?.byKey.get(keyOf(id));
  return e ? e.name : safeId(id);
};

/** What changes, in at most six lines, with who pays before and after. */
export function diffText(before: unknown, after: unknown, menu?: Menu): string {
  const b = readSet(before), a = readSet(after);
  if (!b || !a) return "Could not read the set, so nothing can be compared.";
  const lines: string[] = [];
  if (b.model !== a.model) lines.push(`Model: ${label(b.model, menu)} → ${label(a.model, menu)}`);
  if (b.harness !== a.harness) lines.push(`Harness: ${label(b.harness, menu)} → ${label(a.harness, menu)}`);
  const list = (title: string, x: string[], y: string[]) => {
    const add = y.filter((i) => !x.includes(i)).map((i) => label(i, menu));
    const rem = x.filter((i) => !y.includes(i)).map((i) => label(i, menu));
    if (add.length) lines.push(`${title} added: ${add.join(", ")}`);
    if (rem.length) lines.push(`${title} removed: ${rem.join(", ")}`);
  };
  list("Skills", b.skills, a.skills);
  list("Tools", b.tools, a.tools);
  if (!lines.length) return "No change.";
  const pay = `Pays: ${payersOf(b, menu)} → ${payersOf(a, menu)}`;
  const shown = lines.length > 5 ? [...lines.slice(0, 4), `…and ${lines.length - 4} more changes`] : lines;
  return [...shown, pay].join("\n");
}

export interface HistoryItem { set: LoadSet; applied: boolean }
export type Undo =
  | { status: "ok"; set: LoadSet }
  | { status: "nothing-before" } // exactly one set was ever in use
  | { status: "not-on-record" } // no set was ever applied
  | { status: "unreadable"; reason: string };

/** The last set that was really in use before the current one. A set never applied is not in it. */
export function undo(history: unknown): Undo {
  if (!Array.isArray(history)) return { status: "unreadable", reason: "history is not a list" };
  const applied: LoadSet[] = [];
  for (const h of history) {
    if (!isObj(h) || typeof h.applied !== "boolean") return { status: "unreadable", reason: "an item has no applied yes/no" };
    const s = readSet(h.set);
    if (!s) return { status: "unreadable", reason: "an item has a set that cannot be read" };
    if (h.applied) applied.push(s);
  }
  if (!applied.length) return { status: "not-on-record" };
  const current = applied[applied.length - 1] as LoadSet;
  for (let i = applied.length - 2; i >= 0; i--) {
    const s = applied[i] as LoadSet;
    if (!same(s, current)) return { status: "ok", set: clone(s) };
  }
  return { status: "nothing-before" };
}
