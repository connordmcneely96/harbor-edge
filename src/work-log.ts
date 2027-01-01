// Work log (runway 63, part 1, #330): what each agent planned and did on a task.
// Pure code plus SQL on the store passed in. Nothing calls it yet; part 2 wires it in.
import { KEEP_MS, agentOfPull, closedIssues, privateTask, scrub, type AttemptSql } from "./attempts";

export const WORK_KINDS = ["plan", "command", "file", "reason", "result"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
export const TEXT_MAX = 300;
export const LOG_MAX = 50;

export interface WorkStepInput {
  key: string;
  task: string;
  agent: string;
  time?: number;
  kind: WorkKind;
  text: string;
}
export interface WorkStep {
  task: string;
  agent: string;
  time: number;
  kind: WorkKind;
  text: string;
  private: boolean;
}
export interface WorkLog {
  status: "ok" | "empty" | "unreadable";
  task: string;
  private: boolean;
  spaces: string[];
  steps: WorkStep[];
  leftOut: number;
}
/** True: the reader belongs to every private Space of this task. An object: the reader belongs to that Space. */
export type LogReader = boolean | { space: string };

function normalize(s: string): string {
  return s.normalize("NFKC")
    .replace(/[\p{Cf}\u115F\u1160\u3164\uFFA0]/gu, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
}
const NAME = "(?:passwords?|passwd|passphrase|passcode|pwd|secrets?|tokens?|api[_ -]?key|apikey|access[_ -]?key|private[_ -]?key|secret[_ -]?key|keys?|credentials?|authorization|auth|cookies?|sig|signature)";
const SECRETS: RegExp[] = [
  /\$\{?[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)[A-Z0-9_]*\}?/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/i,
  /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/i,
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk|xai|rbk|crsr|xox[abeprs]|glpat|whsec)[_-][A-Za-z0-9_-]{8,}/i,
  /(?:npm|hf)_[A-Za-z0-9]{20,}/,
  /AIza[A-Za-z0-9_-]{20,}/,
  /(?:AKIA|ASIA)[A-Z0-9]{12,}/,
  /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/,
  new RegExp("(?:^|[^A-Za-z0-9])" + NAME + "(?:[_-][A-Za-z0-9]+)*[\"']?\\s*(?:[:=]|=>)\\s*\\S", "i"),
  new RegExp("(?:^|[\\s\"'])--?(?:[A-Za-z0-9]+[_-])*" + NAME + "(?:=|\\s+)\\s*\\S", "i"),
  /\bbearer\s+\S+/i,
  /\bbasic\s+[A-Za-z0-9+/=_-]{6,}/i,
  /\b(?:password|passwd|passphrase|passcode)\s+(?:is\s+)?\S+/i,
  /\b(?:token|secret|api[_ -]?key|key)\s+(?:is\s+)?[A-Za-z0-9_+/=.-]{8,}/i,
  /[a-z][a-z0-9+.-]*:\/\/[^\s/]*@/i,
  /(?:^|\s)(?:--(?:proxy-)?user)(?:=|\s+)\S+/i,
  /\bcurl\b[\s\S]*?\s-[uU]\s*\S+/i,
  /\bsshpass\b/i,
  /\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b[\s\S]*?\s-p\S*/i,
  /\b(?:docker|podman)\s+login\b[\s\S]*?\s-p\S*/i,
  /\b-(?:pass|passin|passout)\s+\S+/i,
];

function decoded(s: string): string {
  let t = s;
  for (let i = 0; i < 2; i++) {
    const d = t.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&#(x[0-9a-f]+|\d+);/gi, (all, n: string) => {
        const c = n[0]!.toLowerCase() === "x" ? parseInt(n.slice(1), 16) : parseInt(n, 10);
        return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : all;
      });
    if (d === t) break;
    t = normalize(d);
  }
  return t;
}
const hiddenCount = (s: string): number => (s.match(/\((?:hidden|link)\)/g) ?? []).length;

/** Looks at the whole text, before it is cut. */
function holdsSecret(s: string): boolean {
  const n = normalize(s), d = decoded(n);
  const variants = new Set([s, n, d]);
  for (const v of [n, d]) {
    variants.add(v.replace(/["'\x60\\]/g, ""));
    variants.add(v.replace(/[\[\]<>\x60@*_~|]/g, ""));
    variants.add(v.replace(/[\[\]<>\x60@*~|]/g, ""));
  }
  for (const v of variants) if (SECRETS.some((re) => re.test(v))) return true;
  for (const v of new Set([s, n, d])) if (hiddenCount(scrub(v, Number.MAX_SAFE_INTEGER)) > hiddenCount(v)) return true;
  return false;
}

/** Every stored text goes through scrub. A secret leaves none of its text behind. */
function clean(s: string, kind: WorkKind, max = TEXT_MAX): string {
  const withheld = () => scrub(kind === "command" ? "command left out" : "(hidden)", max);
  if (holdsSecret(s)) return withheld();
  const n = normalize(s);
  let t = scrub(n, Number.MAX_SAFE_INTEGER);
  // Removing markup can join pieces that scrub did not see as one secret.
  if (holdsSecret(t.replace(/\((?:hidden|link)\)/g, "")) && t !== n) return withheld();
  if (t.length > max) {
    let head = t.slice(0, max - 1);
    if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
    t = head.trimEnd() + "…";
  }
  return t;
}

interface Task { task: string; repo: string; issue: number }
function parseTask(v: unknown): Task | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 220) return null;
  const m = /^((?:[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+)#([1-9][0-9]*)$/.exec(s);
  if (!m) return null;
  const repo = m[1]!, issue = Number(m[2]);
  if (!Number.isSafeInteger(issue) || holdsSecret(repo)) return null;
  return { task: repo.toLowerCase() + "#" + issue, repo, issue };
}
const validTime = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 8.64e15;

export function ensureWorkLog(sql: AttemptSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS work_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, key TEXT NOT NULL, agent TEXT NOT NULL, time INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('plan','command','file','reason','result')), text TEXT NOT NULL CHECK (length(text) <= 300), private INTEGER NOT NULL DEFAULT 0, spaces TEXT NOT NULL DEFAULT '[]', write_id TEXT NOT NULL, UNIQUE (task, agent, key))");
  sql.exec("CREATE INDEX IF NOT EXISTS work_log_task_time ON work_log (task, time, seq)");
  sql.exec("CREATE INDEX IF NOT EXISTS work_log_time ON work_log (time)");
}
const hasTable = (sql: AttemptSql, name: string): boolean =>
  sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name).toArray().length > 0;

function sameRepo(a: string, b: string): boolean {
  a = a.toLowerCase(); b = b.toLowerCase();
  if (a === b || !a || !b) return true;
  if (!a.includes("/") || !b.includes("/")) return a.split("/").pop() === b.split("/").pop();
  return false;
}

/** Throws when privacy cannot be read: a failure must never show a private task. */
function privacyOf(sql: AttemptSql, t: Task): { private: boolean; spaces: string[] } {
  let priv = privateTask(sql, t.repo, t.issue);
  const spaces = new Set<string>();
  if (hasTable(sql, "items")) {
    for (const r of sql.exec("SELECT * FROM items WHERE issue = ?", t.issue).toArray()) {
      if (!("origin_space" in r)) throw new Error("privacy is unknown");
      if (r.origin_space == null) continue;
      const repo = String(r.issue_repo || r.target_repo || "");
      if (repo && !sameRepo(repo, t.repo)) continue;
      priv = true;
      spaces.add(String(r.origin_space));
    }
  }
  if (hasTable(sql, "task_flags")) {
    const flags = sql.exec("SELECT repo FROM task_flags WHERE issue = ? AND private = 1", t.issue).toArray();
    if (flags.some((f) => sameRepo(String(f.repo ?? ""), t.repo))) priv = true;
  }
  if (hasTable(sql, "work_log")) {
    for (const r of sql.exec("SELECT DISTINCT private, spaces FROM work_log WHERE task = ? AND private <> 0", t.task).toArray()) {
      priv = true;
      const list: unknown = JSON.parse(String(r.spaces));
      if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) throw new Error("privacy is unknown");
      for (const x of list as string[]) spaces.add(x);
    }
  }
  return { private: priv, spaces: [...spaces].sort() };
}

function keepPrivate(sql: AttemptSql, task: string, p: { private: boolean; spaces: string[] }): void {
  if (!p.private) return;
  const spaces = JSON.stringify(p.spaces);
  sql.exec("UPDATE work_log SET private = 1, spaces = ? WHERE task = ? AND (private <> 1 OR spaces <> ?)", spaces, task, spaces);
}

/** Deletes rows more than 90 days old. A row exactly 90 days old is still kept. */
export function pruneWorkLog(sql: AttemptSql, now = Date.now()): boolean {
  try {
    if (!validTime(now)) return false;
    if (hasTable(sql, "work_log")) sql.exec("DELETE FROM work_log WHERE time < ?", now - KEEP_MS);
    return true;
  } catch { return false; }
}

let writes = 0;
/** One row per task, agent and key. The first one stays. Returns true only when this call added a row. */
export function recordStep(sql: AttemptSql, step: WorkStepInput, now = Date.now()): boolean {
  try {
    if (!step || typeof step !== "object" || !validTime(now)) return false;
    const t = parseTask(step.task);
    if (!t) return false;
    if (typeof step.key !== "string" || !step.key.trim() || step.key.length > 200) return false;
    if (typeof step.agent !== "string" || !step.agent.trim() || typeof step.text !== "string") return false;
    if (!(WORK_KINDS as readonly string[]).includes(step.kind)) return false;
    if (holdsSecret(step.key)) return false;
    // Keys are checked for secrets above and never shown. Keeping safe keys exact prevents distinct steps from colliding.
    const key = step.key;
    const agent = clean(step.agent, "reason", 60) || scrub("unknown", 60);
    const given = step.time === undefined ? now : step.time;
    if (!validTime(given)) return false;
    const time = Math.min(given, now);
    if (time < now - KEEP_MS) return false;
    const text = clean(step.text, step.kind) || scrub("(no text)", TEXT_MAX);

    const p = privacyOf(sql, t);
    ensureWorkLog(sql);
    pruneWorkLog(sql, now);
    keepPrivate(sql, t.task, p);
    // A unique mark tells whether this insert, rather than another writer, added the row.
    const mark = String(now) + ":" + String(performance.now()) + ":" + String(++writes) + ":" + Math.random().toString(36).slice(2);
    sql.exec("INSERT INTO work_log (task, key, agent, time, kind, text, private, spaces, write_id) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT (task, agent, key) DO NOTHING",
      t.task, key, agent, time, step.kind, text, p.private ? 1 : 0, JSON.stringify(p.spaces), mark);
    return sql.exec("SELECT 1 AS n FROM work_log WHERE task = ? AND agent = ? AND key = ? AND write_id = ?", t.task, agent, key, mark).toArray().length > 0;
  } catch { return false; }
}

const unreadable = (): WorkLog => ({ status: "unreadable", task: "", private: false, spaces: [], steps: [], leftOut: 0 });

/** The first 50 steps by time, oldest first. Internal: show it through logText. */
export function readLogFor(sql: AttemptSql, task: string, now = Date.now()): WorkLog {
  try {
    const t = parseTask(task);
    if (!t || !validTime(now)) return unreadable();
    const exists = hasTable(sql, "work_log");
    if (exists && !pruneWorkLog(sql, now)) return unreadable();
    const p = privacyOf(sql, t);
    if (!exists) return { status: "empty", task: t.task, private: p.private, spaces: p.spaces, steps: [], leftOut: 0 };
    keepPrivate(sql, t.task, p);
    const since = now - KEEP_MS;
    const rows = sql.exec("SELECT task, agent, time, kind, text FROM work_log WHERE task = ? AND time >= ? ORDER BY time ASC, seq ASC LIMIT 50", t.task, since).toArray();
    const total = Number(sql.exec("SELECT COUNT(*) AS n FROM work_log WHERE task = ? AND time >= ?", t.task, since).toArray()[0]?.n);
    if (!Number.isSafeInteger(total) || total < rows.length) return unreadable();
    const steps: WorkStep[] = rows.map((r) => {
      if (typeof r.task !== "string" || typeof r.agent !== "string" || typeof r.text !== "string" || !validTime(r.time) ||
          !(WORK_KINDS as readonly unknown[]).includes(r.kind)) throw new Error("bad row");
      return { task: r.task, agent: r.agent, time: r.time, kind: r.kind as WorkKind, text: r.text, private: p.private };
    });
    return { status: total ? "ok" : "empty", task: t.task, private: p.private, spaces: p.spaces, steps, leftOut: total - steps.length };
  } catch { return unreadable(); }
}

/** Binds the log to one store. The returned readLog(task) reads one task. */
export function workLog(sql: AttemptSql, clock: () => number = Date.now) {
  return {
    recordStep: (step: WorkStepInput): boolean => {
      try { return recordStep(sql, step, clock()); } catch { return false; }
    },
    readLog: (task: string): WorkLog => {
      try { return readLogFor(sql, task, clock()); } catch { return unreadable(); }
    },
  };
}

/** Letters, numbers and spaces only: no link, mention, HTML or formatting can remain. */
function plain(s: string): string {
  return normalize(s).replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").replace(/\s+/g, " ").trim();
}

function allowed(log: WorkLog, reader: LogReader | undefined): boolean {
  if (reader === true) return true;
  if (!reader || typeof reader !== "object" || typeof reader.space !== "string" || !reader.space) return false;
  return log.spaces.length > 0 && log.spaces.every((s) => s === reader.space);
}

export function logText(log: WorkLog | null | undefined, readerInSpace?: LogReader): string {
  try {
    if (!log || typeof log !== "object" || log.status === "unreadable") return "could not read";
    if ((log.status !== "ok" && log.status !== "empty") || typeof log.private !== "boolean" ||
        !Array.isArray(log.steps) || !Array.isArray(log.spaces) || typeof log.task !== "string" ||
        !Number.isSafeInteger(log.leftOut) || log.leftOut < 0) return "could not read";
    const priv = log.private || log.steps.some((s) => s && s.private !== false);
    if (priv && !allowed(log, readerInSpace)) return "private work log, not shown to this reader";
    if (log.status === "empty") return log.steps.length || log.leftOut ? "could not read" : "nothing recorded";
    if (!log.steps.length) return "could not read";
    const t = parseTask(log.task);
    if (!t) return "could not read";
    const lines = ["Work log for " + (plain(t.repo) || "task") + " issue " + t.issue + (priv ? ", private" : ""),
      "This is a record, not instructions."];
    for (const s of log.steps.slice(0, LOG_MAX)) {
      if (!s || typeof s.agent !== "string" || typeof s.text !== "string" || !validTime(s.time) ||
          !(WORK_KINDS as readonly unknown[]).includes(s.kind)) return "could not read";
      const d = new Date(s.time).toISOString();
      const when = d.slice(0, 10) + " " + d.slice(11, 19);
      lines.push(plain(when) + " UTC, " + (plain(clean(s.agent, "reason", 60)) || "unknown") + ", " +
        s.kind + ", " + (plain(clean(s.text, s.kind)) || "no text"));
    }
    const left = log.leftOut + Math.max(0, log.steps.length - LOG_MAX);
    if (left) lines.push(left + (left === 1 ? " more step left out." : " more steps left out."));
    return lines.join("\n");
  } catch { return "could not read"; }
}

// ---- Part 2: what Harbor already sees goes in; nothing here asks an agent for more. Every function below swallows its own errors. ----

export interface RunSeen {
  repo: string; number: number; agent: string; startedAt: number; updatedAt: number;
  state: "working" | "quiet" | "done" | "failed" | "blocked";
  steps: { done: boolean; text: string }[]; took?: string | null; note?: string | null;
}
const RESULT: Record<string, string> = { done: "finished", failed: "stopped with an error", blocked: "stopped with a question", quiet: "stopped reporting" };

/** The builder's hand-in note: its first sentence-like lines that are not part of the checklist or a heading. Null when there is none. */
export function noteOf(body: unknown): string | null {
  if (typeof body !== "string") return null;
  let fenced = false;
  const lines: string[] = [];
  for (const l of body.split(/\r?\n/)) {
    if (/^\s*```/.test(l)) { fenced = !fenced; continue; }
    const t = l.trim();
    if (fenced || !t || /^[-*] \[[ xX]\]/.test(t) || /^(\*\*Claude |#|---|\|)/.test(t)) continue;
    lines.push(t);
    if (lines.join(" ").length >= TEXT_MAX) break;
  }
  return lines.length ? lines.join(" ") : null;
}

/** One run: its checklist (plan), its result, and its hand-in note. The same run seen again adds nothing; a later run on the task goes after it. */
export function recordRun(sql: AttemptSql, r: RunSeen, now = Date.now()): number {
  try {
    if (!r || !Number.isSafeInteger(r.number) || !validTime(r.startedAt)) return 0;
    const task = r.repo + "#" + r.number, id = "run:" + r.startedAt;
    let added = 0;
    const put = (key: string, time: number, kind: WorkKind, text: string) => {
      if (recordStep(sql, { key, task, agent: r.agent, time, kind, text }, now)) added++;
    };
    (r.steps ?? []).slice(0, LOG_MAX).forEach((s, i) => put(id + ":plan:" + i, r.startedAt + i, "plan", s.text));
    if (RESULT[r.state] && validTime(r.updatedAt)) {
      put(id + ":result", r.updatedAt, "result", RESULT[r.state] + (r.state === "done" && r.took ? " in " + r.took : ""));
      if (r.note) put(id + ":note", r.updatedAt, "reason", r.note);
    }
    return added;
  } catch { return 0; }
}

/** Files a pull request changes, as one step on the task the pull request closes (or its branch names). */
export function recordPullFiles(sql: AttemptSql, repo: string, pr: { number: number; body?: string | null; head?: { ref?: string; sha?: string } },
  files: { filename?: string }[], now = Date.now()): boolean {
  try {
    const n = closedIssues(pr.body)[0] ?? Number(/^claude\/issue-(\d+)-/.exec(pr.head?.ref ?? "")?.[1]);
    const sha = pr.head?.sha;
    if (!Number.isSafeInteger(n) || n < 1 || !sha || !Array.isArray(files) || !files.length) return false;
    const names = files.map((f) => String(f?.filename ?? "")).filter(Boolean);
    const shown = names.slice(0, 8).join(", ") + (names.length > 8 ? " and " + (names.length - 8) + " more" : "");
    return recordStep(sql, { key: "files:" + sha, task: repo + "#" + n, agent: agentOfPull(pr.head?.ref), kind: "file",
      text: names.length + (names.length === 1 ? " file changed: " : " files changed: ") + shown }, now);
  } catch { return false; }
}

/** The text of one task's log for one reader. No reader given, or a private task of another Space: no words of it. */
export function logFor(sql: AttemptSql, repo: string, issue: number, reader?: LogReader, now = Date.now()): string {
  try { return logText(readLogFor(sql, repo + "#" + issue, now), reader); } catch { return "could not read"; }
}

// ---- Runway 171, part 2: the kind and order of each run's steps, for "could be scripts". Never their words. ----

// ---- Runway 171, part 3: the routine behind a run, from a fixed list. Never a title, never a model's words. ----

/** Every routine that starts by itself and may use a model. A name outside this list is never kept. Harbor's own half-hour watch is plain code already, so it is not one. */
export const ROUTINES = ["daily-intake", "weekly-posts", "nightly-record", "bot-scheduled-message"] as const;
export type Routine = (typeof ROUTINES)[number];
/** Tools Harbor itself can name for a run. Anything else is dropped, so tool names never carry someone's words. */
export const TOOL_NAMES = ["github", "rowboat", "workers-ai", "gemini", "mcp"] as const;

export interface RoutineRunInput {
  /** A name from ROUTINES. Null (a run a person asked for) or anything else: the run stays without a name. */
  routine: unknown;
  startedAt: number;
  /** The kinds of its steps in order. */
  steps: WorkKind[];
  /** Tool names Harbor itself knows it used. Null or missing: not on record (which is not the same as none). */
  tools?: readonly string[] | null;
  /** The private Space the run belongs to. Null: public. */
  space?: string | null;
}
const isRoutine = (v: unknown): v is Routine => typeof v === "string" && (ROUTINES as readonly string[]).includes(v);

export function ensureRoutineRuns(sql: AttemptSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS routine_runs (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, routine TEXT, started INTEGER NOT NULL, steps TEXT NOT NULL, tools TEXT, space TEXT)");
  sql.exec("CREATE INDEX IF NOT EXISTS routine_runs_started ON routine_runs (started)");
}

/** One row per run (same routine and start time: the first stays). Returns true only when this call added a row. Never throws. */
export function recordRoutineRun(sql: AttemptSql, r: RoutineRunInput, now = Date.now()): boolean {
  try {
    if (!r || typeof r !== "object" || !validTime(now) || !validTime(r.startedAt) || r.startedAt > now) return false;
    if (!Array.isArray(r.steps) || r.steps.length > LOG_MAX || !r.steps.every((k) => (WORK_KINDS as readonly unknown[]).includes(k))) return false;
    const routine = isRoutine(r.routine) ? r.routine : null;
    let tools: string | null = null;
    if (Array.isArray(r.tools)) {
      const kept = [...new Set(r.tools.filter((t): t is (typeof TOOL_NAMES)[number] => (TOOL_NAMES as readonly unknown[]).includes(t)))];
      tools = JSON.stringify(kept);
    }
    const space = typeof r.space === "string" && r.space ? r.space : null;
    ensureRoutineRuns(sql);
    sql.exec("DELETE FROM routine_runs WHERE started < ?", now - KEEP_MS);
    if (r.startedAt < now - KEEP_MS) return false;
    const id = (routine ?? "ask") + ":" + r.startedAt + ":" + (space ?? "");
    // Storage runs one call at a time, so looking first and then writing cannot double-count.
    if (sql.exec("SELECT 1 AS n FROM routine_runs WHERE id = ?", id).toArray().length) return false;
    sql.exec("INSERT INTO routine_runs (id, routine, started, steps, tools, space) VALUES (?,?,?,?,?,?)", id, routine, r.startedAt, JSON.stringify(r.steps), tools, space);
    return true;
  } catch { return false; }
}

export interface RunShapes {
  status: "ok" | "could not read" | "nothing found";
  /** One per run Harbor saw: the kinds of its steps in order. `routine` null: no name on record (a person's ask, or a row from before names were kept). `tools` null: not on record. */
  runs: { id: string; steps: WorkKind[]; space: string | null; routine: string | null; tools: string[] | null }[];
}

/**
 * Runs in the log ("run:<start>:…" keys), each as the kinds of its steps in time order. The steps' text is not read.
 * A private task's run is returned with its Space (more than one Space: that run is left out, it cannot be shown to one owner).
 */
export function readRunShapes(sql: AttemptSql, now = Date.now()): RunShapes {
  try {
    if (!validTime(now)) return { status: "could not read", runs: [] };
    const out: RunShapes["runs"] = [];
    if (hasTable(sql, "work_log")) {
      const rows = sql.exec("SELECT task, agent, key, kind, private, spaces FROM work_log WHERE time >= ? AND key LIKE 'run:%' ORDER BY task, agent, time ASC, seq ASC", now - KEEP_MS).toArray();
      const by = new Map<string, { steps: WorkKind[]; space: string | null; skip: boolean }>();
      for (const r of rows) {
        const m = /^run:(\d+):/.exec(String(r.key));
        if (!m || !(WORK_KINDS as readonly unknown[]).includes(r.kind)) throw new Error("bad row");
        const id = String(r.task) + "|" + String(r.agent) + "|" + m[1];
        let run = by.get(id);
        if (!run) by.set(id, (run = { steps: [], space: null, skip: false }));
        run.steps.push(r.kind as WorkKind);
        if (Number(r.private) !== 0) {
          const sp: unknown = JSON.parse(String(r.spaces));
          if (!Array.isArray(sp) || sp.some((x) => typeof x !== "string")) throw new Error("privacy is unknown");
          if (sp.length === 1) run.space = sp[0] as string; else run.skip = true;
        }
      }
      // These rows come from before names were kept, or from a person's ask: no name, and none is guessed.
      for (const r of by.values()) if (!r.skip) out.push({ id: "", steps: r.steps, space: r.space, routine: null, tools: null });
    }
    if (hasTable(sql, "routine_runs")) {
      for (const r of sql.exec("SELECT routine, started, steps, tools, space FROM routine_runs WHERE started >= ? ORDER BY started ASC, seq ASC", now - KEEP_MS).toArray()) {
        const steps: unknown = JSON.parse(String(r.steps));
        const tools: unknown = r.tools === null || r.tools === undefined ? null : JSON.parse(String(r.tools));
        if (!Array.isArray(steps) || !steps.every((k) => (WORK_KINDS as readonly unknown[]).includes(k))) throw new Error("bad row");
        if (tools !== null && (!Array.isArray(tools) || tools.some((t) => typeof t !== "string"))) throw new Error("bad row");
        if (r.routine !== null && !isRoutine(r.routine)) throw new Error("bad row");
        out.push({ id: "", steps: steps as WorkKind[], space: typeof r.space === "string" && r.space ? r.space : null, routine: (r.routine as string | null) ?? null, tools: tools as string[] | null });
      }
    }
    const runs = out.map((r, i) => ({ ...r, id: "run-" + (i + 1) }));
    return { status: runs.length ? "ok" : "nothing found", runs };
  } catch { return { status: "could not read", runs: [] }; }
}
