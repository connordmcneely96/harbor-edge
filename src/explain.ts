// Failure drill (runway 103, #301): explain one card from Harbor's own records.
//
// explain(sql, ref) reads what Harbor already stores for one card or repo#number: the write log and effects
// (src/outbox.ts), attempts (src/attempts.ts), the trace (src/trace.ts), the inbox (src/inbox.ts) and task flags
// (src/task-flags.ts). It gives at most eight plain lines, oldest first: when, what was tried, how it ended.
// "No answer" is never shown as "failed". What no record holds is "not on record". Only the short reason already
// stored is shown, never a message, a note or an error body. Pure code plus read-only SQL: no model, no table, no write.

import { trackerId, parseTrackerId } from "./sprints";
import { scrub } from "./attempts";
import { stepsText } from "./build-steps";

export interface ExplainSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }

export const LINES_MAX = 8;
export const NOT_ON_RECORD = "not on record";

interface Line { at: number; text: string; open?: string }
interface Card { id: string; tid: string; issue: number | null; repo: string | null; space: string | null; origin: string | null; private: boolean }

const read = (sql: ExplainSql, q: string, ...b: unknown[]): Array<Record<string, unknown>> => { try { return sql.exec(q, ...b).toArray(); } catch { return []; } };
const lc = (s: unknown) => String(s ?? "").toLowerCase();
const when = (at: number) => { const d = new Date(at); return Number.isFinite(at) && at > 0 && !Number.isNaN(d.getTime()) ? `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC` : "time not on record"; };
const plain = (s: unknown, max = 60) => scrub(s, max).replace(/\s+/g, " ").trim();

function cardOf(r: Record<string, unknown>): Card {
  const id = String(r.id);
  const origin = r.origin_space ? String(r.origin_space) : null;
  return { id, tid: trackerId(id), issue: r.issue == null ? null : Number(r.issue), repo: r.issue_repo ? lc(r.issue_repo) : r.target_repo ? lc(r.target_repo) : null, space: r.space_id ? String(r.space_id) : null, origin, private: !!origin };
}

/** Find the card or repo#number a ref names. */
export function resolveRef(sql: ExplainSql, ref: unknown, defaultRepo = ""): { card: Card | null; repo: string | null; issue: number | null } {
  const s = String(ref ?? "").replace(/`/g, "").trim();
  if (!s) return { card: null, repo: null, issue: null };
  const items = read(sql, "SELECT id, issue, issue_repo, target_repo, space_id, origin_space FROM items");
  const tid = parseTrackerId(s);
  if (tid) {
    const hits = items.filter((r) => trackerId(String(r.id)) === tid);
    if (hits.length === 1) { const c = cardOf(hits[0]!); return { card: c, repo: c.repo, issue: c.issue }; }
    return { card: null, repo: null, issue: null };
  }
  const exact = items.find((r) => String(r.id) === s);
  if (exact) { const c = cardOf(exact); return { card: c, repo: c.repo, issue: c.issue }; }
  const rn = s.match(/^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/);
  if (rn) {
    const repo = rn[1] ? lc(rn[1]) : null, n = Number(rn[2]);
    const hits = items.filter((r) => Number(r.issue) === n && (!repo || lc(r.issue_repo ?? r.target_repo) === repo));
    if (hits.length === 1) { const c = cardOf(hits[0]!); return { card: c, repo: c.repo ?? repo, issue: n }; }
    if (hits.length > 1) return { card: null, repo: null, issue: null };
    return { card: null, repo: repo ?? (defaultRepo ? lc(defaultRepo) : null), issue: n };
  }
  return { card: null, repo: null, issue: null };
}

const END: Record<string, string> = { confirmed: "worked", refused: "refused by GitHub", unknown: "no answer", submitted: "no answer yet" };

/** The explanation lines for one ref, as text. `space` is the Space the question was asked in (for a private card). */
export function explain(sql: ExplainSql, ref: unknown, opts: { space?: string | null; defaultRepo?: string; withSteps?: boolean } = {}): string {
  const text = explainLines(sql, ref, opts);
  if (!opts.withSteps || text.startsWith("Nothing found")) return text;
  return `${text}\n${stepsOf(sql, ref, opts)}`;
}

/** The steps block for a ref already past the privacy gate in explainLines (same checks, repeated: fail closed). */
function stepsOf(sql: ExplainSql, ref: unknown, opts: { space?: string | null; defaultRepo?: string }): string {
  try {
    const f = resolveRef(sql, ref, opts.defaultRepo ?? "");
    const priv = !!f.card?.private || (f.issue != null && read(sql, "SELECT 1 AS p FROM task_flags WHERE issue = ? AND private = 1", f.issue).length > 0);
    return stepsText(sql, { tid: f.card?.tid ?? null, itemId: f.card?.id ?? null, repo: f.repo, issue: f.issue, private: priv });
  } catch { return "Steps: could not read."; }
}

function explainLines(sql: ExplainSql, ref: unknown, opts: { space?: string | null; defaultRepo?: string }): string {
  const found = resolveRef(sql, ref, opts.defaultRepo ?? "");
  const missing = `Nothing found for that ID. ${NOT_ON_RECORD}.`;
  if (!found.card && found.issue == null) return missing;
  const card = found.card;
  // Fail closed: only the private Space the card came from may see it. A missing or unreadable Space is outside.
  let asked: unknown = null;
  try { asked = opts.space; } catch { return missing; }
  const inside = (origin: unknown) => typeof asked === "string" && asked.trim() !== "" && asked === String(origin);
  if (card?.private && !inside(card.origin)) return missing;
  // If the cards can't be read, their privacy is unknown. The same issue may also belong to a private sibling.
  let all: Array<Record<string, unknown>>;
  try { all = sql.exec("SELECT issue, issue_repo, target_repo, origin_space FROM items").toArray(); }
  catch {
    const exists = read(sql, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'items'").length > 0;
    if (exists || card) return missing;
    all = [];
  }
  if (found.issue != null) {
    for (const r of all) {
      if (!r.origin_space || Number(r.issue) !== found.issue) continue;
      const rr = lc(r.issue_repo ?? r.target_repo);
      if ((!found.repo || !rr || rr === found.repo) && !inside(r.origin_space)) return missing;
    }
    // A private flag with no card to name its Space: nothing identifies the owner.
    const flags = read(sql, "SELECT repo, private FROM task_flags WHERE issue = ? AND private = 1", found.issue);
    for (const f of flags) {
      if (found.repo && lc(f.repo) !== found.repo) continue;
      const owners = all.filter((r) => r.origin_space && Number(r.issue) === found.issue && (!found.repo || !lc(r.issue_repo ?? r.target_repo) || lc(r.issue_repo ?? r.target_repo) === found.repo));
      if (!owners.length || owners.some((r) => !inside(r.origin_space))) return missing;
    }
  }
  const lines: Line[] = [];
  const repo = found.repo, issue = found.issue;
  const keys = new Set<string>();
  if (card) { keys.add(`issue:${card.id}`); }
  const targets = new Set<string>();
  if (repo && issue) targets.add(`${repo}#${issue}`);

  // Trace: card posted, issue filed, PR opened, merged, closed, deploy.
  if (card) for (const t of read(sql, "SELECT stage, ref, at FROM trace_events WHERE tid = ?", card.tid)) {
    const stage = String(t.stage);
    const what = ({ card: "card posted", model: "model call", issue: "build issue filed", pr: "pull request opened", merged: "pull request merged", closed: "pull request closed", deploy: "deployed" } as Record<string, string>)[stage] ?? plain(stage, 30);
    lines.push({ at: Number(t.at), text: `${what}: done` });
    const m = lc(t.ref).match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
    if (m && stage === "issue") targets.add(`${m[1]}#${m[2]}`);
  }

  // The trace says when the build issue was filed. A filing whose answer was lost, and that the trace later shows filed,
  // turned out to have worked: promote() finds the issue already there and never updates the effect row.
  const filedAt = card ? read(sql, "SELECT MIN(at) AS at FROM trace_events WHERE tid = ? AND stage = 'issue'", card.tid)[0]?.at : null;

  // Effects: named writes (filing a build issue) and the plain write log.
  for (const e of read(sql, "SELECT key, kind, target, state, ref, tries, at FROM effects")) {
    const key = String(e.key), target = lc(e.target);
    const mine = (card && [...keys].some((k) => key === k || key.endsWith(`:${card.id}`))) || [...targets].some((t) => target === t);
    if (!mine) continue;
    const state = String(e.state), tries = Number(e.tries) || 1;
    const named = !key.startsWith("w:");
    const what = named ? plain(e.kind, 40) : `write to GitHub (${plain(e.kind, 40)})`;
    let end = END[state] ?? NOT_ON_RECORD;
    if (named && state === "confirmed" && tries > 1) end = `worked on try ${tries}; an earlier try had no answer`;
    const ref2 = named && e.ref ? ` (${plain(e.ref, 30)})` : "";
    const lost = state === "unknown" || state === "submitted";
    const laterFiled = named && lost && filedAt != null && Number(filedAt) >= Number(e.at);
    if (laterFiled) end = "no answer at first; later found filed, so it worked";
    const open = lost && !laterFiled ? `${what} has ${end}; still open` : state === "refused" ? `${what} was refused; still open` : undefined;
    lines.push({ at: Number(e.at), text: `${what}: ${end}${ref2}`, open });
  }

  // Attempts on the build issue.
  if (issue) for (const a of read(sql, "SELECT repo, agent, at, outcome, why FROM attempts WHERE issue = ?", issue)) {
    if (repo && lc(a.repo) !== repo) continue;
    const o = String(a.outcome);
    const end = o === "worked" ? "worked" : o === "failed" ? "failed" : o === "blocked" ? "blocked" : NOT_ON_RECORD;
    const why = plain(a.why, 80);
    lines.push({ at: Number(a.at), text: `try by ${plain(a.agent, 24) || NOT_ON_RECORD}: ${end}${why ? ` (${why})` : ""}`, open: o === "failed" || o === "blocked" ? `a try by ${plain(a.agent, 24)} ended ${end}` : undefined });
  }

  // Inbox: the train hand-off for this issue.
  if (issue) for (const r of read(sql, "SELECT kind, key, state, attempts, created_at, done_at FROM inbox")) {
    const key = lc(r.key);
    const m = key.match(/^train:([\w.-]+\/[\w.-]+)#(\d+)$/);
    if (!m || Number(m[2]) !== issue || (repo && m[1] !== repo)) continue;
    const state = String(r.state), n = Number(r.attempts) || 0;
    lines.push({ at: Number(r.created_at), text: "hand-off filed in the inbox: queued" });
    if (state === "done") lines.push({ at: Number(r.done_at) || Number(r.created_at), text: "hand-off posted: worked" });
    else if (state === "failed") lines.push({ at: Number(r.done_at) || Number(r.created_at), text: `hand-off post: failed after ${n} ${n === 1 ? "try" : "tries"}`, open: "the hand-off was filed but not posted; still open" });
    else lines.push({ at: Number(r.created_at), text: `hand-off post: not done yet${n ? ` (${n} ${n === 1 ? "try" : "tries"})` : ""}`, open: "the hand-off was filed but not posted yet; still open" });
  }

  // Task flags.
  if (issue) for (const f of read(sql, "SELECT repo, kind, raised_at, closed_at FROM task_flags WHERE issue = ?", issue)) {
    if (repo && lc(f.repo) !== repo) continue;
    const kind = plain(String(f.kind).replace(/_/g, " "), 30);
    lines.push({ at: Number(f.raised_at), text: `flag raised: ${kind}`, open: f.closed_at == null ? `the ${kind} flag is still open` : undefined });
    if (f.closed_at != null) lines.push({ at: Number(f.closed_at), text: `flag closed: ${kind}` });
  }

  const head = card ? card.tid : `${repo ?? ""}#${issue}`;
  if (!lines.length) return `${head}: ${NOT_ON_RECORD}. No records for this card.`;
  lines.sort((a, b) => a.at - b.at);
  const open = [...new Set(lines.map((l) => l.open).filter((x): x is string => !!x))];
  // A later "worked" on the same thing closes it.
  const stillOpen = open.filter((o) => !(o.includes("has no answer") && lines.some((l) => l.text.includes("worked on try"))));
  const tail = stillOpen.length ? `Still open: ${stillOpen.join("; ")}.` : "Still open: nothing on record.";
  const room = LINES_MAX - 2; // the head line and the "Still open" line
  const kept = lines.length > room ? lines.slice(lines.length - room) : lines;
  return [`${head}:`, ...kept.map((l) => `${when(l.at)} · ${l.text}`), tail].slice(0, LINES_MAX).join("\n");
}
