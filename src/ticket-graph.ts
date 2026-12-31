// Runway 134, part 1: tickets that wait for each other, and one first look.
// Pure code: no network, no model, no clock. Nothing in Harbor calls it yet.

export type TicketState = "open" | "done" | "dropped";
export type TriageState = "needs-info" | "ready" | "needs-person" | "duplicate" | "wont-do";

export interface Sorting { by: "person" | "auto"; state: string; reason?: string }

export interface Ticket {
  number: number;
  state: TicketState;
  /** Lower comes first. Missing sorts last. */
  priority?: number;
  /** Milliseconds since the epoch. Missing sorts last. */
  createdAt?: number;
  blockedBy: number[];
  title?: string;
  body?: string;
  duplicateOf?: number;
  sorted?: Sorting;
}

export type Problem =
  | { kind: "circle"; tickets: number[] }
  | { kind: "self"; ticket: number }
  | { kind: "missing"; ticket: number; blocker: number }
  | { kind: "dropped"; ticket: number; blocker: number }
  | { kind: "twice"; ticket: number };

export interface Triage { state: TriageState; reason: string; by: "person" | "auto" }

const STATES: readonly TriageState[] = ["needs-info", "ready", "needs-person", "duplicate", "wont-do"];

function list(tickets: unknown): Ticket[] {
  if (!Array.isArray(tickets)) throw new TypeError("tickets must be a list");
  return tickets as Ticket[];
}

/** First ticket with a number wins; a repeat is reported by problems(). */
function index(tickets: Ticket[]): Map<number, Ticket> {
  const m = new Map<number, Ticket>();
  for (const t of tickets) if (t && !m.has(t.number)) m.set(t.number, t);
  return m;
}

const blockers = (t: Ticket): number[] => (Array.isArray(t.blockedBy) ? [...new Set(t.blockedBy)] : []);
const rank = (n: number | undefined): number => (typeof n === "number" && Number.isFinite(n) ? n : Infinity);
const cmp = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1);

/** Open tickets whose every blocker exists and is done: priority, then age, then number. */
export function ready(tickets: Ticket[]): Ticket[] {
  const by = index(list(tickets));
  return [...by.values()]
    .filter((t) => t.state === "open" && !blockers(t).includes(t.number) && blockers(t).every((b) => by.get(b)?.state === "done"))
    .sort((a, b) => cmp(rank(a.priority), rank(b.priority)) || cmp(rank(a.createdAt), rank(b.createdAt)) || cmp(a.number, b.number));
}

/** Circles (every ticket named), self-blocks, missing and dropped blockers, repeated numbers. */
export function problems(tickets: Ticket[]): Problem[] {
  const all = list(tickets);
  const by = index(all);
  const out: Problem[] = [];
  const seen = new Set<number>();
  for (const t of all) {
    if (!t) continue;
    if (seen.has(t.number)) out.push({ kind: "twice", ticket: t.number });
    seen.add(t.number);
  }
  const edges = new Map<number, number[]>();
  for (const t of by.values()) {
    const next: number[] = [];
    for (const b of blockers(t)) {
      const target = by.get(b);
      if (b === t.number) out.push({ kind: "self", ticket: t.number });
      else if (!target) out.push({ kind: "missing", ticket: t.number, blocker: b });
      else {
        if (target.state === "dropped" && t.state === "open") out.push({ kind: "dropped", ticket: t.number, blocker: b });
        next.push(b);
      }
    }
    edges.set(t.number, next);
  }
  // Tarjan's strongly connected parts, without recursion (a chain of 5,000 must not overflow).
  const idx = new Map<number, number>();
  const low = new Map<number, number>();
  const on = new Set<number>();
  const stack: number[] = [];
  let counter = 0;
  for (const start of edges.keys()) {
    if (idx.has(start)) continue;
    const work: Array<[number, number]> = [[start, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, i] = frame;
      if (i === 0 && !idx.has(v)) { idx.set(v, counter); low.set(v, counter); counter++; stack.push(v); on.add(v); }
      const next = edges.get(v)!;
      if (i < next.length) {
        frame[1]++;
        const w = next[i];
        if (!idx.has(w)) work.push([w, 0]);
        else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p)!, low.get(v)!)); }
        if (low.get(v) === idx.get(v)) {
          const part: number[] = [];
          let w: number;
          do { w = stack.pop()!; on.delete(w); part.push(w); } while (w !== v);
          if (part.length > 1) out.push({ kind: "circle", tickets: part.sort(cmp) });
        }
      }
    }
  }
  return out;
}

/** Strip fenced code, inline code and quoted lines: what they say is not an instruction. */
function stripQuoted(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null; continue; }
    if (f) { fence = f[1]; continue; }
    if (/^\s{0,3}>/.test(line) || /^(?: {4}|\t)/.test(line)) continue;
    kept.push(line.replace(/(`+)[^`]*?\1/g, ""));
  }
  return kept.join("\n");
}

/**
 * Numbers named by "Depends on: #12, #15" and "blocked by #12".
 * null = could not read (not text). [] = read it, nothing found ("Depends on: none" is nothing).
 */
export function readBlockedBy(text: unknown): number[] | null {
  if (typeof text !== "string") return null;
  const clean = stripQuoted(text);
  const found = new Set<number>();
  const add = (s: string) => { for (const m of s.matchAll(/#(\d{1,15})\b/g)) { const n = Number(m[1]); if (Number.isSafeInteger(n) && n > 0) found.add(n); } };
  for (const m of clean.matchAll(/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?depends on:?(?:\*\*)?:?[ \t]*(.*)$/gim)) add(m[1]);
  for (const m of clean.matchAll(/\bblocked by[ \t]+(#\d+(?:[ \t]*(?:,|and|&)[ \t]*#\d+)*)/gi)) add(m[1]);
  return [...found].sort(cmp);
}

/** One first look. A person's sorting always wins; the code only sorts what nobody has. */
export function triage(ticket: Ticket, tickets: Ticket[] | null = null): Triage {
  const s = ticket.sorted;
  if (s && s.by === "person") {
    if ((STATES as readonly string[]).includes(s.state)) return { state: s.state as TriageState, reason: s.reason?.trim() || "A person sorted it.", by: "person" };
    return { state: "needs-person", reason: "A person's sorting could not be read.", by: "auto" };
  }
  if (ticket.state === "dropped") return { state: "wont-do", reason: "It was dropped.", by: "auto" };
  if (ticket.duplicateOf !== undefined) return { state: "duplicate", reason: `Same as #${ticket.duplicateOf}.`, by: "auto" };
  if (!String(ticket.title ?? "").trim() || !String(ticket.body ?? "").trim()) return { state: "needs-info", reason: "It has no title or no description.", by: "auto" };
  const bl = blockers(ticket);
  if (bl.length) {
    if (!tickets) return { state: "needs-person", reason: "Its blockers could not be checked.", by: "auto" };
    const by = index(list(tickets));
    if (bl.includes(ticket.number)) return { state: "needs-person", reason: "It is blocked by itself.", by: "auto" };
    for (const b of bl) {
      const t = by.get(b);
      if (!t) return { state: "needs-person", reason: `Blocker #${b} does not exist.`, by: "auto" };
      if (t.state === "dropped") return { state: "needs-person", reason: `Blocker #${b} was dropped.`, by: "auto" };
    }
  }
  return { state: "ready", reason: "It has what an agent needs.", by: "auto" };
}

/** One plain line for a phone. Numbers only: a title with odd characters can't break it. */
export function whyWaiting(ticket: Ticket, tickets: Ticket[]): string {
  const all = list(tickets);
  if (ticket.state === "done") return "Done.";
  if (ticket.state === "dropped") return "Dropped. It will not start.";
  const by = index(all);
  const bl = blockers(ticket);
  if (bl.includes(ticket.number)) return "Needs a person: it is blocked by itself.";
  const gone = bl.filter((b) => !by.has(b));
  if (gone.length) return `Needs a person: blocker ${nums(gone)} does not exist.`;
  const dropped = bl.filter((b) => by.get(b)!.state === "dropped");
  if (dropped.length) return `Needs a person: blocker ${nums(dropped)} was dropped.`;
  const circle = problems(all).find((p) => p.kind === "circle" && p.tickets.includes(ticket.number));
  if (circle && circle.kind === "circle") return `Needs a person: it is in a circle with ${nums(circle.tickets.filter((n) => n !== ticket.number))}.`;
  const open = bl.filter((b) => by.get(b)!.state !== "done");
  if (open.length) return `Waiting for ${nums(open)}.`;
  return "Ready: nothing is blocking it.";
}

function nums(ns: number[]): string {
  const s = [...ns].sort(cmp);
  const shown = s.slice(0, 3).map((n) => `#${n}`).join(", ");
  return s.length > 3 ? `${shown} and ${s.length - 3} more` : shown;
}
