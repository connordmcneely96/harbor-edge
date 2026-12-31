// Say only what is proven: words for a delivery (runway 148, part 1).
// The first half is pure code: no network, no model, no clock; the caller passes receipts in.
// Part 2 (second half): claims in an agent's message, `where is #N`, `readout`. Its reach goes through the `ClaimIO` seam, so a fake can stand in for GitHub and storage.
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
    else if (!SKIPPABLE.has(s) && !(s === "checks green" && have.has("merged")) && !gap) gap = s; // a merge is GitHub's own fact: unseen checks don't hide it (part 2)
  }
  const above = gap !== null && STATES.slice(STATES.indexOf(gap) + 1).some((s) => have.has(s));
  return { status: state ? "ok" : "not on record", state, gap: above ? gap : null, ignored };
}
export function sameCommit(a: unknown, b: string): boolean {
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

// ── Part 2: say what is really true about a pull request an agent named (runway 148) ──

/** What GitHub and Harbor's own tables say about one pull request. `liveAt`: start of the last good deploy of its repo, null = not on record. */
export interface PullFacts {
  repo: string; number: number; url: string; state: "open" | "merged" | "closed"; head: string; mergedAt: number | null; private: boolean;
  checks: "green" | "failed" | "running" | "none" | "unread"; liveAt: number | null;
}
export interface PullRef { repo?: string; number: number }

const LINK = /https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/(\d+)/gi;
const OTHER_URL = /https?:\/\/\S+/gi;
const SHORT = /(?<![\w&/.-])(?:([\w.-]+(?:\/[\w.-]+)?))?#(\d{1,9})(?!\w)/g;
/** Every pull request or issue number named in a text. Other web addresses are blanked first: a "#12" inside one is not a number. */
export function refsIn(text: unknown): PullRef[] {
  if (typeof text !== "string") return [];
  const out = new Map<string, PullRef>();
  const add = (repo: string | undefined, n: number): void => {
    let r = repo?.replace(/\.git$/i, "");
    if (r && /^(?:pr|pull|issue|number|no)$/i.test(r)) r = undefined; // "PR#12" names no repo
    out.set(`${(r ?? "").toLowerCase()}#${n}`, { ...(r ? { repo: r } : {}), number: n });
  };
  const rest = text.replace(LINK, (_m, o: string, r: string, n: string) => { add(`${o}/${r}`, Number(n)); return " "; }).replace(OTHER_URL, " ");
  for (const m of rest.matchAll(SHORT)) add(m[1], Number(m[2]));
  return [...out.values()];
}
/** The one reference of a message, or null when there are none or several (several numbers: no reply). */
export function onlyRef(text: unknown): PullRef | null { const r = refsIn(text); return r.length === 1 ? r[0]! : null; }

const OPENED = /\b(?:opened|created|filed|raised|submitted|pushed|drafted)\b[^.!?\n;]{0,40}\b(?:pull request|pull|pr)\b|\b(?:pull request|pr)\b[^.!?\n;]{0,40}\b(?:is open|is up|opened|created|filed|ready for review)\b/i;
function sentenceAt(text: string, at: number): string {
  const a = Math.max(text.lastIndexOf(".", at), text.lastIndexOf("\n", at), text.lastIndexOf(";", at), text.lastIndexOf("!", at), text.lastIndexOf("?", at)) + 1;
  const ends = [".", "\n", ";", "!", "?"].map((c) => text.indexOf(c, at)).filter((i) => i >= 0);
  return text.slice(a, ends.length ? Math.min(...ends) : text.length);
}
/** The state GitHub's facts prove, for judging words against. */
export function stateOfPull(f: PullFacts): State | null {
  if (f.state === "merged") return f.liveAt !== null && f.mergedAt !== null && f.liveAt > f.mergedAt ? "deployed" : "merged";
  const at = f.mergedAt ?? 0;
  return proven([{ kind: "implemented", link: f.url, at }, ...(f.checks === "green" ? [{ kind: "checks green" as const, commit: f.head, at }] : [])], f.head).state;
}
/** The honest words for one pull request, without the number. Never "not merged" for what could not be read. */
export function honestPull(f: PullFacts): string {
  if (f.state === "closed") return "closed without merging";
  if (f.state === "merged") {
    const s = stateOfPull(f);
    return s === "deployed" ? HONEST.deployed : f.liveAt === null ? "merged; the deploy is not on record" : HONEST.merged;
  }
  switch (f.checks) {
    case "green": return HONEST["checks green"];
    case "failed": return "checks failed, not merged yet";
    case "running": return "checks still running, not merged yet";
    case "none": return "open, no checks on record, not merged yet";
    default: return "open, not merged yet; the checks could not be read";
  }
}
const label = (f: PullFacts, ref: PullRef) => `${ref.repo ? `${ref.repo.split("/").pop()}` : ""}#${f.number}`;
/** The one short reply to a message that claims more than the facts prove, or null. */
export function claimReply(text: unknown, f: PullFacts, ref: PullRef = { number: f.number }): string | null {
  if (typeof text !== "string") return null;
  const state = stateOfPull(f), c = checkWords(text, state);
  if (c.status !== "ok") return null;
  const own = ownWords(text);
  // "opened the pull request" is true while it is open (and after): "done" in that sentence is about opening.
  const claims = c.claims.filter((k) => !((k.word === "done" || k.word === "works") && OPENED.test(sentenceAt(own, k.at))));
  if (!claims.length) return null;
  return `${label(f, ref)}: ${honestPull(f)}.`;
}
/** The answer to `where is #12`: the state and its links. */
export function whereReply(f: PullFacts): string {
  const c = f.head ? ` · commit https://github.com/${f.repo}/commit/${f.head}` : "";
  return `#${f.number} (${f.repo.split("/")[1]}): ${honestPull(f)}.\n${f.url}${c}`;
}

export type DeliveryAsk = { kind: "where"; repo?: string; number: number } | { kind: "readout" };
/** `where is #12`, `where is harbor-edge#12`, `where is #12 in harbor-edge`, `where is <pull link>`, `readout`. Text with the agent's name already removed. */
export function askDelivery(text: unknown): DeliveryAsk | null {
  if (typeof text !== "string") return null;
  const t = text.replace(/`/g, " ").trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  if (/^readout$/i.test(t)) return { kind: "readout" };
  const m = /^where is (.+)$/i.exec(t);
  if (!m) return null;
  const rest = m[1]!, tail = /^(.*?)\s+(?:in|on)\s+(?:the\s+)?([\w./-]+?)(?:\s+repo)?$/i.exec(rest), core = tail ? tail[1]! : rest;
  if (!/^(?:(?:[\w.-]+(?:\/[\w.-]+)?\s?)?#\d{1,9}|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+)$/.test(core)) return null; // "where is H-ABC123" is a trace; "where is the plan" is talk
  const ref = onlyRef(core.replace(/\s#/, "#"));
  if (!ref) return null;
  const repo = ref.repo ?? tail?.[2];
  return { kind: "where", ...(repo ? { repo } : {}), number: ref.number };
}

export interface ReplyRow { message_id: string; space_id: string; at: number }
export const REPLIES_PER_HOUR = 6;
export const HOUR_MS = 3_600_000;
/** What a claim check may reach. Every method may throw or return null: that is "could not read", and then nobody is told anything. */
export interface ClaimIO {
  now(): number;
  sql: { exec(q: string, ...args: unknown[]): { toArray(): Record<string, unknown>[] } };
  isMe(authorId: string): Promise<boolean>;
  isAgent(authorId: string): Promise<boolean>;
  /** Throws when it can't tell: then the Space counts as private. */
  isPrivate(spaceId: string): Promise<boolean>;
  /** The repo a reference means; null = can't tell which, or not a repo Harbor reads. Never a guess. */
  repoOf(ref: PullRef): Promise<string | null>;
  /** null = GitHub could not be read; "not found" = GitHub said there is no such pull request. */
  facts(repo: string, number: number): Promise<PullFacts | "not found" | null>;
  post(spaceId: string, threadRootId: string, body: string): Promise<void>;
}
export interface HeardMessage { messageId: string; authorId: string; body: string; spaceId: string; threadRootId: string }
const MAX_CLAIM_TEXT = 2000;
const within = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Error("too slow")), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });

/** An agent's message in a shared Space. Replies at most once to it. Never throws; the reason (for tests and logs) is the return value. */
export async function hearClaim(io: ClaimIO, m: HeardMessage): Promise<string> {
  try {
    if (!m || typeof m.body !== "string" || !m.messageId || !m.spaceId || !m.threadRootId || !m.authorId) return "unreadable";
    if (m.body.length > MAX_CLAIM_TEXT) return "too long";
    const ref = onlyRef(m.body);
    if (!ref) return "no single number";
    if (ownWords(m.body) !== m.body) return "has a quote";
    if (!checkWords(m.body, null).claims.length) return "no claim";
    io.sql.exec("CREATE TABLE IF NOT EXISTS delivery_replies (message_id TEXT PRIMARY KEY, space_id TEXT, at INTEGER)");
    if (io.sql.exec("SELECT 1 FROM delivery_replies WHERE message_id = ?", m.messageId).toArray().length) return "already answered";
    if (await io.isMe(m.authorId) || !(await io.isAgent(m.authorId))) return "not an agent";
    if (await io.isPrivate(m.spaceId)) return "private space";
    const repo = await within(io.repoOf(ref), 8000);
    if (!repo) return "repo unknown";
    const f = await within(io.facts(repo, ref.number), 12000);
    if (!f || f === "not found") return "no facts";
    if (f.private) return "private repo";
    const body = claimReply(m.body, f, ref);
    if (!body) return "nothing to correct";
    // Reserve with no await between the look and the write: two events at once can't both pass.
    const now = io.now();
    if (!Number.isFinite(now)) return "no clock";
    if (io.sql.exec("SELECT 1 FROM delivery_replies WHERE message_id = ?", m.messageId).toArray().length) return "already answered";
    const recent = Number(io.sql.exec("SELECT COUNT(*) AS n FROM delivery_replies WHERE space_id = ? AND at > ?", m.spaceId, now - HOUR_MS).toArray()[0]?.n ?? 0);
    if (recent >= REPLIES_PER_HOUR) return "hourly limit";
    io.sql.exec("INSERT INTO delivery_replies (message_id, space_id, at) VALUES (?,?,?)", m.messageId, m.spaceId, now);
    io.sql.exec("DELETE FROM delivery_replies WHERE at < ?", now - 7 * 24 * HOUR_MS);
    await io.post(m.spaceId, m.threadRootId, body);
    return "replied";
  } catch { return "failed quietly"; }
}

/** `where is #12`: the three different answers stay apart. */
export async function answerWhere(io: Pick<ClaimIO, "repoOf" | "facts">, ask: { repo?: string; number: number }): Promise<string> {
  const n = `#${ask.number}`;
  let repo: string | null;
  try { repo = await within(io.repoOf(ask), 8000); } catch { return `Could not work out which repo ${n} is in. That is not the same as not on record.`; }
  if (!repo) return ask.repo ? `I don't read a repo called ${ask.repo.slice(0, 60)}. \`@LLD Agent repos\` lists the ones I do.` : `${n} is in more than one repo, or none I know. Say which: \`where is harbor-edge${n}\`.`;
  let f: PullFacts | "not found" | null;
  try { f = await within(io.facts(repo, ask.number), 12000); } catch { f = null; }
  if (f === null) return `Could not read ${n} in ${repo.split("/")[1]} from GitHub just now. That is not the same as not on record.`;
  if (f === "not found") return `${n} (${repo.split("/")[1]}): not on record.`;
  if (f.private) return `${n} is in a private repo. I won't show it here.`;
  return whereReply(f);
}

export interface PullRow { repo: string; pr: number; url: string; state: string; checks: string; head: string; updatedAt: number; title?: string | null; private?: boolean }
/** Harbor's own pull records as readout items. Receipts come only from what the row holds; "today" = the last 24 hours. */
export function readoutItems(rows: unknown, now: number): Item[] | null {
  if (!Array.isArray(rows)) return null;
  const out: Item[] = [];
  for (const r of rows as Partial<PullRow>[]) {
    if (!r || typeof r.repo !== "string" || typeof r.pr !== "number" || r.state === "closed") continue;
    const at = Number.isFinite(r.updatedAt) ? Number(r.updatedAt) : 0, head = String(r.head ?? ""), [sha, conclusion] = String(r.checks ?? "").split(":");
    const url = typeof r.url === "string" && /^https:\/\/\S+$/.test(r.url) ? r.url : undefined, name = `${r.repo.split("/").pop()}#${r.pr}`;
    const green = conclusion === "success" && !!head && sameCommit(sha, head), red = !!conclusion && conclusion !== "success" && !!head && sameCommit(sha, head);
    const receipts: Receipt[] = [];
    if (url) receipts.push({ kind: "implemented", link: url, at });
    if (green) receipts.push({ kind: "checks green", commit: head, at });
    if (r.state === "merged") receipts.push({ kind: "merged", ...(url ? { link: url } : {}), ...(head ? { commit: head } : {}), at });
    out.push({ title: r.title ? `${name} ${r.title}` : name, ...(r.private ? { private: true } : {}), receipts, ...(head ? { head } : {}), at: at > now - 86_400_000 ? "today" : "earlier",
      ...(red ? { side: "blocked" as const, why: `checks ${conclusion}` } : {}), ...(r.state === "open" && green ? { next: `review ${name}: checks green` } : {}) });
  }
  return out;
}
