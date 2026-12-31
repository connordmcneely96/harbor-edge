// The foreman hands out typed work (runway 23, part 1).
// Pure code: no network, no model, no clock. The caller passes the time in (milliseconds).
// Part 2 (the end of this file) connects it: plans are kept in SQL, jobs go out as normal mentions, hand-backs are read with handBack.
// Plain data in and out (JSON-safe), so a job list survives a restart as it is.

import type { AttemptSql } from "./attempts";

export const KINDS = ["scout", "spec", "build", "check", "report"] as const;
export type Kind = (typeof KINDS)[number];
export type JobState = "queued" | "running" | "done" | "person";

export interface Job {
  id: string;
  kind: Kind;
  /** What the job needs in. Fields that come from earlier jobs are filled by `start`. */
  input: Record<string, unknown>;
  /** Ids of jobs that must be done first. */
  needs: string[];
  /** The engine it was handed to. Absent = nobody can take it. */
  assignee?: string;
  /** Engines that must never do this job (a check never goes to its builder). */
  avoid: string[];
  state: JobState;
  /** Times it was sent back. */
  tries: number;
  /** Keys of failed results already counted, so one that comes twice counts once. */
  seen: string[];
  startedAt?: number;
  leaseMs: number;
  doneAt?: number;
  result?: Record<string, unknown>;
  /** Why a person has it. */
  why?: string;
}

export interface Plan { id: string; jobs: Job[] }
export type PlanResult = { ok: true; plan: Plan } | { ok: false; refused: string };

/** Fields each kind needs in, and must give back. */
export const SPEC: Record<Kind, { in: string[]; out: string[] }> = {
  scout: { in: ["topic"], out: ["findings", "source"] },
  spec: { in: ["goal", "findings"], out: ["spec", "source"] },
  build: { in: ["spec"], out: ["patch", "source", "proof"] },
  check: { in: ["patch", "spec"], out: ["verdict", "source", "proof", "by"] },
  report: { in: ["summary"], out: ["text", "source"] },
};

export const DEFAULT_ENGINES: Record<Kind, string[]> = {
  scout: ["gemini"], spec: ["claude"], build: ["grok"], check: ["claude"], report: ["claude"],
};
export const MAX_SEND_BACKS = 2;
export const DEFAULT_LEASE_MS = 15 * 60_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";
const isKind = (v: unknown): v is Kind => typeof v === "string" && (KINDS as readonly string[]).includes(v);
/** The same engine however it is written: "Grok " and "grok" are one, or the builder could check its own work under a capital letter. */
const engine = (s: unknown): string => String(s ?? "").normalize("NFKC").replace(/\p{C}/gu, "").trim().toLowerCase();
const among = (list: readonly string[], name: unknown): boolean => list.some((x) => engine(x) === engine(name));
/** A name safe to put on one line. */
const shown = (s: unknown): string => {
  const t = String(s).replace(/[\p{C}\p{Z}]+/gu, " ").trim();
  const cut = Array.from(t);
  return cut.length === 0 ? "(blank)" : cut.length > 32 ? cut.slice(0, 31).join("") + "…" : t;
};

/** Every missing or wrong field of a job, named. [] = fine. A job that can't be read says so. */
export function jobProblem(job: unknown): string[] {
  if (!isObj(job)) return ["job: could not read (not an object)"];
  const p: string[] = [];
  if (!text(job.id)) p.push("id: missing");
  if (!isKind(job.kind)) p.push(`kind: ${job.kind === undefined ? "missing" : "unknown"}`);
  if (!Array.isArray(job.needs) || !job.needs.every((n) => text(n))) p.push("needs: must be a list of job ids");
  if (!Array.isArray(job.avoid) || !job.avoid.every((n) => typeof n === "string")) p.push("avoid: must be a list of engines");
  if (!["queued", "running", "done", "person"].includes(job.state as string)) p.push("state: missing or unknown");
  if (!Number.isInteger(job.tries) || (job.tries as number) < 0) p.push("tries: must be a whole number, 0 or more");
  if (!Array.isArray(job.seen)) p.push("seen: must be a list");
  if (typeof job.leaseMs !== "number" || !(job.leaseMs > 0) || !Number.isFinite(job.leaseMs)) p.push("leaseMs: must be a number above 0");
  if (job.assignee !== undefined && !text(job.assignee)) p.push("assignee: blank");
  if (!isObj(job.input)) p.push("input: missing");
  else if (isKind(job.kind) && (job.state === "running" || job.state === "done")) {
    for (const f of SPEC[job.kind].in) if (!text(job.input[f])) p.push(`input.${f}: missing`);
  }
  if (job.state === "running" && typeof job.startedAt !== "number") p.push("startedAt: missing for a running job");
  if (job.state === "person" && !text(job.why)) p.push("why: a person's job must say why");
  return p;
}

/** What is missing from a result. [] = it can be accepted. */
export function resultProblem(kind: Kind, result: unknown): string[] {
  if (!isObj(result)) return ["result: not given or could not be read"];
  const p: string[] = [];
  for (const f of SPEC[kind].out) if (!text(result[f])) p.push(`${f}: missing`);
  if (kind === "check" && text(result.verdict) && result.verdict !== "pass" && result.verdict !== "fail") p.push("verdict: must be pass or fail");
  return p;
}

/** Why a plan can't be used. [] = fine. Circles, unknown or duplicate ids, a check not after a build. */
export function planProblem(plan: unknown): string[] {
  if (!isObj(plan) || !Array.isArray(plan.jobs)) return ["plan: could not read"];
  const jobs = plan.jobs as unknown[];
  const p: string[] = [];
  const byId = new Map<string, Job>();
  for (const [i, j] of jobs.entries()) {
    const jp = jobProblem(j);
    if (jp.length) { p.push(`job ${i}: ${jp.join("; ")}`); continue; }
    const job = j as Job;
    if (byId.has(job.id)) p.push(`${shown(job.id)}: duplicate id`);
    else byId.set(job.id, job);
  }
  if (p.length) return p;
  for (const job of byId.values()) {
    for (const n of job.needs) {
      if (n === job.id) p.push(`${shown(job.id)}: waits for itself`);
      else if (!byId.has(n)) p.push(`${shown(job.id)}: waits for ${shown(n)}, which is not in the plan`);
    }
  }
  if (p.length) return p;
  // Circle: follow needs from every job; meeting a job already on the path is a circle.
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, path: string[]): string[] | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...path.slice(path.indexOf(id)), id];
    state.set(id, 1);
    for (const n of byId.get(id)!.needs) { const c = visit(n, [...path, id]); if (c) return c; }
    state.set(id, 2);
    return null;
  };
  for (const id of byId.keys()) {
    const c = visit(id, []);
    if (c) { p.push(`circle: ${c.map(shown).join(" → ")}`); break; }
  }
  if (p.length) return p;
  for (const job of byId.values()) {
    if (job.kind !== "check") continue;
    const up = builders(byId, job);
    if (up.length === 0) p.push(`${shown(job.id)}: a check must come after a build`);
    else if (job.assignee && up.some((b) => engine(b.assignee) === engine(job.assignee))) p.push(`${shown(job.id)}: the checker is the builder`);
  }
  return p;
}

/** Every build a job waits for, directly or through others. Assumes no circle. */
function builders(byId: Map<string, Job>, job: Job): Job[] {
  const out: Job[] = [], seen = new Set<string>(), todo = [...job.needs];
  while (todo.length) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const j = byId.get(id);
    if (!j) continue;
    if (j.kind === "build") out.push(j);
    todo.push(...j.needs);
  }
  return out;
}

/** One request becomes jobs in order: scout, spec, build, check, report. */
export function plan(request: unknown): PlanResult {
  if (!isObj(request)) return { ok: false, refused: "request: could not read (not an object)" };
  const rid = request.id;
  if (typeof rid !== "string" || rid.trim() === "" || /[\p{C}]/u.test(rid)) return { ok: false, refused: "request.id: missing, blank or has control characters" };
  if (!text(request.goal)) return { ok: false, refused: "request.goal: missing or blank" };
  const engines: Record<Kind, string[]> = { ...DEFAULT_ENGINES };
  if (request.engines !== undefined) {
    if (!isObj(request.engines)) return { ok: false, refused: "request.engines: must be an object of lists" };
    for (const [k, v] of Object.entries(request.engines)) {
      if (!isKind(k)) return { ok: false, refused: `request.engines.${shown(k)}: unknown kind` };
      if (!Array.isArray(v) || !v.every(text)) return { ok: false, refused: `request.engines.${k}: must be a list of names` };
      engines[k] = v as string[];
    }
  }
  const leaseMs = request.leaseMs === undefined ? DEFAULT_LEASE_MS : request.leaseMs;
  if (typeof leaseMs !== "number" || !(leaseMs > 0) || !Number.isFinite(leaseMs)) return { ok: false, refused: "request.leaseMs: must be a number above 0" };
  const goal = (request.goal as string).trim();
  const id = (k: Kind) => `${rid}:${k}`;
  const mk = (kind: Kind, needs: Kind[], input: Record<string, unknown>): Job => ({
    id: id(kind), kind, input, needs: needs.map(id), avoid: [], state: "queued", tries: 0, seen: [], leaseMs,
  });
  const jobs = [
    mk("scout", [], { topic: goal }), mk("spec", ["scout"], { goal }), mk("build", ["spec"], {}),
    mk("check", ["build"], {}), mk("report", ["check"], {}),
  ];
  const by = Object.fromEntries(jobs.map((j) => [j.kind, j])) as Record<Kind, Job>;
  for (const j of jobs) {
    if (j.kind === "check") continue;
    const pick = engines[j.kind][0];
    if (pick) j.assignee = pick; else { j.state = "person"; j.why = `no engine for ${j.kind}`; }
  }
  // Checking never goes to the builder.
  by.check.avoid = by.build.assignee ? [by.build.assignee] : [];
  const checker = engines.check.find((e) => !among(by.check.avoid, e));
  if (checker) by.check.assignee = checker;
  else { by.check.state = "person"; by.check.why = engines.check.length ? "the only checker is the builder" : "no engine for check"; }
  const out: Plan = { id: rid, jobs };
  const bad = planProblem(out);
  return bad.length ? { ok: false, refused: bad.join("; ") } : { ok: true, plan: out };
}

/** Hand a job out: its needs must be done; fills its input from their results. */
export function start(p: Plan, id: string, now: number): { ok: true; plan: Plan } | { ok: false; why: string } {
  const bad = planProblem(p);
  if (bad.length) return { ok: false, why: `plan refused: ${bad.join("; ")}` };
  if (!Number.isFinite(now)) return { ok: false, why: "now: not a time" };
  const job = p.jobs.find((j) => j.id === id);
  if (!job) return { ok: false, why: `${shown(id)}: not in the plan` };
  if (job.state !== "queued") return { ok: false, why: `${shown(id)}: is ${job.state}, not queued` };
  const need = p.jobs.filter((j) => job.needs.includes(j.id));
  const open = need.filter((j) => j.state !== "done");
  if (open.length) return { ok: false, why: `${shown(id)}: waits for ${open.map((j) => shown(j.id)).join(", ")}` };
  const res = (k: Kind) => need.find((j) => j.kind === k)?.result ?? {};
  const input = { ...job.input };
  if (job.kind === "spec") input.findings = res("scout").findings;
  if (job.kind === "build") input.spec = res("spec").spec;
  if (job.kind === "check") { input.patch = res("build").patch; input.spec = p.jobs.find((j) => j.kind === "spec")?.result?.spec; }
  if (job.kind === "report") input.summary = `check ${String(res("check").verdict)}: ${String(res("check").proof)}`;
  const started: Job = { ...job, input, state: "running", startedAt: now };
  const missing = SPEC[job.kind].in.filter((f) => !text(input[f]));
  if (missing.length) return { ok: false, why: `${shown(id)}: input missing ${missing.join(", ")}` };
  return { ok: true, plan: { ...p, jobs: p.jobs.map((j) => (j === job ? started : j)) } };
}

export type Verdict = "accepted" | "sent-back" | "person" | "ignored";
export interface HandBack { job: Job; verdict: Verdict; missing: string[]; why?: string }

/** Stable text for a result, so the same one twice is recognised. `rid` wins when given. null = can't tell. */
function keyOf(result: unknown): string | null {
  if (!isObj(result)) return null;
  if (text(result.rid)) return `rid:${result.rid}`;
  try {
    const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort)
      : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
    return `body:${JSON.stringify(sort(result))}`;
  } catch { return null; }
}

/** Accept a result, or send it back with what is missing. Third failure goes to a person. */
export function handBack(job: Job, result: unknown, now: number = NaN): HandBack {
  const same = (why: string): HandBack => ({ job, verdict: "ignored", missing: [], why });
  if (job.state === "done") return same("already done");
  if (job.state === "person") return same("a person has it");
  if (job.state === "queued") return same("not handed out yet");
  const key = keyOf(result);
  if (key !== null && job.seen.includes(key)) return same("this result already came");
  const missing = resultProblem(job.kind, result);
  if (missing.length === 0) {
    const r = result as Record<string, unknown>;
    if (job.kind === "check" && among(job.avoid, r.by)) {
      return { job: { ...job, state: "person", why: "the checker is the builder", seen: key ? [...job.seen, key] : job.seen }, verdict: "person", missing: ["by: the checker is the builder"] };
    }
    const done: Job = { ...job, state: "done", result: r, seen: key ? [...job.seen, key] : job.seen };
    if (Number.isFinite(now)) done.doneAt = now;
    return { job: done, verdict: "accepted", missing: [] };
  }
  const tries = job.tries + 1;
  const seen = key ? [...job.seen, key] : job.seen;
  if (tries > MAX_SEND_BACKS) {
    return { job: { ...job, tries, seen, state: "person", why: `failed ${tries} times: ${missing.join("; ")}` }, verdict: "person", missing };
  }
  const back: Job = { ...job, tries, seen };
  if (Number.isFinite(now)) back.startedAt = now; // a fresh lease for the retry
  return { job: back, verdict: "sent-back", missing };
}

/** Put a result into the plan. Same rules as handBack; an unknown job id changes nothing. */
export function applyResult(p: Plan, id: string, result: unknown, now: number = NaN): { plan: Plan; verdict: Verdict | "unknown-job"; missing: string[]; why?: string } {
  const job = p.jobs.find((j) => j.id === id);
  if (!job) return { plan: p, verdict: "unknown-job", missing: [], why: `${shown(id)}: not in the plan` };
  const r = handBack(job, result, now);
  return { plan: r.job === job ? p : { ...p, jobs: p.jobs.map((j) => (j === job ? r.job : j)) }, verdict: r.verdict, missing: r.missing, why: r.why };
}

/** Running too long is lost, never done. Strictly past the lease; a clock behind the start is "unknown". */
export function liveState(job: Job, now: number): JobState | "lost" | "unknown" {
  if (job.state !== "running") return job.state;
  if (!Number.isFinite(now) || typeof job.startedAt !== "number" || !Number.isFinite(job.startedAt)) return "unknown";
  const age = now - job.startedAt;
  if (age < 0) return "unknown";
  return age > job.leaseMs ? "lost" : "running";
}

/** What runs, what waits and for what, what is a person's, what is lost, what is done. At most eight lines. */
export function stateOf(p: unknown, now: number): string {
  const bad = planProblem(p);
  if (bad.length) return [`plan refused: ${bad.join("; ")}`].map((l) => (l.length > 200 ? l.slice(0, 199) + "…" : l)).join("\n");
  const jobs = (p as Plan).jobs;
  if (jobs.length === 0) return "no jobs in the plan";
  const live = new Map(jobs.map((j) => [j.id, liveState(j, now)]));
  const group = (f: (j: Job, s: ReturnType<typeof liveState>) => string | null): string => {
    const items = jobs.map((j) => f(j, live.get(j.id)!)).filter((x): x is string => x !== null);
    if (items.length === 0) return "none";
    let out = "";
    for (const [i, it] of items.entries()) {
      const next = out ? `${out}; ${it}` : it;
      if (next.length > 160 && out) return `${out}; +${items.length - i} more`;
      out = next;
    }
    return out;
  };
  const count = (s: string) => jobs.filter((j) => live.get(j.id) === s).length;
  const lines = [
    `${jobs.length} jobs: ${count("done")} done, ${count("running")} running, ${count("queued")} waiting, ${count("person")} a person's, ${count("lost")} lost`,
    `running: ${group((j, s) => (s === "running" ? `${shown(j.id)} (${shown(j.assignee ?? "?")})` : null))}`,
    `waiting: ${group((j, s) => {
      if (s !== "queued") return null;
      const open = j.needs.filter((n) => live.get(n) !== "done");
      return open.length ? `${shown(j.id)} for ${open.map((n) => `${shown(n)}${live.get(n) === "lost" ? " (lost)" : ""}`).join(", ")}` : `${shown(j.id)} ready to hand out`;
    })}`,
    `person's: ${group((j, s) => (s === "person" ? `${shown(j.id)} (${shown(j.why ?? "?")})` : null))}`,
    `lost: ${group((j, s) => (s === "lost" ? shown(j.id) : null))}`,
    `done: ${group((j, s) => (s === "done" ? shown(j.id) : null))}`,
  ];
  if (count("unknown")) lines.push(`could not tell: ${group((j, s) => (s === "unknown" ? shown(j.id) : null))}`);
  return lines.join("\n");
}

// ── Part 2: plans kept in SQL, jobs posted as normal mentions, hand-backs read from the thread ─────────────────────────
// Plain SQL on the Durable Object's SQLite (so tests run it on node:sqlite). Every read-change-write below has no await
// between its read and its write, so two events at once can't both win. No model. Nothing here approves, merges or deploys.

export const MAX_OPEN_PLANS = 3;
export const REQUEST_MAX = 1000;
const FIELD_MAX = 4000;
const CLAIM_MS = 2 * 60_000;

export interface ForemanHost {
  sql: AttemptSql;
  paused(): Promise<boolean>;
  isPrivate(spaceId: string): Promise<boolean>;
  /** Agent members in the room, never Harbor itself. null = could not read. */
  agents(): Promise<{ id: string; name: string }[] | null>;
  /** Is this thread's loop stopped? null = could not read. */
  loopStopped(spaceId: string, rootId: string): Promise<boolean | null>;
  /** The thread's messages. null = could not read. */
  thread(spaceId: string, rootId: string): Promise<{ id: string; authorId: string; offset: number; body: string }[] | null>;
  /** Post a normal message in the thread; the new message's id, or null when it was not posted. */
  post(spaceId: string, rootId: string, body: string): Promise<string | null>;
}
export type ForemanOp = { op: "plan"; request: string } | { op: "start" | "stop"; id: string } | { op: "plans" };
export type PlanLabel = "proposed" | "accepted" | "needs review" | "old";
type Row = Record<string, unknown>;

export function ensureForeman(sql: AttemptSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS foreman_plans (
    id TEXT PRIMARY KEY, space_id TEXT NOT NULL, root_id TEXT NOT NULL, owner TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL, plan TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT -1,
    sent TEXT NOT NULL DEFAULT '', sent_ok TEXT NOT NULL DEFAULT '', sent_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
}
const rows = (h: ForemanHost, q: string, ...b: unknown[]): Row[] => h.sql.exec(q, ...b).toArray();
const byId = (h: ForemanHost, id: string): Row | null => rows(h, "SELECT * FROM foreman_plans WHERE id = ?", id.toLowerCase())[0] ?? null;
const open = (h: ForemanHost): Row[] => rows(h, "SELECT * FROM foreman_plans WHERE status != 'closed' ORDER BY created_at");
const save = (h: ForemanHost, id: string, p: Plan, now: number, cursor: number | null = null): void => {
  h.sql.exec("UPDATE foreman_plans SET plan = ?, updated_at = ?, cursor = COALESCE(?, cursor) WHERE id = ?", JSON.stringify(p), now, cursor, id);
};
/** The plan of a row, or why it can't be read. A plan that can't be read starts nothing. */
function readPlan(row: Row | null): { plan: Plan } | { bad: string } {
  if (!row) return { bad: "plan: not on record" };
  try {
    const p = JSON.parse(String(row.plan));
    const bad = planProblem(p);
    return bad.length ? { bad: bad.join("; ") } : { plan: p as Plan };
  } catch { return { bad: "plan: could not read" }; }
}
/** Decisions show as proposed, accepted, needs review or old. */
export function labelOf(status: string, p: Plan | null): PlanLabel {
  if (status === "closed") return "old";
  if (p?.jobs.some((j) => j.state === "person")) return "needs review";
  return status === "proposed" ? "proposed" : "accepted";
}
const idOf = (s: string): string => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.codePointAt(0)!, 16777619) >>> 0;
  return h.toString(36).padStart(6, "0").slice(-6);
};
/** The seat in the room for an engine: one member, none, or many. "Grok Bot" answers to "grok". */
export function seat(agents: { id: string; name: string }[], assignee: string): { id: string; name: string } | "none" | "many" {
  const want = engine(assignee);
  const hits = want === "" ? [] : agents.filter((a) => engine(a.name).includes(want));
  return hits.length === 1 ? hits[0]! : hits.length ? "many" : "none";
}
/** A plan with a person's job stays open until it is stopped, and only three may be open. */
const overTo = (id: string): string => `The plan waits. When it is settled, say \`@LLD Agent stop plan ${id}\`.`;
const PROPOSED_KEEP_MS = 7 * 86_400_000;
const plain = (s: string): string => s.replace(/[\[\]()\p{C}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40) || "agent";
/** Words from outside never mention or wake anyone, and never close the code block they sit in. */
const quiet = (v: unknown, max = FIELD_MAX): string => {
  const c = Array.from(String(v ?? ""));
  const t = c.length > max ? c.slice(0, max).join("") + " …(cut)" : c.join("");
  return t.replace(/@/g, "@​").replace(/#member:/gi, "#​member:").replace(/`{3,}/g, "'''").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ");
};
const WHAT: Record<Kind, string> = {
  scout: "Find out what is needed. Read the sources and say what you found.",
  spec: "Write a short spec from the findings: what to build and how to tell it works.",
  build: "Build what the spec says and give back the patch (a pull request link or a diff). You may not check your own work.",
  check: "Check the patch against the spec. Answer pass or fail, with proof you ran. Never check your own work.",
  report: "Say in plain words what was done and where to look.",
};
const MARK = (j: Job): string => `\`${j.id}\` · try ${j.tries + 1}`;
/** The message that hands a job out. A fresh agent can start from it alone. */
export function jobText(p: Plan, job: Job, who: { id: string; name: string }): string {
  const n = p.jobs.findIndex((j) => j.id === job.id) + 1;
  const ins = Object.entries(job.input).map(([k, v]) => `**${k}:**\n${quiet(v)}`).join("\n\n");
  const ex = JSON.stringify({ job: job.id, ...Object.fromEntries(SPEC[job.kind].out.map((f) => [f, "…"])) });
  return [
    `[@${plain(who.name)}](#member:${who.id}) 🧭 Foreman job ${MARK(job)} (step ${n} of ${p.jobs.length}, plan \`${p.id}\`, ${job.kind})`,
    job.tries > 0 && job.why ? `Your last answer was sent back. Missing: ${quiet(job.why, 400)}. Send the whole answer again.` : "",
    WHAT[job.kind], ins ? `\n${ins}` : "",
    `\nAnswer in ONE reply in this thread with this block, every field filled in${job.kind === "check" ? " (verdict is pass or fail)" : ""}:`,
    "```json\n" + ex + "\n```",
  ].filter((l) => l !== "").join("\n");
}

/** The jobs in order, who gets each, and what each must give back. */
function render(p: Plan, label: PlanLabel): string {
  const lines = p.jobs.map((j, i) => `${i + 1}. **${j.kind}** → ${j.state === "person" ? `a person (${quiet(j.why, 80)})` : quiet(j.assignee, 40)}; gives back ${SPEC[j.kind].out.join(", ")}${j.kind === "check" ? "; never the builder" : ""}`);
  return `🧭 Plan \`${p.id}\` (${label})\n${lines.join("\n")}`;
}
const stand = (p: Plan | null): string => {
  if (!p) return "could not read";
  const j = p.jobs.find((x) => x.state === "running") ?? p.jobs.find((x) => x.state === "person") ?? p.jobs.find((x) => x.state === "queued");
  return j ? `${j.kind} (${j.state === "person" ? "a person's" : j.state === "queued" ? "next" : `with ${quiet(j.assignee, 24)}`})` : "all jobs done";
};

/** plan: … / start plan <id> / stop plan <id> / plans. Every answer keeps "could not read", "not on record" and "none" apart. */
export async function runForeman(h: ForemanHost, cmd: ForemanOp, at: { spaceId: string; rootId: string }, who: { id: string; name: string; agent: boolean }, now: number): Promise<string> {
  ensureForeman(h.sql);
  if (cmd.op === "plans") {
    const priv = await h.isPrivate(at.spaceId).catch(() => null);
    if (priv === null) return "Could not tell whether this Space is private, so no plans are listed. That is not the same as none.";
    const mine = open(h).filter((r) => !Number(r.private) || r.space_id === at.spaceId);
    if (!mine.length) return "No open plans.";
    return "🧭 Open plans\n" + mine.map((r) => { const rp = readPlan(r), p = "plan" in rp ? rp.plan : null; return `- \`${r.id}\` ${labelOf(String(r.status), p)}: stands on ${stand(p)}`; }).join("\n");
  }
  if (cmd.op === "plan") {
    const request = cmd.request.replace(/[\p{C}]/gu, " ").replace(/\s+/g, " ").trim();
    if (!request) return "Say what the plan is for: `@LLD Agent plan: <request>`. Nothing was made.";
    if (Array.from(request).length > REQUEST_MAX) return `That request is longer than ${REQUEST_MAX} characters. Nothing was made.`;
    const priv = await h.isPrivate(at.spaceId).catch(() => null);
    if (priv === null) return "Could not tell whether this Space is private, so no plan was made.";
    const id = idOf(`${at.spaceId}|${at.rootId}|${request}|${now}`);
    const made = plan({ id, goal: request });
    if (!made.ok) return `This plan can't be used (${made.refused}). Nothing was made or started.`;
    const live = open(h); // no await from here to the insert
    const here = live.find((r) => r.space_id === at.spaceId && r.root_id === at.rootId);
    if (here) return `This thread already has plan \`${here.id}\`. One plan at a time in a thread: \`@LLD Agent stop plan ${here.id}\` first.`;
    if (live.length >= MAX_OPEN_PLANS) return `${live.length} plans are open, the most there can be. Stop one first.`;
    h.sql.exec("INSERT INTO foreman_plans (id, space_id, root_id, owner, private, status, plan, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?, ?)", id, at.spaceId, at.rootId, who.id, priv ? 1 : 0, JSON.stringify(made.plan), now, now);
    return `${render(made.plan, "proposed")}\nNothing starts until a person says \`@LLD Agent start plan ${id}\`.`;
  }
  const row = byId(h, cmd.id);
  if (!row) return `Plan \`${quiet(cmd.id, 20)}\` is not on record.`;
  if (row.space_id !== at.spaceId || row.root_id !== at.rootId) return `Plan \`${row.id}\` belongs to another thread. Say it there.`;
  if (cmd.op === "stop") {
    if (row.status === "closed") return `Plan \`${row.id}\` is already old.`;
    h.sql.exec("UPDATE foreman_plans SET status = 'closed', updated_at = ? WHERE id = ?", now, row.id);
    return `Plan \`${row.id}\` stopped. A late answer to any of its jobs changes nothing.`;
  }
  if (who.agent) return "⏸ Only a person can start a plan. It is still waiting.";
  const rp = readPlan(row);
  if ("bad" in rp) return `Plan \`${row.id}\` can't be read (${quiet(rp.bad, 160)}). Nothing was started.`;
  if (row.status === "closed") return `Plan \`${row.id}\` is old. Make a new one.`;
  if (await h.paused()) return "Harbor is paused. No job starts until it is resumed.";
  const was = String(byId(h, String(row.id))?.status);
  h.sql.exec("UPDATE foreman_plans SET status = 'running', updated_at = ? WHERE id = ? AND status = 'proposed'", now, row.id);
  return `${was === "running" ? "Already started. " : "Started. "}${await advance(h, String(row.id), now)}`;
}

/** Hand out the next job if none is out, and post it (or, after a restart, the one that was never posted). One line on what happened. */
export async function advance(h: ForemanHost, id: string, now: number): Promise<string> {
  const row = byId(h, id), rp = readPlan(row);
  if (!row || row.status !== "running") return "Not running.";
  if (await h.paused()) return "Paused: no new job.";
  if ("bad" in rp) return `The plan can't be read (${quiet(rp.bad, 160)}); nothing started.`;
  const p = rp.plan, sp = String(row.space_id), root = String(row.root_id);
  if (!p.jobs.some((j) => j.state === "running")) {
    const ready = (q: Plan) => q.jobs.find((j) => j.state === "queued" && j.needs.every((n) => q.jobs.find((x) => x.id === n)?.state === "done"));
    const next = ready(p);
    if (!next) {
      if (p.jobs.every((j) => j.state === "done")) return await finish(h, row, p, now);
      return p.jobs.some((j) => j.state === "person") ? "A person has a job; nothing runs until then." : "Nothing is ready.";
    }
    const agents = await h.agents();
    if (!agents) return "Could not read who is in the room, so no job was handed out. Nothing changed.";
    const stopped = await h.loopStopped(sp, root);
    if (stopped !== false) return stopped ? "The loop guard has stopped this thread; no job was handed out until a person replies in it." : "Could not read the loop guard for this thread, so no job was handed out.";
    // Re-read: another event may have moved the plan while we waited. From here to the save there is no await.
    const fresh = byId(h, id), again = readPlan(fresh);
    if (!fresh || "bad" in again || fresh.status !== "running" || again.plan.jobs.some((j) => j.state === "running")) return "Another event got there first.";
    const job = ready(again.plan);
    if (!job || job.id !== next.id) return "Another event got there first.";
    const s = job.assignee === undefined ? "none" : seat(agents, job.assignee);
    if (typeof s === "string") {
      const why = s === "none" ? `no ${plain(job.assignee ?? "engine")} in the room` : `more than one ${plain(job.assignee ?? "engine")} in the room`;
      save(h, id, { ...again.plan, jobs: again.plan.jobs.map((x) => (x.id === job.id ? { ...x, state: "person" as const, why } : x)) }, now);
      await h.post(sp, root, `🧭 Job ${quiet(job.id, 40)} goes to a person: ${why}. ${overTo(id)}`).catch(() => null);
      return `Job ${quiet(job.id, 40)} goes to a person: ${why}.`;
    }
    const go = start(again.plan, job.id, now);
    if (!go.ok) return go.why;
    save(h, id, go.plan, now);
  }
  return await post(h, id, now);
}

/** Post the running job if its post is not on record yet. Claimed before it is sent; a stale claim is looked for in the thread before it is sent again. */
async function post(h: ForemanHost, id: string, now: number): Promise<string> {
  const row0 = byId(h, id), rp0 = readPlan(row0);
  if (!row0 || "bad" in rp0) return "The plan can't be read; nothing posted.";
  const job0 = rp0.plan.jobs.find((j) => j.state === "running");
  if (!job0) return "No job is out.";
  const key = `${job0.id}#${job0.tries}`, sp = String(row0.space_id), root = String(row0.root_id);
  const out = `Job ${quiet(job0.id, 40)}`;
  if (row0.sent_ok === key) return `${out} is out.`;
  let thread: Awaited<ReturnType<ForemanHost["thread"]>> = null;
  if (row0.sent === key) {
    if (now - Number(row0.sent_at) < CLAIM_MS) return `${out} is being posted.`;
    thread = await h.thread(sp, root);
    if (!thread) return "Could not read the thread to see whether the job was posted. It will be looked at again.";
  }
  const agents = await h.agents();
  if (!agents) return "Could not read who is in the room. The job will be tried again.";
  // From here to the claim there is no await.
  const row = byId(h, id), rp = readPlan(row);
  if (!row || "bad" in rp || row.status !== "running") return "Not running.";
  const job = rp.plan.jobs.find((j) => j.state === "running");
  if (!job || `${job.id}#${job.tries}` !== key) return "Another event moved the job.";
  if (row.sent_ok === key || (row.sent === key && now - Number(row.sent_at) < CLAIM_MS && row.sent_at !== row0.sent_at)) return `${out} is out.`;
  if (thread?.some((m) => m.body.includes(`Foreman job ${MARK(job)}`))) { h.sql.exec("UPDATE foreman_plans SET sent_ok = ? WHERE id = ?", key, id); return `${out} is out.`; }
  const s = job.assignee ? seat(agents, job.assignee) : "none";
  if (typeof s === "string") return "Could not find who to hand the job to. It will be tried again.";
  h.sql.exec("UPDATE foreman_plans SET sent = ?, sent_at = ? WHERE id = ?", key, now, id);
  const msg = await h.post(sp, root, jobText(rp.plan, job, s)).catch(() => null);
  if (msg === null) return `${out} could not be posted. It will be tried again.`;
  h.sql.exec("UPDATE foreman_plans SET sent_ok = ? WHERE id = ?", key, id);
  return `${out} is out to ${plain(s.name)}.`;
}

async function finish(h: ForemanHost, row: Row, p: Plan, now: number): Promise<string> {
  h.sql.exec("UPDATE foreman_plans SET status = 'closed', updated_at = ? WHERE id = ? AND status = 'running'", now, row.id);
  const text = p.jobs.find((j) => j.kind === "report")?.result?.text;
  await h.post(String(row.space_id), String(row.root_id), `🧭 Plan \`${p.id}\` finished.\n${quiet(text, 1500)}`).catch(() => null);
  return "Plan finished.";
}

/** The answers in a message: each fenced block, read. null = a block that could not be read. */
function answers(body: string): (Record<string, unknown> | null)[] {
  const out: (Record<string, unknown> | null)[] = [];
  for (const m of body.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) { try { const v = JSON.parse(m[1]!); out.push(isObj(v) ? v : null); } catch { out.push(null); } }
  return out;
}

/** Every five minutes: read the thread of each running plan, put answers in, hand out what comes next. One plan's trouble never stops another. */
export async function foremanTick(h: ForemanHost, now: number): Promise<void> {
  ensureForeman(h.sql);
  if (await h.paused()) return;
  // A plan nobody started in a week is old: it must not keep one of the three places.
  h.sql.exec("UPDATE foreman_plans SET status = 'closed', updated_at = ? WHERE status = 'proposed' AND created_at < ?", now, now - PROPOSED_KEEP_MS);
  for (const r of rows(h, "SELECT id FROM foreman_plans WHERE status = 'running'")) {
    try { await tickOne(h, String(r.id), now); } catch (err) { console.error(JSON.stringify({ msg: "foreman tick failed", error: String(err).slice(0, 200) })); }
  }
}

async function tickOne(h: ForemanHost, id: string, now: number): Promise<void> {
  const first = byId(h, id);
  if (!first || first.status !== "running") return;
  const sp = String(first.space_id), root = String(first.root_id);
  const t = await h.thread(sp, root), agents = await h.agents();
  if (!t || !agents) return; // could not read: nothing changes, and it is looked at again
  const row = byId(h, id), rp = readPlan(row); // after the waits; no await until the save
  if (!row || "bad" in rp || row.status !== "running") return;
  let p = rp.plan, top = Number(row.cursor), person = "";
  for (const m of t.filter((x) => x.offset > Number(row.cursor)).sort((a, b) => a.offset - b.offset)) {
    top = Math.max(top, m.offset);
    const running = p.jobs.find((j) => j.state === "running");
    for (const a of answers(m.body)) {
      // An unreadable block counts only when it names the job; a readable one must name its job.
      const target = a === null ? (running && m.body.includes(running.id) ? running : undefined) : typeof a.job === "string" ? p.jobs.find((j) => j.id === a.job) : undefined;
      if (!target || target.state !== "running" || !target.assignee) continue; // an old job, or none: changes nothing
      const s = seat(agents, target.assignee);
      if (typeof s === "string" || s.id !== m.authorId) continue; // only the one it was handed to may answer it
      const { job: _job, ...result } = a ?? {};
      if (target.kind === "check") result.by = target.assignee; // from who answered, never from what it says
      const r = applyResult(p, target.id, a === null ? null : { ...result, rid: `msg:${m.id}` }, now);
      p = r.plan;
      if (r.verdict === "sent-back") p = { ...p, jobs: p.jobs.map((x) => (x.id === target.id ? { ...x, why: r.missing.join("; ") } : x)) };
      if (r.verdict === "person") person = `Job ${quiet(target.id, 40)} goes to a person: ${quiet(p.jobs.find((x) => x.id === target.id)?.why ?? r.missing.join("; "), 200)}.`;
    }
  }
  // A job out past its lease is lost, never done: a person has it.
  for (const j of p.jobs) if (j.state === "running" && liveState(j, now) === "lost") {
    const why = `no answer within ${Math.round(j.leaseMs / 60_000)} minutes`;
    p = { ...p, jobs: p.jobs.map((x) => (x.id === j.id ? { ...x, state: "person" as const, why } : x)) };
    person = `Job ${quiet(j.id, 40)} goes to a person: ${why}.`;
  }
  save(h, id, p, now, top);
  if (person) await h.post(sp, root, `🧭 ${person} ${overTo(id)}`).catch(() => null);
  await advance(h, id, now); // posts a sent-back job again, hands out the next one, or finishes
}
