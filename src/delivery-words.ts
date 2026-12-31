// Say only what is proven: words for a delivery (runway 148, part 1).
// Pure code: no network, no model, no clock. The caller passes receipts in. Nothing in Harbor calls it yet.
// Three different answers stay apart: "not on record" (no receipts), "could not read" (not a list), and a state.

export const STATES = ["researched", "drafted", "implemented", "tested here", "checks green", "merged", "deployed", "seen working"] as const;
export type State = (typeof STATES)[number];
export type SideState = "blocked" | "waiting for a yes";

export interface Receipt { kind: State; link?: string; commit?: string; at: number }
export interface Proven {
  status: "ok" | "not on record" | "could not read";
  state: State | null;
  /** The first step with no receipt above which there are receipts: they don't count. */
  gap: State | null;
  /** Receipts left out, and why. */
  ignored: string[];
}

const NEEDS_COMMIT: ReadonlySet<string> = new Set(["checks green", "merged", "deployed", "seen working"]);
/** Steps that must be on record before the next one counts. The first three are often one step in practice, so they may be skipped. */
const SKIPPABLE: ReadonlySet<string> = new Set(["researched", "drafted", "implemented", "tested here"]);
const isState = (v: unknown): v is State => typeof v === "string" && (STATES as readonly string[]).includes(v);

/**
 * The highest state the receipts prove, never one above a gap. `head` is the exact commit asked about:
 * a check, merge, deploy or sighting on another commit, or on none, proves nothing about it.
 */
export function proven(receipts: unknown, head?: string): Proven {
  if (!Array.isArray(receipts)) return { status: "could not read", state: null, gap: null, ignored: [] };
  const have = new Set<State>(), ignored: string[] = [];
  for (const r of receipts as Partial<Receipt>[]) {
    if (!r || typeof r !== "object" || !isState(r.kind)) { ignored.push("a receipt of no known kind"); continue; }
    if (typeof r.at !== "number" || !Number.isFinite(r.at)) { ignored.push(`${r.kind}: no time`); continue; }
    if (!(typeof r.link === "string" && /^https:\/\/\S+$/.test(r.link)) && !(typeof r.commit === "string" && /^[0-9a-f]{7,40}$/i.test(r.commit))) { ignored.push(`${r.kind}: no link or commit`); continue; }
    if (head !== undefined && NEEDS_COMMIT.has(r.kind) && !sameCommit(r.commit, head)) { ignored.push(`${r.kind}: for another commit`); continue; }
    have.add(r.kind);
  }
  if (!have.size) return { status: "not on record", state: null, gap: null, ignored };
  let state: State | null = null, gap: State | null = null;
  for (const s of STATES) {
    if (have.has(s)) { if (gap) break; state = s; }
    else if (!SKIPPABLE.has(s) && !gap) gap = s;
  }
  const above = gap !== null && STATES.slice(STATES.indexOf(gap) + 1).some((s) => have.has(s));
  return { status: state ? "ok" : "not on record", state, gap: above ? gap : null, ignored };
}
function sameCommit(a: unknown, b: string): boolean {
  if (typeof a !== "string" || a.length < 7 || b.length < 7) return false;
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

const CLAIMS: { word: string; re: RegExp; needs: State }[] = [
  { word: "shipped", re: /\bshipped\b/gi, needs: "deployed" },
  { word: "live", re: /\b(?:is|are|now|went|gone)\s+(?:now\s+)?live\b/gi, needs: "deployed" },
  { word: "deployed", re: /\bdeployed\b/gi, needs: "deployed" },
  { word: "merged", re: /\bmerged\b/gi, needs: "merged" },
  { word: "works", re: /\b(?:works|working)\b/gi, needs: "seen working" },
  { word: "done", re: /\b(?:done|finished|complete|completed)\b/gi, needs: "seen working" },
];
const HONEST: Record<State | "none", string> = {
  none: "nothing is on record yet", researched: "sources read, nothing made yet", drafted: "drafted, not built yet", implemented: "built, not tested yet",
  "tested here": "tested here, GitHub's checks not seen yet", "checks green": "checks green, not merged yet", merged: "merged, not deployed yet",
  deployed: "deployed, nobody has seen it work yet", "seen working": "seen working",
};
/** Words shortly before a claim that make it not a claim: "not merged yet", "will be live", "once it's deployed", "to be merged". */
const NOT_A_CLAIM = /(?:\bnot\b|n['’]t\b|\bnever\b|\bno\b|\bwill\b|['’]ll\b|\bonce\b|\bwhen\b|\bif\b|\bafter\b|\buntil\b|\bbefore\b|\bto be\b|\bto get\b|\bshould\b|\bcan be\b|\bmust be\b|\bready to\b|\bwaiting to\b|\bpartly\b|\bhalf\b)(?:\s+\S+){0,3}\s*$/i;

/** Quoted text and code are somebody else's words: blanked, so places in the text stay the same. */
function ownWords(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text.replace(/```[\s\S]*?(?:```|$)/g, blank).replace(/`[^`\n]*`/g, blank).replace(/^\s*>.*$/gm, blank).replace(/"[^"\n]*"|“[^”\n]*”/g, blank);
}

export interface Claim { word: string; at: number; needs: State }
export interface WordCheck { status: "ok" | "could not read"; claims: Claim[]; honest: string }
/** Claims in a short message that go past the proven state, and the honest words to use instead. */
export function checkWords(text: unknown, state: State | null): WordCheck {
  if (typeof text !== "string" || (state !== null && !isState(state))) return { status: "could not read", claims: [], honest: "" };
  const own = ownWords(text), at = state === null ? -1 : STATES.indexOf(state), claims: Claim[] = [];
  for (const c of CLAIMS) for (const m of own.matchAll(c.re)) {
    if (at >= STATES.indexOf(c.needs)) continue;
    const start = Math.max(own.lastIndexOf(".", m.index), own.lastIndexOf("\n", m.index), own.lastIndexOf(";", m.index), own.lastIndexOf("!", m.index)) + 1;
    if (NOT_A_CLAIM.test(own.slice(start, m.index))) continue;
    claims.push({ word: c.word, at: m.index, needs: c.needs });
  }
  claims.sort((a, b) => a.at - b.at);
  return { status: "ok", claims, honest: claims.length ? HONEST[state ?? "none"] : "" };
}

export interface Item { title?: string; private?: boolean; receipts: unknown; head?: string; side?: SideState; why?: string; next?: string; at?: "today" | "earlier" }
export const MAX_LINES = 14;
/** Four short parts for a phone: made today, stuck, missing receipts, next step. A private item never gives its title. */
export function readout(items: unknown): string {
  if (!Array.isArray(items)) return "Could not read the list.";
  if (!items.length) return "Nothing on record.";
  const made: string[] = [], stuck: string[] = [], missing: string[] = [], next: string[] = [];
  for (const i of items as Item[]) {
    if (!i || typeof i !== "object") { missing.push("- one item could not be read"); continue; }
    const p = proven(i.receipts, i.head), name = i.private ? "a private item" : line(i.title) || "(no title)";
    if (i.side) stuck.push(`- ${name}: ${i.side}${i.why && !i.private ? ` (${line(i.why)})` : ""}`);
    else if (p.state && i.at !== "earlier") made.push(`- ${name}: ${HONEST[p.state]}`);
    if (p.status !== "ok") missing.push(`- ${name}: ${p.status}`);
    else if (p.gap) missing.push(`- ${name}: no proof it was ${p.gap}`);
    if (i.next && !i.private) next.push(`- ${line(i.next)}`);
  }
  const parts = ([["Made today", made], ["Stuck", stuck], ["Missing receipts", missing], ["Next step", next]] as [string, string[]][]).filter(([, l]) => l.length);
  if (!parts.length) return "Nothing on record.";
  const room = MAX_LINES - parts.length, each = Math.max(1, Math.floor(room / parts.length)), out: string[] = [];
  let spare = room - parts.reduce((n, [, l]) => n + Math.min(l.length, each), 0);
  for (const [head, l] of parts) {
    const extra = Math.min(spare, Math.max(0, l.length - each)), take = Math.min(l.length, each + extra); spare -= extra;
    out.push(`${head} (${l.length})`, ...l.slice(0, take));
  }
  return out.join("\n");
}
const line = (v: unknown): string => String(v ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 100);
