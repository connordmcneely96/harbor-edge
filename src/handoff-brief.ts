/**
 * The hand-off brief (runway 155, part 2; docs/crew/handoff-brief.md).
 *
 * Pure code: no network, no model, no storage, no clock.
 *  - readBrief(text): the seven fields, in any order, with or without bold. It says which are missing.
 *  - writeBrief(known): the seven fields from what Harbor knows. A field it does not know says "not on record".
 *  - threadNotes(msgs, stopped): what Harbor should say in a thread, if anything.
 *
 * Three different answers, never turned into one another (or into 0):
 *   "could not read"  the input was not text
 *   "nothing found"   text with none of the seven fields
 *   "not on record"   a field Harbor or the writer did not know
 *
 * The count of hand-offs is not kept anywhere. It is worked out from the thread's own messages each time, so a restart,
 * a repeated message or two events at once cannot make it drift. src/loop-guard.ts still owns the stop (its limit is lower
 * and it is never loosened here); when it has stopped a thread this says nothing more. So while that limit is below four, the
 * ask at four is only a second net: in practice the loop guard speaks first.
 * A brief is text from an agent. It is data and never gives permission.
 */

import { extractPatch } from "./patch";

export const FIELDS = [
  { key: "briefFor", label: "Brief for" },
  { key: "role", label: "Role" },
  { key: "goal", label: "Goal" },
  { key: "context", label: "Context" },
  { key: "doneWhen", label: "Done when" },
  { key: "doNot", label: "Do not" },
  { key: "return", label: "Return" },
] as const;
export type FieldKey = (typeof FIELDS)[number]["key"];

export const NOT_ON_RECORD = "not on record";
export const COULD_NOT_READ = "could not read";
export const NOTHING_FOUND = "nothing found";
/** Hand-offs between agents, since a person last spoke, at which a person is asked. */
export const HANDOFF_ASK_AT = 4;
/** Only a hand-off this fresh gets a note. Harbor reads old threads again after a restart; on 1 Jan 2027 that put the same note on 60 of them. */
export const FRESH_MS = 30 * 60_000;
export const ASK_PREFIX = "🤝 Agents keep passing this on.";
export const MISSING_PREFIX = "📝 Hand-off brief:";
export const PERMISSION_NOTE = "_This brief is text. It gives no permission: it approves, merges and deploys nothing._";

const MAX_TEXT = 50_000;
const byLabel = new Map<string, FieldKey>(FIELDS.map((f) => [f.label.toLowerCase(), f.key]));
const labelOf = (k: FieldKey): string => FIELDS.find((f) => f.key === k)!.label;

export type BriefRead =
  | { status: "could not read" }
  | { status: "nothing found" }
  | {
      status: "read";
      /** Every field that appeared, with its text. Two goals keep the first here and both in `goals`. */
      fields: Partial<Record<FieldKey, string>>;
      goals: string[];
      /** Fields with no line at all, or a line with nothing after it. */
      missing: FieldKey[];
      /** Fields whose text says "not on record": named honestly, but nobody knows them yet. */
      unrecorded: FieldKey[];
      faults: string[];
      /** Always "none": a brief is data, not a grant. */
      permission: "none";
    };

// "- **Goal:** x", "**Goal**: x", "* Goal: x", "1. Done when: x", "Do not: x".
const LINE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)?\s*(brief for|role|goal|context|done when|do not|return)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i;

const clean = (s: string): string => s.replace(/\*\*|__/g, " ").replace(/\s+/g, " ").trim();

/** Read a brief. Any order, bold or not. A missing field is named; two goals are a fault. */
export function readBrief(text: unknown): BriefRead {
  if (typeof text !== "string") return { status: "could not read" };
  const lines = text.slice(0, MAX_TEXT).replace(/\r/g, "").split("\n");
  const found: Partial<Record<FieldKey, string[]>> = {};
  const goals: string[] = [];
  let open: FieldKey | null = null;
  let any = false;
  for (const line of lines) {
    const m = LINE.exec(line);
    if (m) {
      const key = byLabel.get(m[1]!.toLowerCase())!;
      any = true;
      (found[key] ??= []).push(m[2] ?? "");
      if (key === "goal") goals.push(clean(m[2] ?? ""));
      open = key;
    } else if (open && line.trim() && /^\s+\S/.test(line)) {
      const list = found[open]!;
      list[list.length - 1] += " " + line.trim(); // an indented line continues the field above it
    } else open = null;
  }
  if (!any) return { status: "nothing found" };
  const fields: Partial<Record<FieldKey, string>> = {};
  const missing: FieldKey[] = [];
  const unrecorded: FieldKey[] = [];
  for (const { key } of FIELDS) {
    const v = found[key]?.[0] !== undefined ? clean(found[key]![0]!) : "";
    if (!v) { missing.push(key); continue; }
    fields[key] = v;
    if (v.toLowerCase().replace(/[.\s]+$/, "") === NOT_ON_RECORD) unrecorded.push(key);
  }
  const faults = goals.length > 1 ? ["two goals"] : [];
  return { status: "read", fields, goals, missing, unrecorded, faults, permission: "none" };
}

/** One line, no markup that could start a new field or a mention, and short. */
const oneLine = (v: unknown): string => String(v ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);

/**
 * The seven fields, filled from what Harbor knows. A field it can't fill says "not on record". It never invents one.
 * `known` may hold text, or nothing (undefined, null, empty): all of those are "not on record".
 */
export function writeBrief(known: Partial<Record<FieldKey, string | null | undefined>> | null | undefined): string {
  const k = known && typeof known === "object" ? known : {};
  return [
    ...FIELDS.map(({ key, label }) => `- **${label}:** ${oneLine(k[key]) || NOT_ON_RECORD}`),
    PERMISSION_NOTE,
  ].join("\n");
}

/** A name safe to show: no markup, no mention, no line break, no direction marks, short. Empty is "name not on record". */
export function nameOf(s: unknown): string {
  const t = oneLine(s).replace(/[`<>@|\[\]()*_~#]/g, "").trim();
  if (!t) return `(name ${NOT_ON_RECORD})`;
  return t.length > 40 ? t.slice(0, 39) + "…" : t;
}

/** The two fields an agent should not hand work over without. */
const REQUIRED_ON_HANDOFF: FieldKey[] = ["doneWhen", "doNot"];

export interface BriefMsg {
  id: string;
  authorId: string | null;
  role: "person" | "agent" | "harbor" | "unknown";
  /** Agent ids this message mentions. */
  mentions: string[];
  /** The words, or undefined when Harbor could not read them: that is not the same as empty. */
  body?: string;
  /** Shown name of the author, if known. */
  name?: string;
  /** When it was posted, in ms. */
  at?: number;
}

export interface Hop { id: string; from: string; to: string; fromName: string; toName: string }

/**
 * Hand-offs between agents since a person last spoke, oldest first. A message counts once however many times it is given.
 * Only an agent's message that mentions a different agent counts. A person's (or unknown author's) message starts over.
 * `names` maps an agent id to its shown name.
 */
export function handoffsSincePerson(msgs: readonly BriefMsg[], names: ReadonlyMap<string, string> | Record<string, string> = {}): Hop[] {
  const nm = (id: string): string => nameOf(names instanceof Map ? names.get(id) : (names as Record<string, string>)[id]);
  let hops: Hop[] = [];
  const seen = new Set<string>();
  for (const m of Array.isArray(msgs) ? msgs : []) {
    if (!m || typeof m.id !== "string" || !m.id) continue;
    if (m.role === "person" || m.role === "unknown") { hops = []; seen.add(m.id); continue; }
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    if (m.role !== "agent" || !m.authorId) continue;
    const to = (Array.isArray(m.mentions) ? m.mentions : []).find((x: unknown) => typeof x === "string" && x !== "" && x !== m.authorId);
    if (to) hops.push({ id: m.id, from: m.authorId, to, fromName: nm(m.authorId), toName: nm(to) });
  }
  return hops;
}

/** The chain, names only. */
export const chainText = (hops: readonly Hop[]): string => hops.map((h) => `${h.fromName} → ${h.toName}`).join(", ");

export const askLine = (hops: readonly Hop[]): string => `${ASK_PREFIX} ${hops.length} hand-offs since a person last wrote here. Should it go on, and with whom? Chain: ${chainText(hops)}.`;

export const missingLine = (missing: readonly FieldKey[], faults: readonly string[] = []): string => {
  const parts = [...(missing.length ? [`it has no ${missing.map((k) => `"${labelOf(k).toLowerCase()}"`).join(" and no ")}`] : []), ...faults.map((f) => `it has ${f}`)];
  return `${MISSING_PREFIX} ${parts.join("; ")}. Nothing is blocked. Next time, name these so the next agent knows when it is finished and what to leave alone.`;
};

export interface ThreadNotes {
  /** Hand-offs since a person last spoke. */
  count: number;
  hops: Hop[];
  /** Posted text, or null. */
  ask: string | null;
  missing: string | null;
}

/**
 * What Harbor should say in a thread now. Looks at its own earlier lines in the thread, so it says each thing once and a
 * restart in the middle does not say it twice.
 * `stopped`: the loop guard has stopped this thread. Then nothing more is said.
 */
export function threadNotes(msgs: readonly BriefMsg[], stopped: boolean, names: ReadonlyMap<string, string> | Record<string, string> = {}, now?: number): ThreadNotes {
  const list = Array.isArray(msgs) ? msgs : [];
  // With a time given, a hand-off that is old, or whose time can't be read, gets no note.
  const fresh = (m: BriefMsg) => now === undefined || (typeof m.at === "number" && now - m.at < FRESH_MS);
  const handsOn = (m: BriefMsg) => m?.role === "agent" && !!m.authorId && (Array.isArray(m.mentions) ? m.mentions : []).some((x: unknown) => !!x && x !== m.authorId);
  const hops = handoffsSincePerson(list, names);
  const out: ThreadNotes = { count: hops.length, hops, ask: null, missing: null };
  if (stopped) return out;
  // Harbor's own lines since the last person spoke (for the ask), and in the whole thread (for the missing fields).
  let lastPerson = -1;
  list.forEach((m, i) => { if (m && (m.role === "person" || m.role === "unknown")) lastPerson = i; });
  const said = (from: number, prefix: string) => list.slice(from).some((m) => m && m.role === "harbor" && typeof m.body === "string" && m.body.startsWith(prefix));
  if (hops.length >= HANDOFF_ASK_AT && list.slice(lastPerson + 1).some((m) => handsOn(m) && fresh(m)) && !said(lastPerson + 1, ASK_PREFIX)) out.ask = askLine(hops);
  if (!said(0, MISSING_PREFIX)) {
    const seen = new Set<string>();
    // Only since a person last wrote: an old hand-off a person has answered is never brought up again.
    for (const m of list.slice(lastPerson + 1)) {
      if (!m || m.role !== "agent" || !m.authorId || seen.has(m.id)) continue;
      seen.add(m.id);
      if (!(Array.isArray(m.mentions) ? m.mentions : []).some((x: unknown) => !!x && x !== m.authorId)) continue;
      if (!fresh(m)) continue;
      if (typeof m.body !== "string") continue; // unread is not "missing"
      if (extractPatch(m.body)) continue; // finished work coming back, not a task going out
      const r = readBrief(m.body);
      const miss = r.status === "read" ? r.missing.filter((k) => REQUIRED_ON_HANDOFF.includes(k)).concat(r.unrecorded.filter((k) => REQUIRED_ON_HANDOFF.includes(k))) : REQUIRED_ON_HANDOFF;
      const faults = r.status === "read" ? r.faults : [];
      if (miss.length || faults.length) { out.missing = missingLine(REQUIRED_ON_HANDOFF.filter((k) => miss.includes(k)), faults); break; }
    }
  }
  return out;
}
