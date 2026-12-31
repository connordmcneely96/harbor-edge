// Runway 137, part 1: an issue becomes a pull request along fixed steps. The state machine (start, next, history) is
// pure: no network, no model, no clock (the caller passes `at`). State is plain JSON, so it survives a restart.
// Part 2 (bottom of the file): `stepsText` reads what Harbor already stores, read-only, and shows each step for
// `@LLD Agent explain`. It adds no table and writes nothing; it never throws.

import { parseStage } from "./stage-store";

export const STEPS = ["filed", "claimed", "building", "returned", "pull request open", "checks green", "approved", "merged"] as const;
export type Step = (typeof STEPS)[number] | "blocked" | "dropped";
export type Actor = { kind: "person" | "agent"; name: string };
export type BuildEvent = { id: string; type: string; at: number; actor: Actor; commit?: string };
export type Entry = { step: Step; at: number; by: Actor };
export type BuildState = {
  step: Step;
  /** Where "blocked" came from. */
  from?: Step;
  /** The commit the pull request is at now. */
  commit?: string;
  /** The commit an approval was given for. */
  approved?: string;
  log: Entry[];
  /** Event ids already applied, with their type. An array on purpose: any id is safe. */
  seen: [string, string][];
};
export type Next = { ok: true; state: BuildState; changed: boolean } | { ok: false; step: Step; reason: string };

const PERSON_ONLY = new Set(["approve", "merge"]);
// type -> the step it reaches. `commit` and the side exits are handled apart.
const GOES: Record<string, Step> = { claim: "claimed", build: "building", return: "returned", open_pr: "pull request open", checks_green: "checks green", approve: "approved", merge: "merged" };
const rank = (s: Step) => (STEPS as readonly string[]).indexOf(s);

export function start(at: number, actor: Actor): BuildState {
  return { step: "filed", log: [{ step: "filed", at, by: { ...actor } }], seen: [] };
}

export function history(state: BuildState): Entry[] {
  return state.log.map((e) => ({ step: e.step, at: e.at, by: { ...e.by } }));
}

const refuse = (s: BuildState, reason: string): Next => ({ ok: false, step: s.step, reason });
const same = (s: BuildState): Next => ({ ok: true, state: s, changed: false });

function move(s: BuildState, e: BuildEvent, step: Step, patch: Partial<BuildState> = {}): Next {
  const state: BuildState = { ...s, ...patch, step, log: [...s.log, { step, at: e.at, by: { ...e.actor } }], seen: [...s.seen, [e.id, e.type]] };
  if (step !== "blocked") delete state.from;
  return { ok: true, state, changed: true };
}

export function next(state: BuildState, event: BuildEvent): Next {
  const e = event as Partial<BuildEvent> | null;
  if (!e || typeof e !== "object") return refuse(state, "no event");
  if (typeof e.id !== "string" || !e.id) return refuse(state, "event has no id");
  if (typeof e.type !== "string") return refuse(state, "event has no type");
  if (typeof e.at !== "number" || !Number.isFinite(e.at) || e.at < 0) return refuse(state, "event time is not a usable number");
  const a = e.actor;
  if (!a || (a.kind !== "person" && a.kind !== "agent") || typeof a.name !== "string" || !a.name) return refuse(state, "event has no actor (person or agent, with a name)");
  if (e.commit !== undefined && (typeof e.commit !== "string" || !e.commit)) return refuse(state, "commit is empty or not text");
  const ev = e as BuildEvent;
  const known = ev.type in GOES && Object.hasOwn(GOES, ev.type);
  if (!known && !["commit", "block", "unblock", "drop"].includes(ev.type)) return refuse(state, `unknown event "${ev.type.slice(0, 40)}"`);
  // Who comes first: the text of an event never counts, only the actor's kind.
  if (PERSON_ONLY.has(ev.type) && a.kind !== "person") return refuse(state, `only a person can ${ev.type}; an agent cannot`);
  const prior = state.seen.find(([id]) => id === ev.id);
  if (prior) return prior[1] === ev.type ? same(state) : refuse(state, `id "${ev.id.slice(0, 40)}" was already used for "${prior[1]}"`);

  const at = state.step;
  if (at === "dropped") return refuse(state, "dropped: nothing moves it");
  if (ev.type === "drop") return at === "merged" ? refuse(state, "already merged; cannot drop") : move(state, ev, "dropped");
  if (ev.type === "block") return at === "blocked" ? same(state) : at === "merged" ? same(state) : move(state, ev, "blocked", { from: at });
  if (ev.type === "unblock") return at === "blocked" ? move(state, ev, state.from ?? "filed") : same(state);
  if (at === "blocked") return refuse(state, `blocked (was ${state.from}); unblock first`);

  if (ev.type === "commit") {
    if (!ev.commit) return refuse(state, "a commit event needs the commit");
    if (at === "merged" || rank(at) < rank("pull request open")) return refuse(state, `${at}: no open pull request to add a commit to`);
    if (ev.commit === state.commit) return same(state);
    // A new commit takes the approval away and goes back to checks.
    const gone = { ...state, commit: ev.commit };
    delete gone.approved;
    return move(gone, ev, "pull request open", { commit: ev.commit });
  }

  const to = GOES[ev.type]!;
  if (rank(to) <= rank(at)) return same(state); // late or repeated: never backward
  if (rank(to) > rank(at) + 1) return refuse(state, `on "${at}": "${STEPS[rank(to) - 1]}" is missing before "${to}"`);
  if (to === "pull request open") return ev.commit ? move(state, ev, to, { commit: ev.commit }) : refuse(state, `on "${at}": pull request needs its commit`);
  if (to === "checks green" || to === "approved") {
    if (!ev.commit) return refuse(state, `on "${at}": "${to}" needs the commit it is for`);
    if (ev.commit !== state.commit) return refuse(state, `on "${at}": "${to}" is for ${ev.commit.slice(0, 40)}, the pull request is at ${state.commit}`);
    return move(state, ev, to, to === "approved" ? { approved: ev.commit } : {});
  }
  if (to === "merged" && (!state.approved || state.approved !== state.commit)) return refuse(state, `on "${at}": no approval for the current commit`);
  return move(state, ev, to);
}

// ── Part 2: the steps of one build, from records Harbor already keeps ─────────────────────────────────────────────

export interface StepsSql { exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] } }
export interface StepsFor { tid: string | null; itemId: string | null; repo: string | null; issue: number | null; private: boolean }
export type Fact = { type: string; at?: number; name?: string; kind?: "person" | "agent"; commit?: string };
export const NOT_RECORDED = "not on record";
export const COULD_NOT_READ = "could not read";
export const APPROVAL_NOT_KEPT = "not kept: the person who merges approves";

const usableAt = (v: unknown): number | undefined => { const n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : v == null || v === "" ? NaN : Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };
const lcs = (v: unknown) => String(v ?? "").toLowerCase();
const short = (c: string) => c.replace(/[^\w.-]/g, "").slice(0, 7);
/** One safe word-line: no markup, mentions, line breaks, or secrets-looking runs; short. Empty means "no name". */
const clean = (v: unknown, max = 30) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/[\[\]<>`@*_~|\\]/g, "").replace(/\b[A-Za-z0-9+/_-]{32,}/g, "(hidden)").replace(/\s+/g, " ").trim().slice(0, max);
const when = (at: number | undefined) => { if (at === undefined) return "time not on record"; const d = new Date(at); return Number.isNaN(d.getTime()) ? "time not on record" : `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`; };

/** Read one table: `rows` null means it could not be read (not "empty"). A table that was never made is empty. */
function look(sql: StepsSql, table: string, q: string, ...b: unknown[]): Record<string, unknown>[] | null {
  try { return sql.exec(q, ...b).toArray(); } catch { /* fall through */ }
  try { return sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length ? null : []; } catch { return null; }
}

/** Replay facts through the part 1 rules. Gaps and refusals never drop a fact; they are kept as loose facts. */
export function replay(facts: Fact[], filed: { at?: number; name?: string } | null): { state: BuildState; shown: Map<Step, { at?: number; by?: Actor; note?: string }> } {
  const who = (f: { name?: string; kind?: "person" | "agent" }): Actor => ({ kind: f.kind === "person" ? "person" : "agent", name: clean(f.name) || NOT_RECORDED });
  let state = start(filed?.at ?? 0, who({ name: filed?.name, kind: "agent" }));
  const loose = new Map<Step, { at?: number; by?: Actor; note?: string }>();
  let i = 0;
  for (const f of facts) {
    const id = `${f.type}:${f.commit ?? ""}:${i++}`;
    const r = next(state, { id, type: f.type, at: f.at ?? 0, actor: who(f), ...(f.commit ? { commit: f.commit } : {}) });
    if (r.ok) { state = r.state; continue; }
    const step = GOES[f.type];
    if (step) loose.set(step, { at: f.at, by: who(f), note: f.type === "merge" && /approv/.test(r.reason) ? `no approval on record for ${f.commit ? "commit " + short(f.commit) : "this commit"}` : undefined });
  }
  const shown = new Map<Step, { at?: number; by?: Actor; note?: string }>();
  // Checks that ran before the pull request's latest commit are for an older commit: not shown as green.
  const lastOpen = state.log.map((e) => e.step).lastIndexOf("pull request open");
  state.log.forEach((e, i) => { if (e.step !== "filed" && !(e.step === "checks green" && i < lastOpen)) shown.set(e.step, { at: usableAt(e.at), by: e.by }); });
  for (const [k, v] of loose) if (!shown.has(k)) shown.set(k, v);
  // An approval a new commit took away: the log has it, the state does not.
  if (state.step !== "merged" && !state.approved && state.log.some((e) => e.step === "approved") && state.log.at(-1)!.step !== "approved") {
    const e = [...state.log].reverse().find((x) => x.step === "approved")!;
    shown.set("approved", { at: usableAt(e.at), by: e.by, note: `gone: a new commit${state.commit ? " (" + short(state.commit) + ")" : ""} came after it` });
  }
  if (state.step === "merged" && !state.approved) shown.set("merged", { ...(shown.get("merged") ?? {}), note: `no approval on record for ${state.commit ? "commit " + short(state.commit) : "this commit"}` });
  return { state, shown };
}

/** The steps of one build as text lines. Read-only; a failure inside is an answer ("could not read"), never a throw. */
export function stepsText(sql: StepsSql, a: StepsFor): string {
  try {
    const bad = new Set<string>();
    const get = (src: string, table: string, q: string, ...b: unknown[]) => { const r = look(sql, table, q, ...b); if (r === null) { bad.add(src); return []; } return r; };
    const repoOk = (r: Record<string, unknown>) => !a.repo || !r.repo || lcs(r.repo) === a.repo;
    const trace = (stage: string) => (a.tid ? usableAt(get("trace", "trace_events", "SELECT MIN(at) AS at FROM trace_events WHERE tid = ? AND stage = ?", a.tid, stage)[0]?.at) : undefined);
    const filedAt = trace("issue"), prAt = trace("pr"), mergedAt = trace("merged");
    const hub = a.issue == null ? [] : get("hub", "hub", "SELECT repo, state FROM hub WHERE issue = ?", a.issue).filter(repoOk);
    const tries = a.issue == null ? [] : get("attempts", "attempts", "SELECT repo, agent, at, outcome FROM attempts WHERE issue = ? ORDER BY at", a.issue).filter(repoOk);
    const pulls = a.itemId ? get("pulls", "pulls", "SELECT repo, pr, state, head, updated_at FROM pulls WHERE item_id = ? ORDER BY CASE state WHEN 'merged' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, updated_at DESC", a.itemId) : [];
    const pull = pulls.find((p) => p.state === "merged" || p.state === "open");
    const stg = pull ? get("stages", "pr_stages", "SELECT head_sha, stage_json, last_clean_at, updated_at FROM pr_stages WHERE repo = ? AND pr = ?", lcs(pull.repo), Number(pull.pr))[0] : undefined;
    let stage: ReturnType<typeof parseStage> = null;
    if (stg) stage = parseStage(stg.stage_json);

    const builder = clean(tries.find((t) => clean(t.agent) && lcs(t.agent) !== "unknown")?.agent, 24) || "Claude";
    const facts: Fact[] = [];
    if (hub.length) { facts.push({ type: "claim", name: builder, kind: "agent" }, { type: "build", name: builder, kind: "agent" }); }
    const done = tries.find((t) => t.outcome === "worked");
    if (done) facts.push({ type: "return", at: usableAt(done.at), name: clean(done.agent, 24), kind: "agent" });
    const head = clean(pull?.head, 64) || undefined;
    const checked = clean(stg?.head_sha, 64) || undefined;
    if (pull && head) {
      facts.push({ type: "open_pr", at: prAt, name: builder, kind: "agent", commit: checked ?? head });
      if (stage && (stage.kind === "ready" || stage.kind === "done") && checked) facts.push({ type: "checks_green", at: usableAt(stg!.last_clean_at), name: "checks", kind: "agent", commit: checked });
      if (checked && checked !== head) facts.push({ type: "commit", at: usableAt(pull.updated_at), name: builder, kind: "agent", commit: head });
      if (pull.state === "merged") facts.push({ type: "merge", at: mergedAt ?? usableAt(pull.updated_at), name: stage?.kind === "done" ? stage.mergedBy : undefined, kind: "person", commit: head });
    }
    const { state, shown } = replay(facts, filedAt !== undefined ? { at: filedAt, name: "Harbor" } : null);
    // A merge with no usable head is still a merge Harbor saw.
    if (pull?.state === "merged" && !shown.has("merged")) shown.set("merged", { at: mergedAt ?? usableAt(pull.updated_at), by: stage?.kind === "done" ? { kind: "person", name: clean(stage.mergedBy) || NOT_RECORDED } : undefined, note: "no approval on record for this commit" });

    const sources: Record<string, string[]> = { filed: ["trace"], claimed: ["hub"], building: ["hub"], returned: ["attempts"], "pull request open": ["pulls", "trace"], "checks green": ["pulls", "stages"], approved: [], merged: ["pulls", "stages", "trace"] };
    // Harbor stores no approval of a pull request: the person who merges gives it. So a missing one is not a fault of this merge.
    const m = shown.get("merged"); if (m?.note?.startsWith("no approval on record")) shown.set("merged", { ...m, note: undefined });
    const lines = STEPS.map((step) => {
      const s = step === "filed" ? (filedAt !== undefined ? { at: filedAt, by: { kind: "agent" as const, name: "Harbor" }, note: undefined } : undefined) : shown.get(step);
      if (!s && step === "approved") return `approved · ${APPROVAL_NOT_KEPT}`;
      if (!s) return `${step} · ${sources[step]!.some((x) => bad.has(x)) ? COULD_NOT_READ : NOT_RECORDED}`;
      const by = !s.by || s.by.name === NOT_RECORDED ? "who not on record" : a.private ? (s.by.kind === "person" ? "by a person" : "by an agent") : `by ${s.by.name}`;
      return `${step} · ${when(s.at)} · ${by}${s.note ? ` · ${s.note}` : ""}`;
    });
    const tail = state.step === "dropped" || state.step === "blocked" ? [`now: ${state.step}`] : [];
    return ["Steps:", ...lines, ...tail].join("\n");
  } catch {
    return `Steps: ${COULD_NOT_READ}.`;
  }
}
