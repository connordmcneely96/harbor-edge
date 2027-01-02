// Runway 284, part 2: the night shift, connected. src/night-window.ts decides; this file reads the orders, moves labels and keeps
// the night's record. Work by day does not change: only open issues with the label `night` are touched.
//
// It starts nothing itself. It adds `ready` to a good order inside the hours, and the dispatcher (scripts/dispatch.mjs) starts it
// under its own cap. Outside the hours, or when the switch is off, it takes back every `ready` it added that has not started.
// IntakeBrain passes the calls and the clock in. No model. Text in an issue is data: only the fields below are read from it.
import { mayStart, morning, nightKey, park, windowState, type MorningEntry, type NightSettings, type NightTicket } from "./night-window";
import { issuesWithPull } from "./stall";

export const NIGHT_LABEL = "night";
export const PARKED_LABEL = "night-parked";
export const NIGHT_TZ = "America/Chicago";
/** At most this many night orders wait for a builder at once; the dispatcher's own cap still holds. */
export const QUEUE_AT_ONCE = 2;
const KEEP_NIGHTS = 7;
const BUILDER = "claude[bot]";

export interface NightRecord {
  /** Orders this shift gave `ready`, until they are done, parked or taken back. */
  added: Record<string, { at: number; night: string; title: string; url: string }>;
  /** The last question asked on an issue, so it is asked once. */
  asked: Record<string, string>;
  log: Record<string, (MorningEntry & { url?: string })[]>;
  /** What could not be finished (GitHub refused), for the morning note. */
  trouble?: string;
}
export const emptyRecord = (): NightRecord => ({ added: {}, asked: {}, log: {} });

interface Issue { number: number; title?: string; body?: string | null; html_url?: string; updated_at?: string; labels?: (string | { name?: string })[]; pull_request?: unknown; state?: string }
interface Comment { body?: string | null; updated_at?: string; created_at?: string; user?: { login?: string } }
export interface NightIO {
  gh(method: string, path: string, body?: unknown): Promise<unknown>;
  save(r: NightRecord): Promise<void>;
  stopRun(run: string): Promise<{ ok: boolean; text: string }>;
  /** Orders a browser builder has (runway 320): never started here too. */
  given?(): readonly number[];
}

const names = (i: Issue) => (i.labels ?? []).map((l) => String(typeof l === "string" ? l : l?.name ?? "").toLowerCase());
/** One plain line: nothing in a title can ping, link or break the list. */
export const plain = (v: unknown, max = 90): string => {
  const s = String(v ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/[`*_<>|[\]]/g, "").replace(/@(?=\w)/g, "@ ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** "22:30-06:30", "22:30 to 6:30" → minutes after midnight, or null. */
export function parseHours(text: string): { startMinutes: number; stopMinutes: number } | null {
  const m = /^(\d{1,2}):(\d{2})\s*(?:-|–|—|to|until)\s*(\d{1,2}):(\d{2})$/i.exec(text.trim());
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number) as [number, number, number, number];
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return null;
  const startMinutes = h1 * 60 + m1, stopMinutes = h2 * 60 + m2;
  return startMinutes === stopMinutes ? null : { startMinutes, stopMinutes };
}
const hm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
export const hoursText = (s: Pick<NightSettings, "startMinutes" | "stopMinutes">) => `${hm(s.startMinutes)} to ${hm(s.stopMinutes)}, Texas time`;

export type NightCommand = { kind: "show" } | { kind: "off" } | { kind: "on"; startMinutes: number; stopMinutes: number } | { kind: "unclear" };
/** "night", "night off", "night 22:30-06:30". Anything else that only starts with the word is not for us. */
export function nightCommand(text: string): NightCommand | null {
  const t = text.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  if (/^night(?: shift)?$/i.test(t)) return { kind: "show" };
  const m = /^night(?: shift)? (.+)$/i.exec(t);
  if (!m) return null;
  if (/^(?:off|stop)$/i.test(m[1]!)) return { kind: "off" };
  const h = parseHours(m[1]!);
  return h ? { kind: "on", ...h } : /^(?:on$|[\d:]+)/i.test(m[1]!) ? { kind: "unclear" } : null;
}

const section = (body: string, title: RegExp): string => {
  const lines = body.split(/\r?\n/), at = lines.findIndex((l) => /^#{1,4}\s/.test(l) && title.test(l.replace(/^#+\s*/, "")));
  if (at < 0) return "";
  const end = lines.findIndex((l, i) => i > at && /^#{1,4}\s/.test(l));
  return lines.slice(at + 1, end < 0 ? undefined : end).join("\n").trim();
};
const line = (body: string, label: string) => new RegExp(`^[ \\t>*_-]*${label}[ \\t]*\\**[ \\t]*:[ \\t]*\\**[ \\t]*(.+)$`, "im").exec(body)?.[1]?.replace(/\*+/g, "").trim() ?? "";

/** The four fields, read from the order as people and Claude write it. What is not there stays empty: mayStart asks for it. */
export function ticketOf(issue: Issue): NightTicket {
  const body = String(issue.body ?? "").replace(/<!--[\s\S]*?-->/g, "");
  const budget = line(body, "Budget"), num = (re: RegExp) => { const m = re.exec(budget); return m ? Number(m[1]) : undefined; };
  const may = section(body, /^files you may touch/i), checks = section(body, /^checks?\b/i);
  const paths = [...may.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.trim()).filter((p) => /[./]/.test(p));
  const categories = names(issue).filter((n) => /^(?:product-choice|live-data|money|sign-in|secrets)$/.test(n));
  if (paths.some((p) => /(?:^|[-_/])(?:auth|signin|sign-in|oauth|login|session|token)(?:[-_./]|$)/i.test(p))) categories.push("sign-in");
  if (paths.some((p) => /(?:^|[-_/])(?:pay|payments?|billing|stripe|wallet|checkout)(?:[-_./]|$)/i.test(p))) categories.push("money");
  if (paths.some((p) => /(?:^|\/)migrations?(?:\/|$)|\.sql$/i.test(p))) categories.push("live data");
  return {
    id: `#${issue.number}`, title: plain(issue.title), outcome: line(body, "Goal") || section(body, /^goal$/i),
    limits: section(body, /^files you may not touch/i), checkCommand: line(body, "Check") || (/`((?:npm|node|npx|python3?|bash) [^`\n]+)`/.exec(checks)?.[1] ?? ""),
    budget: { minutes: num(/(\d+)\s*min/i), tries: num(/(\d+)\s*(?:tries|try)/i), lines: num(/(\d+)\s*lines?/i) }, categories, paths,
  };
}

/** What the builder ticked off and what comes next, from its own progress comment. */
export function triedOf(body: string | null | undefined): { tried: string[]; nextToTry: string; run: string | null } {
  const b = String(body ?? ""), steps = (re: RegExp) => [...b.matchAll(re)].map((m) => plain(m[1], 120));
  return { tried: steps(/^\s*[-*] \[x\]\s+(.+)$/gim).slice(-5), nextToTry: steps(/^\s*[-*] \[ \]\s+(.+)$/gim)[0] ?? "", run: /\/actions\/runs\/(\d+)/.exec(b)?.[1] ?? null };
}

const note = (r: NightRecord, night: string, e: MorningEntry & { url?: string }) => {
  const all = (r.log[night] ??= []), at = all.findIndex((x) => x.id === e.id);
  if (at >= 0) all[at] = e; else all.push(e);
  for (const k of Object.keys(r.log).sort().slice(0, -KEEP_NIGHTS)) delete r.log[k];
};

/**
 * One look, every five minutes. Everything is read first; if a list can't be read it throws and changes nothing.
 * The record is saved before a label is added, so a restart never gives the same order to a builder twice.
 */
export async function nightStep(io: NightIO, repo: string, settings: NightSettings | null, rec: NightRecord, now: number): Promise<void> {
  const at = `/repos/${repo}`, state = windowState(settings, now), live = Object.keys(rec.added).length > 0;
  if (!settings || (state !== "open" && !live)) return; // nothing to start and nothing to look after: no calls
  const [issues, pulls] = (await Promise.all([
    io.gh("GET", `${at}/issues?state=open&labels=${NIGHT_LABEL}&sort=created&direction=asc&per_page=100`),
    io.gh("GET", `${at}/pulls?state=open&per_page=100`),
  ])) as [Issue[], { number: number; body?: string | null; head?: { ref?: string } }[]];
  if (!Array.isArray(issues) || !Array.isArray(pulls)) throw new Error("the night's list could not be read");
  const open = new Map(issues.filter((i) => !i.pull_request).map((i) => [i.number, i])), inReview = issuesWithPull(pulls);
  const off = (n: string | number, label: string) => io.gh("DELETE", `${at}/issues/${n}/labels/${encodeURIComponent(label)}`).catch((e) => { if (!/→ 404\b/.test(String(e))) throw e; });

  for (const [key, a] of Object.entries(rec.added)) {
    const n = Number(key), entry = { id: `#${n}`, title: a.title, url: a.url };
    let issue = open.get(n);
    if (!issue) { // closed, or the label was taken off: read it, never guess
      issue = (await io.gh("GET", `${at}/issues/${n}`)) as Issue;
    }
    const labels = names(issue), building = labels.includes("building");
    if (inReview.has(n)) {
      const p = pulls.find((x) => issuesWithPull([x]).has(n))!;
      const full = (await io.gh("GET", `${at}/pulls/${p.number}`).catch(() => null)) as { additions?: number; deletions?: number } | null;
      const lines = typeof full?.additions === "number" && typeof full.deletions === "number" ? full.additions + full.deletions : null;
      delete rec.added[key]; note(rec, a.night, { ...entry, status: "done", changedLines: lines, note: `pull request #${p.number} waits for a person` }); await io.save(rec); continue;
    }
    if (issue.state === "closed") { delete rec.added[key]; note(rec, a.night, { ...entry, status: "done", note: "closed" }); await io.save(rec); continue; }
    if (labels.includes("needs-human")) { delete rec.added[key]; note(rec, a.night, { ...entry, status: "parked", note: "two builds failed; the reason is on the issue" }); await io.save(rec); continue; }
    if (!building) {
      if (state === "open" && labels.includes(NIGHT_LABEL)) continue; // waiting for a free builder
      await off(n, "ready"); // the hours are over, the switch is off, or it is no longer night work
      delete rec.added[key]; note(rec, a.night, { ...entry, status: state === "off" ? "stopped" : "skipped", note: state === "off" ? "switched off before it started" : "not started before the stop time" }); await io.save(rec); continue;
    }
    const comments = (await io.gh("GET", `${at}/issues/${n}/comments?per_page=100`)) as Comment[];
    const times = [issue.updated_at, ...comments.flatMap((c) => [c.updated_at, c.created_at])].map((t) => Date.parse(String(t ?? ""))).filter(Number.isFinite);
    const said = triedOf([...comments].reverse().find((c) => c.user?.login === BUILDER)?.body);
    const p = park({ id: key, lastNewProgressAt: times.length ? Math.max(...times) : Number.NaN, tried: said.tried, nextToTry: said.nextToTry, stopSwitch: state === "off" }, now);
    if (!p.parked) continue;
    const stop = said.run ? await io.stopRun(said.run) : { ok: false, text: "No run was found to stop." };
    if (!stop.ok && p.status === "stopped") { rec.trouble = `#${n} may still run: ${plain(stop.text, 120)}`; }
    // Parked is not failed: it keeps its branch, leaves the queue, and says what to try next.
    await io.gh("POST", `${at}/issues/${n}/labels`, { labels: [PARKED_LABEL] });
    await off(n, "ready");
    if (stop.ok) await off(n, "building"); // a run that may still go keeps its slot
    await io.gh("POST", `${at}/issues/${n}/comments`, { body: [`<!-- harbor-night -->`, `**${p.status === "stopped" ? "Stopped" : "Parked"}: ${p.reason}.** Nothing was lost; what was pushed stays on its branch.`, "", `Tried: ${p.tried.length ? p.tried.join("; ") : "not on record"}.`, `Next to try: ${p.nextToTry}.`, ...(stop.ok ? [] : [`The run: ${plain(stop.text, 160)}`]), "", `To go on, a person takes off \`${PARKED_LABEL}\`.`].join("\n") });
    delete rec.added[key]; note(rec, a.night, { ...entry, status: p.status, note: `${p.reason}; next: ${p.nextToTry}` }); await io.save(rec);
  }

  if (state !== "open") return;
  const night = nightKey(settings, now); if (!night) return;
  let free = QUEUE_AT_ONCE - Object.keys(rec.added).filter((k) => !names(open.get(Number(k)) ?? { number: 0 }).includes("building")).length;
  const held = new Set(io.given?.() ?? []);
  for (const i of [...open.values()].sort((a, b) => a.number - b.number)) {
    if (free <= 0) break;
    const labels = names(i), key = String(i.number);
    if (rec.added[key] || inReview.has(i.number) || held.has(i.number) || ["ready", "building", "needs-human", PARKED_LABEL].some((l) => labels.includes(l))) continue; // ready by a person is a person's, by day or night
    const may = mayStart(ticketOf(i), state), entry = { id: `#${i.number}`, title: plain(i.title), url: String(i.html_url ?? "") };
    if (!may.allowed) {
      if (may.status !== "needs a person") continue;
      note(rec, night, { ...entry, status: "skipped", note: may.question });
      if (rec.asked[key] !== may.question) { rec.asked[key] = may.question; await io.save(rec); await io.gh("POST", `${at}/issues/${i.number}/comments`, { body: `<!-- harbor-night -->\nNot started tonight. ${may.question}` }); } else await io.save(rec);
      continue;
    }
    delete rec.asked[key];
    rec.added[key] = { at: now, night, title: entry.title, url: entry.url }; await io.save(rec);
    try { await io.gh("POST", `${at}/issues/${i.number}/labels`, { labels: ["ready"] }); } catch (e) { delete rec.added[key]; await io.save(rec); throw e; }
    free--;
  }
}

/** For the top of the morning standup: parked first. Nothing to say when the shift was never on. */
export function morningText(settings: NightSettings | null, rec: NightRecord, now: number): string {
  if (!settings) return "";
  const state = windowState(settings, now), key = nightKey(settings, now), nights = Object.keys(rec.log).sort();
  const last = nights.at(-1), day = 86_400_000;
  // Only the night that just ended. An older one was told already; a missed night is skipped, never caught up.
  const fresh = last && key && Date.parse(`${key}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`) <= day ? rec.log[last]! : [];
  if (!fresh.length) return settings.enabled ? "🌙 **Night shift:** nothing ran." : "";
  const rows = morning(fresh).map((l) => `- ${l}`);
  return [`🌙 **Night shift${state === "open" ? ", still going" : ""}:**`, ...rows, ...(rec.trouble ? [`- ${rec.trouble}`] : [])].slice(0, 13).join("\n");
}

/** `@LLD Agent night`: the hours, whether it is on, and what it is looking after. */
export function nightStatus(settings: NightSettings | null, rec: NightRecord, now: number): string {
  if (!settings) return "🌙 The night shift is off. No hours are set. Say `night 22:30-06:30` to start.";
  const words = { off: "off", before: "on, waiting for the hours", open: "open now", closing: "closing: nothing new starts", closed: "on, closed until tonight" }[windowState(settings, now)];
  const mine = Object.entries(rec.added).map(([n, a]) => `#${n} ${a.title}`);
  return [`🌙 **Night shift: ${words}.** Hours ${hoursText(settings)}.`, mine.length ? `Looking after: ${mine.join("; ")}.` : "No night work is waiting for a builder.", ...(settings.enabled ? ["`night off` stops it at once."] : [])].join("\n");
}
