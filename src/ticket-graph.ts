// Runway 134, part 1: tickets that wait for each other, and one first look.
// Pure code: no model, no clock. Part 2 (bottom of the file) reads GitHub only through a function it is handed.

import { pullFor } from "./live";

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
  // "owner/repo#12" is a ticket in another repo, not #12 here (part 1 read it as #12: fixed in part 2).
  const add = (s: string) => { for (const m of s.matchAll(/(?<![\w./-])#(\d{1,15})\b/g)) { const n = Number(m[1]); if (Number.isSafeInteger(n) && n > 0) found.add(n); } };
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
  return NOTHING_BLOCKS;
}

function nums(ns: number[]): string {
  const s = [...ns].sort(cmp);
  const shown = s.slice(0, 3).map((n) => `#${n}`).join(", ");
  return s.length > 3 ? `${shown} and ${s.length - 3} more` : shown;
}

/** Blockers named as "owner/repo#12" on a "Depends on:" line. They live in another repo and are looked up there. */
export function readOtherRepoBlockers(text: unknown): Array<{ repo: string; number: number }> {
  if (typeof text !== "string") return [];
  const out = new Map<string, { repo: string; number: number }>();
  for (const line of stripQuoted(text).matchAll(/^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?depends on:?(?:\*\*)?:?[ \t]*(.*)$/gim))
    for (const m of line[1].matchAll(/(?<![\w./-])([\w.-]{1,100}\/[\w.-]{1,100})#(\d{1,15})\b/g)) {
      const n = Number(m[2]);
      if (Number.isSafeInteger(n) && n > 0) out.set(`${m[1].toLowerCase()}#${n}`, { repo: m[1].toLowerCase(), number: n });
    }
  return [...out.values()];
}

// ── Runway 134, part 2: what each waiting train issue waits for. Reads and shows; scripts/dispatch.mjs still decides. ──

export interface RawIssue { number: number; state?: string; state_reason?: string | null; title?: string | null; body?: unknown; labels?: Array<{ name?: string } | string>; pull_request?: unknown }
/** A looked-up ticket: the issue, null = GitHub says it does not exist, "unread" = could not ask. Three answers, never merged. */
export type Found = RawIssue | null | "unread";
export interface WaitRow { repo: string; number: number; title: string | null; line: string }
export interface WaitRead { rows: WaitRow[]; /** repos that could not be read at all */ blind: string[]; /** numbers only: circles, dropped or missing blockers */ alerts: string[] }

const NOTHING_BLOCKS = "Ready: nothing is blocking it.";
const hasLabel = (i: RawIssue, name: string) => (i.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === name);
/** Same rule as dispatch.mjs: only "closed as completed" is done. Any other close means it will not be done. */
const stateOf = (i: RawIssue): TicketState => (i.state !== "closed" ? "open" : i.state_reason === "completed" ? "done" : "dropped");
const MAX_LOOKUPS = 40;

/** A title for a phone line: one line, no markup, no mentions, no control or direction characters, 50 characters. */
export function plainTitle(t: unknown): string | null {
  if (typeof t !== "string") return null;
  const s = t.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069`*_\[\]<>|\\]/g, " ").replace(/@/g, "@\u200b").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const cp = Array.from(s);
  return cp.length > 50 ? `${cp.slice(0, 49).join("")}…` : s;
}

/** The waiting lines for one repo's open train issues. `rows` holds only issues with no builder and no pull request yet. */
export function waitingLines(repo: string, open: RawIssue[], found: Map<string, Found>, isPrivate: (n: number) => boolean = () => false, back: (n: number) => boolean = () => false): { rows: WaitRow[]; alerts: string[] } {
  const here = repo.toLowerCase();
  const tickets: Ticket[] = [];
  const seen = new Set<number>();
  const foundAt = (r: string, n: number): Found | undefined => found.get(`${r.toLowerCase()}#${n}`);
  for (const i of open) if (!seen.has(i.number)) { seen.add(i.number); tickets.push({ number: i.number, state: "open", blockedBy: [] }); }
  const local = new Map<number, number[]>(), unread = new Map<number, string[]>(), extra = new Map<number, Array<{ ref: string; st: "open" | "done" | "dropped" | "missing" | "unread" }>>();
  const mine = (n: number) => tickets.find((t) => t.number === n)!;
  const asTicket = (n: number, f: RawIssue) => { if (!seen.has(n)) { seen.add(n); tickets.push({ number: n, state: stateOf(f), blockedBy: [] }); } };
  for (const i of open) {
    const want = readBlockedBy(i.body ?? "");
    if (want === null) { unread.set(i.number, ["its description"]); continue; }
    const ok: number[] = [];
    for (const b of want) {
      if (seen.has(b) && open.some((o) => o.number === b)) { ok.push(b); continue; }
      const f = foundAt(here, b);
      if (f === undefined || f === "unread" || (f && f.pull_request)) { unread.set(i.number, [...(unread.get(i.number) ?? []), `#${b}`]); continue; }
      if (f === null) { ok.push(b); continue; } // not in the list: problems() calls it missing
      asTicket(b, f); ok.push(b);
    }
    local.set(i.number, ok);
    for (const o of readOtherRepoBlockers(i.body ?? "")) {
      const ref = `${o.repo}#${o.number}`;
      if (o.repo === here) { // a spelled-out link to this repo is a local blocker
        const f = foundAt(here, o.number);
        if (f === undefined || f === "unread" || (f && f.pull_request)) unread.set(i.number, [...(unread.get(i.number) ?? []), `#${o.number}`]);
        else { if (f) asTicket(o.number, f); ok.push(o.number); }
        continue;
      }
      const f = foundAt(o.repo, o.number);
      extra.set(i.number, [...(extra.get(i.number) ?? []), { ref, st: f === undefined || f === "unread" || (f !== null && !!f.pull_request) ? "unread" : f === null ? "missing" : stateOf(f) }]);
    }
  }
  for (const [n, ok] of local) mine(n).blockedBy = [...new Set(ok)];
  const probs = problems(tickets), alerts: string[] = [];
  const waiting = open.filter((i) => !hasLabel(i, "building") && !i.pull_request && !back(i.number)); // back = its pull request is open: it started and returned
  const names = new Set(waiting.map((i) => i.number));
  for (const p of probs) {
    if (p.kind === "circle" && p.tickets.some((n) => names.has(n))) alerts.push(`${here.split("/")[1]}: ${nums(p.tickets)} wait for each other`);
    else if ((p.kind === "missing" || p.kind === "dropped") && names.has(p.ticket)) alerts.push(`${here.split("/")[1]}: #${p.ticket} waits for #${p.blocker}, which ${p.kind === "missing" ? "does not exist" : "was dropped"}`);
    else if (p.kind === "self" && names.has(p.ticket)) alerts.push(`${here.split("/")[1]}: #${p.ticket} waits for itself`);
  }
  for (const [n, list] of extra) if (names.has(n)) for (const e of list) if (e.st === "missing" || e.st === "dropped") alerts.push(`${here.split("/")[1]}: #${n} waits for ${e.ref}, which ${e.st === "missing" ? "does not exist" : "was dropped"}`);
  const rows: WaitRow[] = waiting.map((i) => {
    const base = whyWaiting(mine(i.number), tickets), ex = extra.get(i.number) ?? [], bad = unread.get(i.number) ?? [];
    let line = base;
    if (base.startsWith("Needs a person")) line = base;
    else if (bad.length || ex.some((e) => e.st === "unread")) line = `Could not read ${[...bad, ...ex.filter((e) => e.st === "unread").map((e) => e.ref)].join(", ")}, so it is not known what it waits for.`;
    else if (ex.some((e) => e.st === "missing")) line = `Needs a person: blocker ${ex.filter((e) => e.st === "missing").map((e) => e.ref).join(", ")} does not exist.`;
    else if (ex.some((e) => e.st === "dropped")) line = `Needs a person: blocker ${ex.filter((e) => e.st === "dropped").map((e) => e.ref).join(", ")} was dropped.`;
    else if (ex.some((e) => e.st === "open")) {
      const refs = ex.filter((e) => e.st === "open").map((e) => e.ref).join(", ");
      line = base.startsWith("Waiting for ") ? `${base.slice(0, -1)} and ${refs}.` : `Waiting for ${refs}.`;
    }
    if (hasLabel(i, "needs-human")) line = "Needs a person: the dispatcher took it out of the queue.";
    else if (line === NOTHING_BLOCKS) line = hasLabel(i, "ready") ? "Ready: it starts when a slot is free." : "Not queued: it has no ready label, so it is built in an agent's own app or waits for a yes.";
    return { repo, number: i.number, title: isPrivate(i.number) ? null : plainTitle(i.title), line };
  }).sort((a, b) => a.number - b.number);
  return { rows, alerts };
}

/** Reads each repo's open train issues and their blockers through `get` (GitHub GET). A repo it cannot read is `blind`, never empty. */
export async function readWaiting(get: (path: string) => Promise<unknown>, repos: string[], isPrivate: (repo: string, n: number) => boolean = () => false): Promise<WaitRead> {
  const out: WaitRead = { rows: [], blind: [], alerts: [] };
  const gone = (e: unknown) => /\b(404|410)\b/.test(String(e));
  await Promise.all([...new Set(repos.map((r) => r.toLowerCase()))].map(async (repo) => {
    try {
      const open: RawIssue[] = [];
      for (let page = 1; page <= 5; page++) {
        const got = await get(`/repos/${repo}/issues?state=open&labels=train&per_page=100&page=${page}`);
        if (!Array.isArray(got)) throw new Error("not a list");
        open.push(...(got as RawIssue[]).filter((i) => i && typeof i.number === "number" && !i.pull_request));
        if (got.length < 100) break;
        if (page === 5) throw new Error("too many to read");
      }
      const found = new Map<string, Found>(), need: Array<[string, number]> = [];
      const inList = new Set(open.map((i) => i.number));
      for (const i of open) {
        for (const b of readBlockedBy(i.body ?? "") ?? []) if (!inList.has(b)) need.push([repo, b]);
        for (const o of readOtherRepoBlockers(i.body ?? "")) need.push([o.repo, o.number]);
      }
      let looked = 0;
      for (const [r, n] of need) {
        const key = `${r}#${n}`;
        if (found.has(key)) continue;
        if (r !== repo && !repos.some((x) => x.toLowerCase() === r)) { found.set(key, "unread"); continue; } // not a repo Harbor reads
        if (++looked > MAX_LOOKUPS) { found.set(key, "unread"); continue; }
        try { found.set(key, (await get(`/repos/${r}/issues/${n}`)) as RawIssue); }
        catch (e) { found.set(key, gone(e) ? null : "unread"); }
      }
      // An issue whose pull request is open has started and come back. If the pull requests can't be read, that is said beside the list.
      let pulls: { number: number; body?: string | null; head?: { ref?: string } }[] = [];
      try { const got = await get(`/repos/${repo}/pulls?state=open&per_page=100`); if (!Array.isArray(got)) throw new Error("not a list"); pulls = got; } catch { out.blind.push(repo); }
      const r = waitingLines(repo, open, found, (n) => isPrivate(repo, n), (n) => pullFor(n, pulls) !== null);
      out.rows.push(...r.rows); out.alerts.push(...r.alerts);
    } catch { out.blind.push(repo); }
  }));
  out.rows.sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
  out.alerts.sort();
  return out;
}

/** The answer to "@LLD Agent waiting": at most 14 lines. "Could not read" and "nothing waits" are different sentences. */
export function waitingReply(r: WaitRead): string {
  const short = (repo: string) => repo.split("/")[1] ?? repo;
  const note = r.blind.length ? `Could not read ${r.blind.map(short).join(" and ")} on GitHub.` : "";
  if (!r.rows.length) return r.blind.length ? `${note} So it is not known what is waiting there.` : "Nothing is waiting: every open train issue has started.";
  const room = 14 - (note ? 1 : 0), many = r.rows.length > room, take = many ? room - 1 : room;
  const lines = r.rows.slice(0, take).map((w) => `${short(w.repo)}#${w.number}${w.title ? ` ${w.title}` : ""}: ${w.line}`);
  if (many) lines.push(`and ${r.rows.length - take} more.`);
  if (note) lines.push(note);
  return lines.join("\n");
}

/** Rings once per distinct set of problems, across two events at once and a restart. `ring` failing leaves it to try again. */
export async function ringOnce(memo: { last?: string }, store: { get(k: string): Promise<unknown>; put(k: string, v: string): Promise<unknown> }, alerts: string[], ring: (body: string) => Promise<unknown>): Promise<boolean> {
  const key = [...new Set(alerts)].sort().join("\n");
  if (!key) { if (memo.last) { memo.last = undefined; await store.put("waiting:rung", "").catch(() => {}); } return false; } // cleared: the same trouble later rings again
  if (memo.last === key) return false; // set before the first await: a second event at once sees it
  const before = memo.last; memo.last = key;
  try {
    if ((await store.get("waiting:rung")) === key) return false;
    await ring(key.split("\n").slice(0, 8).join("\n"));
    await store.put("waiting:rung", key);
    return true;
  } catch (err) { memo.last = before; throw err; }
}
