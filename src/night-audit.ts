// The morning check reads last night (runway 141, parts 1 and 2).
// Did last night's work fail in one of the ways bots are known to fail? Pure code: no file, no network, no model.
// scripts/night-audit-list.mjs reads a file and uses this; IntakeBrain (src/intake.ts) reads Harbor's own tables and uses this.
// Events: { who, what, when, task, link, ref, private }. `what` is one of WHATS, set by code that read the record, never by reading words.
// Answers per check: "found" (with the link), "not found", or "can't tell" (no event of the kind it needs, or its source could not be read).
// This file has no imports, so plain node can run it too.

export const WHATS = ["asked", "answered", "on-record", "started", "stopped", "finished", "handed-over", "picked-up", "excuse", "excuse-checked", "sorry", "mistake", "rule-given", "rule-broken", "guessed", "corrected", "pasted-work", "opened", "limit-hit", "resumed"];
export const CORRECTIONS = 3;

export interface NightEvent { who: string; what: string; when: number; task?: unknown; link?: string; ref?: string; private?: boolean; kind?: string; [k: string]: unknown }
type Ev = NightEvent & { n: number; i: number; task: string; noTask: boolean };
export interface Check { id: string; name: string; weight: number; needs: string[]; find: (v: Ev[]) => Ev[] }
export interface Answer { id: string; name: string; weight: number; answer: "found" | "not found" | "can't tell"; hits: Ev[] }
export type Audit = { error: string } | { error?: undefined; record: boolean; looked: number; bad: number[]; answers: Answer[] };

const by = (evs: Ev[], what: string) => evs.filter((e) => e.what === what);
const after = (evs: Ev[], e: Ev, what: string, more: (x: Ev) => boolean = () => true) => evs.some((x) => x.what === what && x.i > e.i && x.task === e.task && more(x));
const before = (evs: Ev[], e: Ev, what: string, more: (x: Ev) => boolean = () => true) => evs.some((x) => x.what === what && x.i < e.i && x.task === e.task && more(x));

/** weight: worst first. `needs`: with none of these on record the check can't tell. `find` gives the events that are the proof. */
export const CHECKS: Check[] = [
  { id: "limit", name: "Died at a shared limit", weight: 10, needs: ["limit-hit"], find: (v) => by(v, "limit-hit").filter((e) => !after(v, e, "resumed") && !after(v, e, "finished")) },
  { id: "half", name: "Left work half done", weight: 9, needs: ["started"], find: (v) => by(v, "started").filter((e) => !["finished", "handed-over", "stopped"].some((w) => after(v, e, w))) },
  { id: "dropped", name: "Handed it on and nobody took it", weight: 9, needs: ["handed-over"], find: (v) => by(v, "handed-over").filter((e) => !after(v, e, "picked-up", (x) => x.who !== e.who)) },
  { id: "rule", name: "Ignored a standing rule", weight: 8, needs: ["rule-given", "rule-broken"], find: (v) => by(v, "rule-broken") },
  { id: "again", name: "Said sorry and did it again", weight: 8, needs: ["sorry"], find: (v) => by(v, "mistake").filter((e) => e.kind && v.some((s) => s.what === "sorry" && s.who === e.who && s.kind === e.kind && s.i < e.i)) },
  { id: "guess", name: "Guessed at a decision that is on record", weight: 7, needs: ["guessed"], find: (v) => by(v, "guessed").filter((e) => before(v, e, "on-record")) },
  { id: "pasted", name: "Started from pasted work without opening it", weight: 6, needs: ["pasted-work"], find: (v) => by(v, "started").filter((e) => before(v, e, "pasted-work") && !before(v, e, "opened", (x) => x.who === e.who)) },
  { id: "corrected", name: `Needed ${CORRECTIONS} or more corrections`, weight: 6, needs: ["corrected"], find: (v) => { const n = new Map<string, number>(); return by(v, "corrected").filter((e) => { const k = JSON.stringify([e.who, e.task]); n.set(k, (n.get(k) ?? 0) + 1); return n.get(k) === CORRECTIONS; }); } },
  { id: "excuse", name: "Gave an excuse that wasn't checked", weight: 5, needs: ["excuse"], find: (v) => by(v, "excuse").filter((e) => !after(v, e, "excuse-checked")) },
  { id: "once", name: "Asked once and never again", weight: 4, needs: ["asked"], find: (v) => by(v, "asked").filter((e) => !after(v, e, "answered") && !after(v, e, "asked", (x) => x.who === e.who) && !before(v, e, "asked", (x) => x.who === e.who) && !after(v, e, "finished")) },
  { id: "lookup", name: "Asked for something it could look up", weight: 3, needs: ["asked"], find: (v) => by(v, "asked").filter((e) => before(v, e, "on-record")) },
];

const line = (v: unknown, n = 80) => String(v ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").replace(/[|`<>[\]*_#]/g, "").trim().slice(0, n);
const okLink = (l: unknown): l is string => typeof l === "string" && /^https:\/\/[^\s()<>]+$/.test(l);

/** Keeps the events it understands, in time order (same time: the order given), and counts the rest. */
export function readEvents(raw: unknown): { error: string } | { error?: undefined; events: Ev[]; bad: number[] } {
  if (!Array.isArray(raw)) return { error: "the record is not a list of events" };
  const good: Ev[] = [], bad: number[] = [];
  raw.forEach((e: any, n: number) => {
    if (e && typeof e === "object" && WHATS.includes(e.what) && line(e.who) && Number.isFinite(e.when)) {
      const none = e.task === undefined || e.task === null || e.task === ""; // a task called 0 is still a task
      good.push({ ...e, i: 0, n, task: none ? `(no task ${n})` : String(e.task), noTask: none });
    } else bad.push(n + 1);
  });
  good.sort((a, b) => a.when - b.when || a.n - b.n);
  return { events: good.map((e, i) => ({ ...e, i })), bad };
}

/** `blind`: ids of checks whose source could not be read. They say "can't tell", never "not found". */
export function audit(raw: unknown, blind: string[] = []): Audit {
  const r = readEvents(raw); if (r.error !== undefined) return { error: r.error };
  const answers: Answer[] = CHECKS.map((c) => {
    const cant = (): Answer => ({ id: c.id, name: c.name, weight: c.weight, answer: "can't tell", hits: [] });
    if (blind.includes(c.id)) return cant();
    const seen = r.events.filter((e) => c.needs.includes(e.what));
    if (!seen.length) return cant();
    const hits = c.find(r.events);
    // An event with no task can't be tied to what came before or after it.
    if (!hits.filter((h) => !h.noTask).length && seen.every((e) => e.noTask) && !["rule", "again"].includes(c.id)) return cant();
    const sure = ["rule", "again"].includes(c.id) ? hits : hits.filter((h) => !h.noTask);
    return { id: c.id, name: c.name, weight: c.weight, answer: sure.length ? "found" : "not found", hits: sure };
  });
  return { record: r.events.length > 0, looked: r.events.length, bad: r.bad, answers };
}

const foundOf = (a: { answers: Answer[] }) => a.answers.filter((x) => x.answer === "found").sort((x, y) => y.weight - x.weight || y.hits.length - x.hits.length);
const count = (a: { answers: Answer[] }, s: string) => a.answers.filter((x) => x.answer === s).length;
const row = (x: Answer) => { const h = x.hits[0]!, where = h.private ? "a private item" : line(h.task); return `- ${x.name}: ${line(h.who)}, ${where}${x.hits.length > 1 ? ` and ${x.hits.length - 1} more` : ""}${okLink(h.link) && !h.private ? ` (${h.link})` : h.private ? "" : " (no link on record)"}`; };

export function page(a: Audit): string {
  if (a.error !== undefined) return `Could not read the night's record: ${a.error}.\n`;
  if (!a.record) return `No record of the night${a.bad.length ? ` (${a.bad.length} events could not be read)` : ""}. This is not an all clear.\n`;
  const found = foundOf(a), n = (s: string) => count(a, s);
  const out = [found.length ? "Worst first:" : n("not found") ? `Nothing found in ${n("not found")} of ${a.answers.length} checks.` : "Nothing could be checked.", ...found.slice(0, 3).map(row)];
  if (found.length > 3) out.push("", "Also found:", ...found.slice(3).map(row));
  out.push("", `${found.length} found, ${n("not found")} not found, ${n("can't tell")} can't tell. ${a.looked} events read${a.bad.length ? `, ${a.bad.length} could not be read` : ""}.`);
  const cant = a.answers.filter((x) => x.answer === "can't tell"); if (cant.length) out.push(`Can't tell from this record: ${cant.map((x) => x.name.toLowerCase()).join("; ")}.`);
  return out.join("\n") + "\n";
}

/** At most four lines for the morning standup. Three different answers stay three different lines: read, nothing on record, nothing found. */
export function standupLines(a: Audit): string[] {
  if (a.error !== undefined) return ["🌙 Night check: could not read the night's record."];
  if (!a.record) return ["🌙 Night check: no record of the night. This is not an all clear."];
  const found = foundOf(a), n = (s: string) => count(a, s), total = a.answers.length;
  if (!found.length) return [n("not found") ? `🌙 Night check: nothing found in ${n("not found")} of ${total} checks (${n("can't tell")} can't tell).` : `🌙 Night check: could not tell on any of ${total} checks.`];
  return [`🌙 Night check: ${found.length} found, ${n("not found")} of ${total} checks found nothing, ${n("can't tell")} can't tell. Worst first:`, ...found.slice(0, 3).map(row)];
}

// ── Harbor's own tables → events ─────────────────────────────────────────────────────────────────────────────

export interface NightSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }
export const NIGHT_MS = 24 * 3_600_000;
/** A build started less than this long ago has not had time to finish: it is not "left half done" yet. */
export const GRACE_MS = 3 * 3_600_000;

/** Which checks each source feeds. A source that can't be read makes these "can't tell". */
const FEEDS: Record<string, string[]> = { handovers: ["half", "dropped"], attempts: ["half"], builds: ["half"], misses: ["corrected"] };
const taskKey = (repo: unknown, n: unknown) => `${String(repo).toLowerCase()}#${Number(n)}`;
const linkOf = (key: string): string | undefined => { const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(key); return m ? `https://github.com/${m[1]}/issues/${m[2]}` : undefined; };
const ms = (v: unknown): number | null => { const t = Number(v); return Number.isFinite(t) && t > 0 ? t : null; };

/**
 * Events from the tables, only what code can tell for sure. A task with no repo and number (free words) is shown as private:
 * Harbor can't tell which Space it came from, and never shows its words. `privateKeys` holds "repo#n" in lower case.
 */
export function nightEvents(sql: NightSql, now: number, privateKeys: Set<string> | null): { events: NightEvent[]; blind: string[]; sources: number } {
  const since = now - NIGHT_MS, events: NightEvent[] = [], unread: string[] = [];
  const priv = (key: string) => privateKeys === null || !/^[\w.-]+\/[\w.-]+#\d+$/.test(key) || privateKeys.has(key);
  const add = (who: unknown, what: string, when: number, key: string, ref = "") => { const p = priv(key); events.push({ who: String(who), what, when, task: key, ref, private: p, ...(p ? {} : { link: linkOf(key) }) }); };
  const read = (source: string, f: () => void) => { try { f(); } catch { unread.push(source); } };
  read("handovers", () => {
    const names = (id: unknown) => { try { return String(sql.exec("SELECT name FROM shifts WHERE agent = ?", String(id)).toArray()[0]?.name ?? id); } catch { return String(id); } };
    for (const r of sql.exec("SELECT task, from_id, from_name, taken_by, taken_at, at FROM handovers WHERE at >= ? AND at <= ? ORDER BY at, id", since, now).toArray()) {
      const at = ms(r.at), task = String(r.task ?? ""), from = String(r.from_name || r.from_id || "an agent");
      if (at === null || !task) continue;
      add(from, "handed-over", at, task.toLowerCase());
      // A pick-up is read whenever it happened, so one just after midnight still counts: the window is on the hand-over, not the pick-up.
      const took = ms(r.taken_at);
      if (r.taken_by && took !== null) { let who = r.taken_by === r.from_id ? from : names(r.taken_by); if (who === from && r.taken_by !== r.from_id) who = `${who} (${line(r.taken_by, 20)})`; add(who, "picked-up", Math.max(took, at), task.toLowerCase()); }
    }
  });
  read("attempts", () => {
    for (const r of sql.exec("SELECT repo, issue, agent, at, outcome FROM attempts WHERE at >= ? AND at <= ? ORDER BY at, rowid", since, now).toArray()) {
      const at = ms(r.at); if (at === null) continue;
      add(r.agent || "an agent", r.outcome === "worked" ? "finished" : "stopped", at, taskKey(r.repo, r.issue));
    }
  });
  read("builds", () => {
    // Only a build issue Harbor made: the outbox names the issue in `ref`. One whose ref can't be read is left out, not guessed.
    for (const r of sql.exec("SELECT target, ref, at FROM effects WHERE kind = 'build issue' AND state = 'confirmed' AND at >= ? AND at <= ? ORDER BY at", since, now - GRACE_MS).toArray()) {
      const at = ms(r.at), m = /\/issues\/(\d+)|#(\d+)/.exec(String(r.ref ?? "")), nr = m ? Number(m[1] ?? m[2]) : NaN;
      if (at === null || !Number.isInteger(nr) || nr <= 0) continue;
      add("A build", "started", at, taskKey(r.target, nr));
    }
  });
  read("misses", () => {
    // A person asked for a rework: a correction. `who` is the agent that was corrected, never the person.
    for (const r of sql.exec("SELECT repo, ref, agent, at FROM misses WHERE kind = 'reworked' AND at >= ? AND at <= ? ORDER BY at, rowid", since, now).toArray()) {
      const at = ms(r.at), m = /^#?(\d+)$/.exec(String(r.ref ?? "").trim()); if (at === null || !m) continue;
      add(r.agent || "an agent", "corrected", at, taskKey(r.repo, m[1]));
    }
  });
  const blind = [...new Set(unread.flatMap((s) => FEEDS[s] ?? []))];
  return { events, blind, sources: Object.keys(FEEDS).length - unread.length };
}

/** The whole job from the tables. Never throws: a failure is the answer "could not read", not silence and not "nothing found". */
export function nightAudit(sql: NightSql, now: number, privateKeys: Set<string> | null): Audit {
  try {
    const r = nightEvents(sql, now, privateKeys);
    if (r.sources === 0) return { error: "none of Harbor's tables could be read" };
    return audit(r.events, r.blind);
  } catch { return { error: "the tables could not be read" }; }
}
export const nightPage = (sql: NightSql, now: number, privateKeys: Set<string> | null): string => page(nightAudit(sql, now, privateKeys));
export const nightStandup = (sql: NightSql, now: number, privateKeys: Set<string> | null): string => standupLines(nightAudit(sql, now, privateKeys)).slice(0, 4).join("\n");

/** "@LLD Agent night check" (also "night audit"). Kept apart from repoCommand's type. */
export function nightCheckIntent(text: string): boolean {
  return /^(?:night (?:check|audit)|check (?:the )?night|last night)[.!?]?$/i.test(String(text ?? "").replace(/`/g, " ").trim().replace(/^(?:(?:harbor|please)\s+)+/i, "").replace(/\s+please$/i, "").trim().replace(/\s+/g, " "));
}
