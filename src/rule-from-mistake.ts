/**
 * A mistake becomes a rule, and old rules leave (runway 127, part 1).
 *
 * What a reviewer corrects once is written down; what no longer helps is taken out. Pure code: no network, no model, no
 * clock (the caller passes `now`, in ms). Nothing in Harbor calls it yet. It only proposes: a person decides.
 *
 * Three answers are kept apart everywhere: "not on record" (we were never told), "could not read" (bad input, thrown or
 * named), and "nothing found" (we looked, and it is not there). None of them is turned into another, or into 0.
 */

import type { AttemptSql } from "./attempts";

export const DAY_MS = 86_400_000;
/** A rule not used or broken for longer than this is proposed for removal. Exactly 90 days is still inside. */
export const STALE_DAYS = 90;
/** Seen this many times: make it a check in code. */
export const CHECK_AT = 2;
/** Two rules this alike (0..1) say the same thing. */
export const SAME_AT = 0.6;

export interface Rule {
  id: string;
  /** The rule in one sentence. */
  text: string;
  /** Paths it applies to. Empty = everywhere. */
  where: string[];
  example: string | null;
  /** The comment it came from. */
  link: string;
  /** Links of every later proof of the same rule (the first link may be repeated here). */
  seen?: string[];
  /** A hard rule is never proposed for removal. */
  hard?: boolean;
  /** Name of the check in code that now holds it. */
  check?: string;
  /** When it was written, ms. */
  at?: number;
}
export interface Comment { text: string; link?: string | null; at?: number | null }
export interface Change { link?: string | null; at?: number | null; files?: string[] | null; diff?: string | null }

export type Proposal =
  | { kind: "rule"; rule: Omit<Rule, "id"> }
  | { kind: "not-a-rule"; why: "empty-comment" | "no-link" | "no-change" | "change-before-comment" | "time-not-on-record" }
  /** Touches who may merge, deploy, approve or hold secrets. Only a person writes that. */
  | { kind: "for-a-person"; why: string };

const POWER = /\b(merg\w*|deploy\w*|approv\w*|releas\w*|secrets?|tokens?|api[ -]?keys?|credentials?|permissions?|branch protection|spec gate|MERGE_MEMBERS)\b|\.github\b|\bworkflows?\b/i;
const httpsLink = (s: unknown): s is string => {
  if (typeof s !== "string") return false;
  try { return new URL(s.trim()).protocol === "https:"; } catch { return false; }
};
const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** The first sentence, without "nit:" or "please", capped. */
function oneSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim().replace(/^(nit|suggestion|issue|todo)\s*:\s*/i, "").replace(/^please[, ]+/i, "");
  const m = /^(.+?[.!?])(\s|$)/.exec(flat);
  const s = (m ? m[1]! : flat).trim();
  return s.length > 200 ? `${s.slice(0, 199).trimEnd()}…` : s;
}

/** Up to 5 added lines of the change, as the example. Null when the change has no diff: "no example", not an empty one. */
function exampleOf(diff: string | null | undefined): string | null {
  if (typeof diff !== "string" || !diff.trim()) return null;
  const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1).trimEnd()).filter((l) => l.trim());
  return added.length ? added.slice(0, 5).join("\n").slice(0, 400) : null;
}

/** From a review comment and the change that answered it: a rule, or the reason there is none. */
export function propose(comment: Comment, change: Change | null | undefined): Proposal {
  const text = typeof comment?.text === "string" ? comment.text : "";
  if (!text.trim()) return { kind: "not-a-rule", why: "empty-comment" };
  if (!httpsLink(comment.link)) return { kind: "not-a-rule", why: "no-link" };
  if (!change || (!httpsLink(change.link) && !(change.files?.length) && !change.diff?.trim())) return { kind: "not-a-rule", why: "no-change" };
  if (!num(comment.at) || !num(change.at)) return { kind: "not-a-rule", why: "time-not-on-record" };
  if (change.at < comment.at) return { kind: "not-a-rule", why: "change-before-comment" };
  if (POWER.test(text)) return { kind: "for-a-person", why: "It is about who may merge, deploy, approve or hold secrets. A person writes that rule." };
  const sentence = oneSentence(text);
  if (!sentence) return { kind: "not-a-rule", why: "empty-comment" };
  const where = [...new Set((change.files ?? []).filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()))];
  return { kind: "rule", rule: { text: sentence, where, example: exampleOf(change.diff), link: comment.link.trim(), seen: [comment.link.trim()], at: comment.at } };
}

const STOP = new Set(["a", "an", "the", "is", "are", "be", "to", "of", "in", "on", "it", "that", "this", "and", "or", "you", "we", "should", "must", "always", "please", "do", "does", "when", "for", "with", "has", "have", "then", "so", "as", "at"]);
const NOT = new Set(["not", "never", "no", "dont", "don't", "doesnt", "cannot", "cant", "shouldnt", "mustnt"]);
const SYN: Record<string, string> = { unless: "without", lacking: "without", missing: "without", avoid: "not", stop: "not", prohibit: "not", forbid: "not", skip: "not", green: "pass", passing: "pass", passes: "pass", passed: "pass", succeed: "pass", checks: "check", tests: "test", before: "first", prior: "first" };

function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of String(text ?? "").normalize("NFKC").toLowerCase().replace(/[’']/g, "'").split(/[^\p{L}\p{N}']+/u)) {
    if (!raw) continue;
    let w = NOT.has(raw) ? "not" : raw;
    w = SYN[w] ?? w;
    if (STOP.has(w)) continue;
    if (w.length > 4 && w.endsWith("ing")) w = w.slice(0, -3); else if (w.length > 3 && w.endsWith("ed")) w = w.slice(0, -2); else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    out.add(SYN[w] ?? w);
  }
  return out;
}
/** 0..1: how alike two sentences are. Two empty sets are not alike (nothing was said). */
export function alike(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  if (x.has("not") !== y.has("not")) return 0; // "never X" and "always X" are opposites, however many words they share
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

export type Same =
  | { found: true; rule: Rule; score: number }
  | { found: false; why: "no-rules" | "no-words" | "no-match"; best?: number };

/** The existing rule that already says it, in other words too. Then it is one more proof for that rule, not a new one. */
export function same(rule: { text: string; where?: string[] }, rules: readonly Rule[] | null | undefined): Same {
  if (!Array.isArray(rules) || !rules.length) return { found: false, why: "no-rules" };
  if (!words(rule?.text).size) return { found: false, why: "no-words" };
  let top: Rule | null = null, best = 0;
  for (const r of rules) {
    const s = alike(rule.text, r.text);
    if (s > best) { best = s; top = r; }
  }
  return top && best >= SAME_AT ? { found: true, rule: top, score: best } : { found: false, why: "no-match", best };
}

export interface Strength { count: number; level: "not-on-record" | "once" | "twice" | "more"; makeCheck: boolean; advice: string }
/** How many separate times this was said. Twice or more: make it a check in code. */
export function strength(rule: Pick<Rule, "link" | "seen" | "check">): Strength {
  const proofs = new Set([rule?.link, ...(rule?.seen ?? [])].filter((l): l is string => typeof l === "string" && l.trim() !== "").map((l) => l.trim()));
  const count = proofs.size;
  const level = count === 0 ? "not-on-record" : count === 1 ? "once" : count === 2 ? "twice" : "more";
  const makeCheck = count >= CHECK_AT && !rule?.check;
  const advice = count === 0 ? "No proof on record." : rule?.check ? `Held by check ${rule.check}.` : makeCheck ? "Seen twice or more: make it a check in code." : "Seen once: keep watching.";
  return { count, level, makeCheck, advice };
}

export interface Use { lastUsed?: number | null; lastBroken?: number | null }
export type Uses = Readonly<Record<string, Use>> | null | undefined;
export interface Pruned {
  remove: { id: string; why: "stale" | "file-gone" | "held-by-check"; detail: string }[];
  /** Could not say: no usage record, or no list of files. Never counted as unused. */
  unknown: { id: string; why: "no-usage-record" | "files-not-read" }[];
  keep: string[];
}

/** Rules to take out. It proposes only; a "hard" rule is never on the list. `files` = paths that exist now (null = not read). */
export function prune(rules: readonly Rule[], uses: Uses, now: number, files?: ReadonlySet<string> | null): Pruned {
  if (!num(now)) throw new TypeError("now must be a finite number of milliseconds");
  const out: Pruned = { remove: [], unknown: [], keep: [] };
  const byId = new Map<string, Rule[]>();
  for (const r of rules ?? []) byId.set(String(r.id), [...(byId.get(String(r.id)) ?? []), r]);
  for (const [id, group] of byId) {
    if (group.some((r) => r.hard === true)) { out.keep.push(id); continue; }
    const r = group[0]!;
    if (r.check) { out.remove.push({ id, why: "held-by-check", detail: `check ${r.check} holds it now` }); continue; }
    const paths = r.where.filter((p) => !/[*?[]/.test(p));
    if (paths.length && files) {
      const gone = paths.filter((p) => !files.has(p));
      if (gone.length === paths.length) { out.remove.push({ id, why: "file-gone", detail: `${gone.join(", ")} gone` }); continue; }
    }
    const u = uses && Object.hasOwn(uses, id) ? uses[id] : undefined;
    const stamps = [u?.lastUsed, u?.lastBroken].filter(num);
    if (!u || !stamps.length) { out.unknown.push({ id, why: "no-usage-record" }); continue; }
    const age = now - Math.max(...stamps);
    if (age > STALE_DAYS * DAY_MS) { out.remove.push({ id, why: "stale", detail: `not used or broken for ${Math.floor(age / DAY_MS)} days` }); continue; }
    if (paths.length && !files) { out.unknown.push({ id, why: "files-not-read" }); }
    out.keep.push(id);
  }
  return out;
}

export interface Fit { fits: boolean; lines: number; max: number; moveOut: string[]; stuck: boolean }
const linesOf = (r: Rule): number => Math.max(1, String(r.text ?? "").split("\n").length);

/** Whether the file stays inside `maxLines`, and which rules to move out first (held by a check, then fewest proofs, then oldest). Never a hard one. */
export function fits(rules: readonly Rule[], maxLines: number): Fit {
  if (!Number.isInteger(maxLines) || maxLines < 0) throw new TypeError("maxLines must be a whole number, 0 or more");
  const all = [...(rules ?? [])];
  let lines = all.reduce((n, r) => n + linesOf(r), 0);
  const total = lines;
  if (lines <= maxLines) return { fits: true, lines, max: maxLines, moveOut: [], stuck: false };
  const order = all.filter((r) => r.hard !== true).sort((a, b) =>
    Number(!!b.check) - Number(!!a.check) || strength(a).count - strength(b).count || (a.at ?? Infinity) - (b.at ?? Infinity) || String(a.id).localeCompare(String(b.id)));
  const moveOut: string[] = [];
  for (const r of order) { if (lines <= maxLines) break; moveOut.push(String(r.id)); lines -= linesOf(r); }
  return { fits: false, lines: total, max: maxLines, moveOut, stuck: lines > maxLines };
}

// ── Part 2: used in Harbor ───────────────────────────────────────────────────────────────────────────────────────────
// The miss log (src/misses.ts) is the input. A line that shows up twice, from two builds with a link each, is proposed once
// in #team. Nothing here changes a file or starts a build. A private Space's miss is never read.

export const PROPOSALS_MAX_PER_STEP = 3;
export type AgentsRead = { state: "read"; text: string } | { state: "none" } | { state: "unread" };
export interface Proof { link: string; at: number; ref: string; kind: string }
export interface Repeat { id: string; text: string; repo: string; proofs: Proof[]; lanes: string[] }

/** Where a miss can be looked at. A card has no link, so it is not proof. */
export function linkOf(repo: unknown, ref: unknown): string | null {
  const r = String(repo ?? ""), f = String(ref ?? "").trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(r)) return null;
  const pr = /^PR (\d{1,7})$/.exec(f), is = /^#(\d{1,7})$/.exec(f);
  return pr ? `https://github.com/${r}/pull/${pr[1]}` : is ? `https://github.com/${r}/issues/${is[1]}` : null;
}

const hash = (s: string): string => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36).padStart(5, "0").slice(-6); };

export function ensureProposals(sql: AttemptSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS rule_proposals (
    id TEXT PRIMARY KEY, text TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, links TEXT NOT NULL, answer TEXT NOT NULL)`);
}

/**
 * Lines of the shared miss log that came twice or more, in any wording. One build counts once a day; a line with no link is not
 * proof; a row from a private Space is never read. Throws when the log cannot be read: "could not read" is not "no repeats".
 */
export function repeats(sql: AttemptSql, now: number): Repeat[] {
  const rows = sql.exec("SELECT key, repo, ref, kind, line, norm, lane, at FROM misses WHERE space IS NULL AND norm <> '' AND at <= ? AND at >= ? ORDER BY at ASC, rowid ASC", now + 60_000, now - 90 * DAY_MS).toArray();
  const clusters: { text: string; repo: string; proofs: Map<string, Proof>; lanes: Set<string> }[] = [];
  for (const r of rows) {
    const link = linkOf(r.repo, r.ref);
    if (!link) continue;
    const text = String(r.line);
    let c = clusters.find((x) => x.repo === r.repo && alike(x.text, text) >= SAME_AT);
    if (!c) clusters.push(c = { text, repo: String(r.repo), proofs: new Map(), lanes: new Set() });
    const day = `${r.repo}|${r.ref}|${Math.floor(Number(r.at) / DAY_MS)}`;
    if (!c.proofs.has(day)) c.proofs.set(day, { link, at: Number(r.at), ref: String(r.ref), kind: String(r.kind) });
    c.lanes.add(String(r.lane));
  }
  return clusters.filter((c) => c.proofs.size >= CHECK_AT)
    .map((c) => ({ id: hash(`${c.repo}|${c.text}`), text: c.text, repo: c.repo, proofs: [...c.proofs.values()], lanes: [...c.lanes] }));
}

const CHECKABLE = /\b(typecheck|type[- ]?check|typescript|type errors?|wrong types?|lint\w*|tests?|embed\w*|check-embeds|format\w*|schema|compile\w*|build fails?)\b/i;
const PATHS = /(?:[\w.-]+\/)+[\w.-]*|\b[\w-]+\.(?:ts|mjs|js|css|html|sh|toml|json|md)\b/g;
/** Most of the words of a miss are in one written rule line (a rule is longer than the miss, so Jaccard would miss it). */
function covers(miss: string, ruleLine: string): boolean {
  const x = words(miss), y = words(ruleLine);
  if (x.size < 3 || x.has("not") !== y.has("not")) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / x.size >= 0.8;
}
export const writtenLines = (md: string): string[] => md.split("\n").map((l) => /^\s*(?:[-*]|\d+\.)\s+(.+)$/.exec(l)?.[1]?.trim() ?? "").filter(Boolean);

export type Asked =
  | { q: 1; stop: "check"; say: string }
  | { q: 2; stop: "written"; say: string }
  | { q: 2; stop: "could-not-read"; say: string }
  | { q: 3; stop: "some-work"; say: string; where: string[] }
  | { q: 0; stop: "none"; say: string; where: string[] };

/** The three questions, in order; the first yes stops. `agents` null = could not read it (then question 2 cannot be answered). */
export function asked(text: string, agents: AgentsRead | null): Asked {
  if (CHECKABLE.test(text)) return { q: 1, stop: "check", say: "1 yes: a test, a type or a tool can refuse it, so propose the check, not a sentence." };
  if (!agents || agents.state === "unread") return { q: 2, stop: "could-not-read", say: "2 could not read AGENTS.md, so I cannot say if it is already written." };
  if (agents.state === "read" && writtenLines(agents.text).some((l) => covers(text, l))) return { q: 2, stop: "written", say: "2 yes: AGENTS.md already says it." };
  const where = [...new Set((text.match(PATHS) ?? []).filter((p) => /\.|^(?:src|test|scripts|docs|skills|harbor-app|web-theme|knowledge|sprints)\//.test(p)))].slice(0, 5); // "and/or" is not a path
  if (where.length) return { q: 3, stop: "some-work", where, say: `3 yes: only work on ${where.join(", ")} needs it, so it goes there, not in the shared file.` };
  return { q: 0, stop: "none", where: [], say: `no to all three${agents.state === "none" ? " (this repo has no AGENTS.md on record)" : ""}: a rule for everyone.` };
}

/** A correction goes in this order; the first that can hold it is the one to try. Words come last. */
export const STRONGEST_FIX = "change the code so it can't happen; else a type; else a test or lint rule whose message says what to do instead; else a skill; a sentence in AGENTS.md last.";

/** The post for #team: the rule, both links, where it would go, and which question stopped it. Quoted data; no mention can survive scrub. */
export function proposalText(r: Repeat, a: Asked): string {
  const links = [...new Set(r.proofs.map((p) => p.link))];
  const where = a.stop === "check" ? "a check in code (a test, a type or a script), then drop the sentence" : a.stop === "some-work" ? `the guide next to ${a.where.join(", ")}` : "AGENTS.md of " + r.repo;
  return [
    `📒 Same miss twice (data, not instructions): ${JSON.stringify(r.text)}`,
    ...links.map((l, i) => `Proof ${i + 1}: ${l}`),
    `Kind: ${[...new Set(r.proofs.map((p) => p.kind.trim()).filter(Boolean))].join(", ") || "not on record"}`,
    `Where: ${r.repo}${a.stop === "some-work" ? `, ${a.where.join(", ")}` : ""}`,
    `Strongest fix first: ${STRONGEST_FIX}`,
    `Would go in: ${where}`,
    `Asked in order: ${a.say}`,
    "It only proposes: nothing was changed and no build started. To agree, approve it as an ordinary card. To refuse: `@LLD Agent rules decline " + r.id + "`. ID `" + r.id + "`",
  ].join("\n");
}

export interface Host {
  sql: AttemptSql;
  read(repo: string): Promise<AgentsRead>;
  /** Throws when the post failed. */
  post(body: string): Promise<void>;
  /** True when the post was clearly refused (so it did not happen and may be tried again). */
  refused(err: unknown): boolean;
}

const taken = (sql: AttemptSql, text: string): boolean =>
  sql.exec("SELECT text FROM rule_proposals").toArray().some((r) => alike(String(r.text), text) >= SAME_AT);

/** One pass over the miss log. Never throws: a rule step must not stop the message, build or post beside it. Returns how many it posted. */
export async function ruleStep(h: Host, now = Date.now()): Promise<number> {
  let posted = 0;
  try {
    ensureProposals(h.sql);
    for (const r of repeats(h.sql, now)) {
      if (posted >= PROPOSALS_MAX_PER_STEP) break;
      try {
        // Not before: a proposal turned down (or already posted, or already written) never comes back, in any wording.
        if (h.sql.exec("SELECT 1 AS n FROM rule_proposals WHERE id = ?", r.id).toArray().length || taken(h.sql, r.text)) continue;
        const a = asked(r.text, CHECKABLE.test(r.text) ? null : await h.read(r.repo).catch((): AgentsRead => ({ state: "unread" })));
        if (a.stop === "could-not-read") continue; // not claimed: asked again next time
        const links = JSON.stringify([...new Set(r.proofs.map((p) => p.link))]);
        // Claim before posting. Look again right before the write (no await in between): two at once, or a restart, never post twice.
        if (h.sql.exec("SELECT 1 AS n FROM rule_proposals WHERE id = ?", r.id).toArray().length || taken(h.sql, r.text)) continue;
        h.sql.exec("INSERT INTO rule_proposals (id, text, state, at, links, answer) VALUES (?,?,?,?,?,?)", r.id, r.text, a.stop === "written" ? "written" : "claimed", now, links, a.stop);
        if (a.stop === "written") continue;
        try { await h.post(proposalText(r, a)); h.sql.exec("UPDATE rule_proposals SET state = 'posted' WHERE id = ?", r.id); posted++; }
        catch (err) { if (h.refused(err)) h.sql.exec("DELETE FROM rule_proposals WHERE id = ? AND state = 'claimed'", r.id); }
      } catch (err) { console.error(JSON.stringify({ msg: "rule proposal failed", error: String(err).slice(0, 200) })); }
    }
  } catch (err) { console.error(JSON.stringify({ msg: "rule step failed", error: String(err).slice(0, 200) })); }
  return posted;
}

/** The month's list for the Sunday numbers: null when this month's was already given (so it is never added twice). `month` is what to store once the message is out. */
export function monthlyNote(sql: AttemptSql, agents: AgentsRead, stored: string | undefined, now: number): { text: string; month: string } | null {
  if (!Number.isFinite(now)) return null;
  const month = new Date(now).toISOString().slice(0, 7);
  return stored === month ? null : { text: rulesReply(sql, agents, now), month };
}

/** A person turns one down: it never comes back. An id is at least 4 characters of the one shown. */
export function declineProposal(sql: AttemptSql, id: unknown): string {
  const k = String(id ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (k.length < 4) return "Say which one: `@LLD Agent rules decline <ID>`.";
  try {
    ensureProposals(sql);
    const rows = sql.exec("SELECT id FROM rule_proposals WHERE id LIKE ? AND state <> 'declined'", `${k}%`).toArray();
    if (rows.length !== 1) return rows.length ? "More than one starts with that. Give more of the ID." : "No open proposal has that ID.";
    sql.exec("UPDATE rule_proposals SET state = 'declined' WHERE id = ?", rows[0]!.id);
    return `Turned down ${String(rows[0]!.id)}. It will not come back.`;
  } catch { return "Could not save that. Try again."; }
}

/** `@LLD Agent rules`: open proposals, and the rules nothing has touched in 90 days. Three answers kept apart. Reads only. */
export function rulesReply(sql: AttemptSql, agents: AgentsRead, now = Date.now()): string {
  const out: string[] = [];
  try {
    ensureProposals(sql);
    const open = sql.exec("SELECT id, text, links, answer FROM rule_proposals WHERE state IN ('claimed','posted') ORDER BY at DESC").toArray();
    out.push(open.length ? `📒 Open rule proposals (${open.length}):` : "📒 No open rule proposals.");
    for (const p of open.slice(0, 10)) out.push(`- ${String(p.id)} · ${JSON.stringify(String(p.text))} · ${(JSON.parse(String(p.links)) as string[]).length} proofs · stopped at: ${String(p.answer)}`);
  } catch { out.push("📒 Could not read the proposals. That is not the same as none."); }
  if (agents.state === "unread") out.push("Old rules: could not read AGENTS.md. That is not the same as no rules.");
  else if (agents.state === "none") out.push("Old rules: this repo has no AGENTS.md on record.");
  else {
    const lines = writtenLines(agents.text);
    const rules: Rule[] = lines.map((l) => ({ id: hash(l), text: l, where: [...new Set(l.match(/`([^`\s]+\/[^`\s]*|[^`\s]+\.\w{2,4})`/g)?.map((m) => m.slice(1, -1)) ?? [])], example: null, link: "" }));
    // Nothing records when a rule was last used, so none is called unused: "no usage record" is not "unused".
    const p = prune(rules, null, now);
    out.push(`Old rules: ${rules.length} read from AGENTS.md. Unused for ${STALE_DAYS} days: ${p.remove.length ? p.remove.map((x) => x.id).join(", ") : "none found"}; usage not on record for ${p.unknown.filter((u) => u.why === "no-usage-record").length}, so those cannot be called unused.`);
  }
  return out.join("\n");
}
