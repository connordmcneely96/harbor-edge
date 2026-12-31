// The foreman hands out typed work (runway 23, part 1).
// Pure code: no network, no model, no clock. The caller passes the time in (milliseconds).
// Nothing calls this yet; part 2 connects it.
// Plain data in and out (JSON-safe), so a job list survives a restart as it is.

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
