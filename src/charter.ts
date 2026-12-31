// Charter check (runway 87, part 1, #348): an agent is ready to work only when its charter has all five parts.
//
// readCharter(text) reads a charter written in Markdown: the agent, its project, one job, what it never does,
// what good looks like, where it stops, the state file it reads again at each start, its tools and its routine.
// checkCharter(text) lists what is missing or weak, each with the line it is on (0 when the part is absent).
// rosterCheck(charters) checks a set of charters: two agents with the same job, an agent that approves its own work,
// and more than six agents on one project.
// Pure code: no network, no model, no clock, no stored state.

export interface CharterLine { line: number; text: string }

export interface Charter {
  name: string;
  nameLine: number;
  project: string;
  projectLine: number;
  job: CharterLine[];
  never: CharterLine[];
  good: CharterLine[];
  stops: CharterLine[];
  state: CharterLine[];
  tools: CharterLine[];
  routine: CharterLine[];
  heads: Record<Part, number>;
  lines: string[];
}

export type Part = "job" | "never" | "good" | "stops" | "state" | "tools" | "routine";

export interface CharterFinding { line: number; what: string; text: string }

export interface CharterCheck { ok: boolean; name: string; findings: CharterFinding[] }

export interface RosterFinding { what: string; agents: string[]; project?: string; text: string }

export const MIN_NEVER = 3;
export const MAX_PER_PROJECT = 6;
export const HOURLY_MINUTES = 60;

export const PART_NAMES: Record<"job" | "never" | "good" | "stops" | "state", string> = {
  job: "one job",
  never: "what it never does",
  good: "what good looks like",
  stops: "where it stops",
  state: "the state file",
};

/** The six things that must wait for a person, and the words that count as naming each. */
export const STOP_WORDS: Record<string, RegExp> = {
  sends: /\bsend(?:s|ing)?\b/i,
  spends: /\bspend(?:s|ing)?\b/i,
  publishes: /\bpublish(?:es|ing)?\b/i,
  deletes: /\bdelet(?:es|ing|e)\b/i,
  merges: /\bmerg(?:es|ing|e)\b/i,
  deploys: /\bdeploy(?:s|ing)?\b/i,
};

const HEADS: [Part, RegExp][] = [
  ["job", /^(?:the\s+)?(?:one\s+)?job\b|^what\s+it\s+does\b/i],
  ["never", /^(?:what\s+it\s+)?never\b|^what\s+it\s+(?:does\s+not|doesn't)\s+do\b|^anti-?jobs?\b/i],
  ["good", /^(?:what\s+)?good\b/i],
  ["stops", /^(?:where\s+it\s+)?stops?\b|^stop\s+rule\b/i],
  ["state", /^(?:the\s+)?state(?:\s+file)?\b/i],
  ["tools", /^(?:the\s+)?tools?\b/i],
  ["routine", /^(?:the\s+)?(?:routines?|schedule)\b/i],
];

/** Drop control and direction characters, keeping tabs and newlines out of the way by turning them into spaces. */
function clean(s: string): string {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, "");
}

function stripMarks(s: string): string {
  return s.replace(/\*\*|__|`/g, "").trim();
}

function bullet(s: string): string {
  return s.replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+/, "").trim();
}

interface Head { part: Part | "name" | "project" | null; rest: string; isHead: boolean }

function headOf(raw: string): Head {
  const t = raw.trim();
  const h = /^(#{1,6})\s+(.*)$/.exec(t);
  if (h) {
    const title = stripMarks(h[2]).replace(/[:：]\s*$/, "");
    const m = /^(.*?)\s*[:：]\s*(.+)$/.exec(title);
    const label = m ? m[1] : title;
    const rest = m ? m[2] : "";
    for (const [part, re] of HEADS) if (re.test(label)) return { part, rest, isHead: true };
    return { part: null, rest: "", isHead: true };
  }
  const b = /^\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/.exec(t) ?? /^([^:：]{1,40})[:：]\s*(.*)$/.exec(bullet(t));
  if (b) {
    const label = stripMarks(b[1]);
    if (/^(?:agent|name)$/i.test(label)) return { part: "name", rest: stripMarks(b[2]), isHead: false };
    if (/^project$/i.test(label)) return { part: "project", rest: stripMarks(b[2]), isHead: false };
    for (const [part, re] of HEADS) if (re.test(label) && label.split(/\s+/).length <= 6) return { part, rest: b[2].trim(), isHead: true };
  }
  return { part: null, rest: "", isHead: false };
}

export function readCharter(input: unknown): Charter {
  const text = typeof input === "string" ? input : "";
  const lines = clean(text.replace(/\r\n?/g, "\n")).split("\n");
  const c: Charter = {
    name: "", nameLine: 0, project: "", projectLine: 0,
    job: [], never: [], good: [], stops: [], state: [], tools: [], routine: [],
    heads: { job: 0, never: 0, good: 0, stops: 0, state: 0, tools: 0, routine: 0 },
    lines,
  };
  let cur: Part | null = null;
  let fence = false;
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (/^\s*(?:```|~~~)/.test(raw)) { fence = !fence; return; }
    if (fence) {
      if (cur && raw.trim()) c[cur].push({ line: n, text: raw.trim() });
      return;
    }
    if (!raw.trim()) return;
    const h = headOf(raw);
    if (h.part === "name") { if (!c.name) { c.name = h.rest; c.nameLine = n; } return; }
    if (h.part === "project") { if (!c.project) { c.project = h.rest; c.projectLine = n; } return; }
    if (h.isHead) {
      const title = stripMarks(raw.trim().replace(/^#{1,6}\s+/, ""));
      if (!c.name) {
        const m = /^(?:charter\s*(?:for)?\s*[:\-–—]\s*|charter\s+for\s+)(.+)$/i.exec(title) ?? /^(.+?)\s*[:\-–—]\s*charter$/i.exec(title);
        if (m) { c.name = stripMarks(m[1]); c.nameLine = n; }
      }
      cur = h.part;
      if (cur) {
        if (!c.heads[cur]) c.heads[cur] = n;
        if (h.rest) c[cur].push({ line: n, text: stripMarks(h.rest) });
      }
      return;
    }
    if (cur) c[cur].push({ line: n, text: bullet(raw) });
  });
  if (!c.name) {
    const first = lines.findIndex((l) => /^\s*#\s+\S/.test(l));
    if (first >= 0) { c.name = stripMarks(lines[first].trim().replace(/^#\s+/, "")); c.nameLine = first + 1; }
  }
  return c;
}

// ---- one job ----

const VERBS = new Set(("read reads write writes find finds card cards check checks build builds review reviews route routes scout scouts draft drafts "
  + "plan plans score scores sort sorts file files post posts send sends test tests fix fixes watch watches track tracks sum summarize "
  + "summarise collect collects sweep sweeps pick picks rank ranks list lists report reports audit audits triage triages research researches "
  + "answer answers reply replies tag tags split splits claim claims assign assigns merge merges deploy deploys publish publishes delete deletes "
  + "spend spends approve approves edit edits update updates create creates make makes run runs scan scans search searches compare compares "
  + "count counts log logs record records note notes brief briefs remind reminds schedule schedules monitor monitors verify verifies "
  + "translate translates format formats clean cleans label labels link links map maps index indexes extract extracts parse parses "
  + "fetch fetches gather gathers prepare prepares propose proposes suggest suggests recommend recommends maintain maintains keep keeps "
  + "turn turns cut cuts break breaks study studies").split(" "));

function words(s: string): string[] {
  return s.replace(/[.,;:!?()\[\]"'`]/g, " ").split(/\s+/).filter(Boolean);
}

function isNameWord(w: string | undefined): boolean {
  return !!w && /^[\p{Lu}\p{N}]/u.test(w);
}

/** Is the "and" at index i inside a name, a quote, or joining two things that are not jobs? */
function andIsTwoJobs(text: string, left: string, right: string): boolean {
  const lw = words(left);
  const rw = words(right);
  const before = lw[lw.length - 1];
  const after = rw[0];
  // "Research and Development", "salt and pepper" style names: both neighbours capitalised.
  if (isNameWord(before) && isNameWord(after)) return false;
  // "black and white", "up and down": the same kind of short pair is not a job; only flag when the right side starts a verb.
  if (after && VERBS.has(after.toLowerCase())) return true;
  // Right side starts with a verb later? "reads the inbox and the bookmarks" is one job with two objects.
  return false;
}

function maskQuoted(s: string): string {
  return s.replace(/"[^"]*"|“[^”]*”|`[^`]*`|'[^']*'/g, (m) => " ".repeat(m.length));
}

function twoJobs(job: CharterLine[]): CharterLine | null {
  for (const l of job) {
    const t = maskQuoted(l.text.slice(0, 1000)); // a job is a sentence; a long line made this quadratic (part 2)
    const re = /\band\b|&(?!\w)/gi;
    let m: RegExpExecArray | null;
    let seen = 0;
    while (seen++ < 40 && (m = re.exec(t))) {
      const left = t.slice(0, m.index);
      const right = t.slice(m.index + m[0].length);
      if (!left.trim() || !right.trim()) continue;
      if (andIsTwoJobs(t, left, right)) return l;
    }
    // Two jobs as two sentences or a semicolon: "Reads the inbox. Writes the brief."
    const parts = t.split(/;|\.\s+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2 && parts.filter((p) => VERBS.has((words(p)[0] ?? "").toLowerCase())).length >= 2) return l;
  }
  // Two job lines that each start with a verb.
  const verbLines = job.filter((l) => VERBS.has((words(l.text)[0] ?? "").toLowerCase()));
  if (verbLines.length >= 2) return verbLines[1];
  return null;
}

// ---- good ----

const CHECKABLE = /\d|`[^`]+`|https?:\/\/|[\w.-]+\/[\w./-]+|\b[\w-]+\.(?:md|ts|mjs|js|json|txt|yml|yaml|patch|csv)\b|\b(?:pass|passes|passed|fail|fails|failed|test|tests|tested|count|counts|link|links|listed|named|names|matches|match|equals|equal|includes|include|contains|contain|exactly|at least|at most|within|every|each|same|source|sources|dated|date|line|lines|file|files|command|output|exit code)\b/i;

// ---- stops ----

const WAITS = /\b(?:waits?|waiting)\s+(?:for|on)\s+(?:a\s+|the\s+)?(?:person|human|owner|connor)\b|\b(?:person|human|owner)\s+(?:approves|decides|does it|must approve)\b|\bneeds?\s+(?:a\s+)?(?:person|human)\b/i;
const MAY = /\b(?:may|can|could|will|shall|is allowed to|allowed to|free to|gets to)\s+(?:\w+\s+){0,2}?(send|spend|publish|delete|merge|deploy)\b|\b(?:auto-?merges?|merges?\s+(?:by itself|on its own|without)|self-?merges?)\b/i;
const WAITS_OR_APPROVES = /\b(?:person|human|owner|connor)\b/i;
const NEGATED_WAIT = /\b(?:never|not|no need to|without|doesn't|does not|won't|will not)\s+(?:\w+\s+){0,2}?wait/i;

// ---- state ----

const FILE_LIKE = /(?:^|[\s`"'(])(?:~|\.{0,2})?\/?[\w.@-]+(?:\/[\w.@ -]+)*\.[A-Za-z0-9]{1,8}\b|(?:^|\s)[\w.-]+\/[\w./-]+/;

// ---- routine ----

const QUIET = /\bquiet\s+(?:when|if)\s+(?:there\s+is\s+)?nothing(?:\s+is)?\s+new\b|\bquiet\s+when\s+(?:there\s+is\s+)?nothing\s+to\s+(?:report|say)\b/i;

const NUMWORD: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, half: 0.5, quarter: 0.25 };

function num(s: string): number {
  const k = s.toLowerCase();
  if (k in NUMWORD) return NUMWORD[k];
  if (/^an?$/.test(k)) return 1;
  return Number(k);
}

/** Minutes between runs, or null when the line gives no schedule. */
export function intervalMinutes(line: string): number | null {
  const t = line.toLowerCase();
  const cron = /(?:^|[\s`])([\d*/,-]+)\s+([\d*/,-]+)\s+([\d*/,-]+)\s+([\d*/,-]+)\s+([\d*/,-]+)(?=$|[\s`.,;:])/.exec(line);
  if (cron) {
    const min = cron[1];
    if (min === "*") return 1;
    const step = /^\*\/(\d+)$/.exec(min);
    if (step) return Number(step[1]);
    const list = min.split(",").filter(Boolean);
    if (list.length > 1) return 60 / list.length;
    const hour = cron[2];
    if (hour === "*") return 60;
    const hs = /^\*\/(\d+)$/.exec(hour);
    if (hs) return 60 * Number(hs[1]);
    return 60 * Math.max(1, hour.split(",").length > 1 ? 24 / hour.split(",").length : 24);
  }
  if (/\b(?:every|each)\s+(?:second|minute)\b|\bminutely\b|\bcontinuously\b|\ball the time\b/.test(t)) return 1;
  if (/\btwice\s+(?:an|per|every)\s+hour\b/.test(t)) return 30;
  if (/\b(?:every|each)\s+half[- ]hour\b|\bhalf[- ]hourly\b/.test(t)) return 30;
  if (/\b(?:every|each)\s+quarter[- ]hour\b/.test(t)) return 15;
  let m = /\b(\d+|one|two|three|four|five|six|ten|twelve|fifteen|twenty|thirty)\s+times\s+(?:an|per|every|each)\s+(hour|day|minute)\b/.exec(t);
  if (m) {
    const n = num(m[1]);
    const span = m[2] === "hour" ? 60 : m[2] === "day" ? 1440 : 1;
    return n > 0 ? span / n : null;
  }
  m = /\b(?:every|each)\s+(\d+(?:\.\d+)?|one|two|three|four|five|six|ten|twelve|fifteen|twenty|thirty|half|quarter|an?|few)?\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)\b/.exec(t);
  if (m) {
    const n = m[1] ? (m[1] === "few" ? 3 : num(m[1])) : 1;
    const u = m[2];
    const mult = /^s/.test(u) ? 1 / 60 : /^m/.test(u) ? 1 : /^h/.test(u) ? 60 : /^d/.test(u) ? 1440 : 10080;
    return n * mult;
  }
  if (/\bhourly\b|\bevery hour\b|\beach hour\b/.test(t)) return 60;
  if (/\b(?:daily|weekly|monthly|nightly|every day|each day|once a day|once a week)\b/.test(t)) return 1440;
  return null;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function checkCharter(input: unknown): CharterCheck {
  const c = readCharter(input);
  const findings: CharterFinding[] = [];
  const add = (line: number, what: string) => findings.push({ line, what, text: line > 0 ? `line ${line}: ${what}` : what });

  // 1. one job
  if (!c.heads.job || c.job.length === 0) add(c.heads.job, `missing: ${PART_NAMES.job}`);
  else {
    const two = twoJobs(c.job);
    if (two) add(two.line, "weak: two jobs joined by \"and\"");
  }

  // 2. what it never does
  if (!c.heads.never || c.never.length === 0) add(c.heads.never, `missing: ${PART_NAMES.never}`);
  else {
    const neverLines = c.never.filter((l) => /\bnever\b|\bdoes not\b|\bdoesn't\b|\bnot\b/i.test(l.text));
    const count = neverLines.length;
    if (count < MIN_NEVER) add(c.heads.never, `weak: fewer than three "never" lines (${count})`);
  }

  // 3. what good looks like
  if (!c.heads.good || c.good.length === 0) add(c.heads.good, `missing: ${PART_NAMES.good}`);
  else if (!c.good.some((l) => CHECKABLE.test(l.text))) add(c.heads.good, "weak: \"good\" with nothing that can be checked");

  // 4. where it stops
  if (!c.heads.stops || c.stops.length === 0) add(c.heads.stops, `missing: ${PART_NAMES.stops} (no stop rule)`);
  else {
    const text = c.stops.map((l) => l.text).join("\n");
    const lacks = Object.keys(STOP_WORDS).filter((k) => !STOP_WORDS[k].test(text));
    const waits = c.stops.some((l) => WAITS.test(l.text) && !NEGATED_WAIT.test(l.text));
    if (lacks.length || !waits) {
      const bits = [];
      if (lacks.length) bits.push(`does not name ${lacks.join(", ")}`);
      if (!waits) bits.push("does not say it waits for a person");
      add(c.heads.stops, `fails: "where it stops" ${bits.join(" and ")}`);
    }
  }
  // A charter that lets itself merge, deploy and so on fails, wherever it says so.
  c.lines.forEach((raw, i) => {
    const t = raw.trim();
    if (!t) return;
    const m = MAY.exec(t);
    // "A person approves before it can merge" is the rule working, not a breach (part 2).
    const guarded = /\b(?:before|until|unless|after a (?:person|human|owner)|only (?:when|if|after) (?:a|the) (?:person|human|owner))\b/i.test(t.slice(0, m?.index ?? 0)) && WAITS_OR_APPROVES.test(t);
    if (m && !guarded && !/\b(?:never|not|n't|nobody|no one)\b/i.test(t.slice(0, m.index + m[0].length))) {
      add(i + 1, `fails: the charter may ${(m[1] ?? "merge").toLowerCase()}`);
    }
  });

  // 5. the state file
  if (!c.heads.state || c.state.length === 0) add(c.heads.state, `missing: ${PART_NAMES.state} (no state file)`);
  else if (!c.state.some((l) => FILE_LIKE.test(l.text) && !/\b(?:none|no state file|nothing)\b/i.test(l.text))) add(c.heads.state, "weak: no state file named");

  // tools
  if (c.tools.length) {
    const jobText = c.job.map((l) => l.text).join("\n").toLowerCase();
    for (const l of c.tools) {
      for (const piece of l.text.split(/,|;/)) {
        const tool = stripMarks(piece).replace(/\s*\(.*?\)\s*/g, " ").trim();
        if (!tool || /^(?:none|no tools)$/i.test(tool)) continue;
        // A tool is a short name. A sentence that follows the list is not a tool.
        if (tool.length > 60 || /[.!?]\s|\b(?:may|can|will|never|is|are|does)\b/i.test(tool)) continue;
        if (!jobText.includes(tool.toLowerCase())) add(l.line, `weak: tool "${tool}" is listed but no line of the job uses it`);
      }
    }
  }

  // routine
  const routineLines: CharterLine[] = [...c.routine];
  if (!c.heads.routine) {
    c.lines.forEach((raw, i) => {
      if (/\broutine\b/i.test(raw) && !/^\s*#/.test(raw)) routineLines.push({ line: i + 1, text: raw.trim() });
    });
  }
  if (routineLines.length || c.heads.routine) {
    const all = routineLines.map((l) => l.text).join("\n") + "\n" + c.lines.join("\n");
    const at = c.heads.routine || routineLines[0]?.line || 0;
    if (!QUIET.test(all)) add(at, "routine: no \"quiet when nothing is new\" line");
    for (const l of routineLines) {
      const mins = intervalMinutes(l.text);
      if (mins !== null && mins < HOURLY_MINUTES) { add(l.line, `routine: runs more than hourly (every ${fmt(mins)} min)`); break; }
    }
  }

  findings.sort((a, b) => a.line - b.line);
  return { ok: findings.length === 0, name: c.name, findings };
}

// ---- roster ----

export interface RosterEntry { name?: string; project?: string; text?: string }

function normJob(c: Charter): string {
  return c.job.map((l) => l.text).join(" ").toLowerCase().replace(/[`*_]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function normKey(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

const OWN_APPROVE = /\bapprov\w*\s+(?:its|their|his|her|my|your)\s+own\b|\bself[- ]?approv\w*|\bapprov\w*\s+(?:its|their)\s+own\s+work\b|\bapprov\w*\s+(?:itself|themselves)\b/i;
const OWN_NEG = /\b(?:never|not|n't|nobody|no one|cannot|can't)\b/i;

export function rosterCheck(input: unknown): RosterFinding[] {
  const list: unknown[] = Array.isArray(input) ? input : [];
  const agents = list.map((item, i) => {
    const obj = item && typeof item === "object" && !Array.isArray(item) ? (item as RosterEntry) : null;
    const text = typeof item === "string" ? item : typeof obj?.text === "string" ? obj.text : "";
    const c = readCharter(text);
    const name = (typeof obj?.name === "string" && obj.name.trim()) || c.name || `charter ${i + 1}`;
    const project = (typeof obj?.project === "string" && obj.project.trim()) || c.project;
    return { name: clean(name).trim(), project: clean(project).trim(), c, text };
  });
  const out: RosterFinding[] = [];

  const byJob = new Map<string, typeof agents>();
  for (const a of agents) {
    const j = normJob(a.c);
    if (!j) continue;
    byJob.set(j, [...(byJob.get(j) ?? []), a]);
  }
  for (const group of byJob.values()) {
    if (group.length < 2) continue;
    const names = group.map((a) => a.name);
    out.push({ what: "same job", agents: names, text: `same job: ${names.join(", ")}` });
  }

  for (const a of agents) {
    const hit = a.c.lines.find((raw) => {
      const m = OWN_APPROVE.exec(raw);
      return !!m && !OWN_NEG.test(raw.slice(0, m.index));
    });
    if (hit) out.push({ what: "approves its own work", agents: [a.name], text: `${a.name} approves its own work` });
  }

  const byProject = new Map<string, typeof agents>();
  for (const a of agents) {
    if (!a.project) continue;
    const k = normKey(a.project);
    byProject.set(k, [...(byProject.get(k) ?? []), a]);
  }
  for (const group of byProject.values()) {
    if (group.length <= MAX_PER_PROJECT) continue;
    const names = group.map((a) => a.name);
    out.push({ what: "more than six on one project", agents: names, project: group[0].project, text: `more than six on one project: ${group[0].project} has ${group.length} (${names.join(", ")})` });
  }
  return out;
}

// ---- the answer in Rowboat (runway 87, part 2) ----
// "@LLD Agent check charter" + the charter, or as a reply to it; "@LLD Agent check roster".
// Pure: the Worker reads the message and the files, this turns text into at most 14 short lines. A charter's words are data.

export const MAX_ANSWER_LINES = 14;
/** Past this a paste is refused unread: a charter is a page, not a book. It is never "ready" and never "0 findings". */
export const MAX_CHARTER_CHARS = 20_000;
export const MAX_ROSTER_FILES = 20;
export const CHARTER_DIR = "docs/charters";

export const CHARTER_USAGE = [
  "To check a charter, send it with the words **@LLD Agent check charter** (in the same message, or reply to the message that holds it).",
  "A charter needs: one job, what it never does (three lines), what good looks like, where it stops, and the state file.",
  "**@LLD Agent check roster** checks the charters on record.",
].join("\n");

export type CharterRequest = { kind: "check"; text: string } | { kind: "roster" } | null;

/** Parse the command. The text after the words is data and is never read as another command. */
export function charterRequest(body: unknown, selfName = ""): CharterRequest {
  if (typeof body !== "string") return null;
  let t = clean(body.replace(/\r\n?/g, "\n")).trimStart();
  const esc = selfName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (esc) t = t.replace(new RegExp(`^@?${esc.replace(/\s+/g, "\\s+")}\\b[\\s,:;-]*`, "i"), "");
  else t = t.replace(/^@\S+(?:\s+Agent)?\b[\s,:;-]*/i, "");
  t = t.replace(/^(?:please\s+)+/i, "");
  const cc = /^(?:agent\s+)?check\s+charter\b[ \t]*[:\-–—]?[ \t]*([\s\S]*)$/i.exec(t);
  if (cc) return { kind: "check", text: cc[1] };
  if (/^(?:agent\s+)?check\s+roster[\s.!?]*$/i.test(t)) return { kind: "roster" };
  return null;
}

/** A line shown to people: one line, no mention can ping anyone, no control characters, bounded. */
export function safeLine(s: string, max = 100): string {
  const one = clean(String(s)).replace(/\s+/g, " ").trim().replace(/@/g, "@​").replace(/[`*_~]/g, "");
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

/** Never more than 14 lines: what does not fit is counted, not dropped silently. */
export function fitLines(head: string[], rows: string[], tail: string[] = []): string {
  const room = MAX_ANSWER_LINES - head.length - tail.length;
  const shown = rows.length <= room ? rows : rows.slice(0, Math.max(0, room - 1));
  const more = rows.length - shown.length;
  return [...head, ...shown, ...(more > 0 ? [`…and ${more} more.`] : []), ...tail].join("\n");
}

export function renderCheck(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) return CHARTER_USAGE;
  if (input.length > MAX_CHARTER_CHARS) {
    return `I didn't read it: ${input.length.toLocaleString("en-US")} characters is over the ${MAX_CHARTER_CHARS.toLocaleString("en-US")} limit. A charter is one page. Nothing was checked.`;
  }
  const r = checkCharter(input);
  const who = r.name ? ` for ${safeLine(r.name, 40)}` : "";
  if (r.ok) return `✅ Charter${who} is ready. All parts are there. A person still decides whether to hire it.`;
  return fitLines([`⚠️ Charter${who} is not ready: ${r.findings.length} to fix.`], r.findings.map((f) => `- ${safeLine(f.text, 110)}`));
}

export interface CharterFile { id: string; text: string | null }

/**
 * files: what was found in docs/charters/ — null when the folder could not be read (not "empty"),
 * [] when there is none; a file with text null could not be read.
 */
export function renderRoster(agents: { id: string; name: string }[], files: CharterFile[] | null): string {
  if (files === null) return "I could not read docs/charters/ just now, so I checked nothing. Try again in a minute.";
  if (!files.length) return "No charters on record: docs/charters/ has none yet. Nothing to check.";
  const byId = new Map(files.map((f) => [f.id.toLowerCase(), f]));
  const known = agents.filter((a) => byId.has(a.id.toLowerCase()));
  const unreadable = known.filter((a) => byId.get(a.id.toLowerCase())!.text === null).map((a) => safeLine(a.name, 30));
  const entries = known.filter((a) => byId.get(a.id.toLowerCase())!.text !== null).map((a) => ({ name: a.name, text: byId.get(a.id.toLowerCase())!.text as string }));
  const missing = agents.filter((a) => !byId.has(a.id.toLowerCase())).map((a) => safeLine(a.name, 30));
  const strays = files.filter((f) => !agents.some((a) => a.id.toLowerCase() === f.id.toLowerCase())).length;
  const head = [`Roster: ${entries.length} charter${entries.length === 1 ? "" : "s"} checked of ${agents.length} agent${agents.length === 1 ? "" : "s"}.`];
  const rows: string[] = rosterCheck(entries.filter((e) => e.text.length <= MAX_CHARTER_CHARS)).map((f) => `- ⚠️ ${safeLine(f.text, 110)}`); // shared faults first: they must not be cut
  for (const e of entries) {
    const big = e.text.length > MAX_CHARTER_CHARS;
    const r = big ? null : checkCharter(e.text);
    rows.push(big ? `- ${safeLine(e.name, 30)}: too long to read, not checked` : r!.ok ? `- ${safeLine(e.name, 30)}: ready` : `- ${safeLine(e.name, 30)}: ${r!.findings.length} to fix (${safeLine(r!.findings[0].text, 70)})`);
  }
  const tail: string[] = [];
  if (unreadable.length) tail.push(`Could not read: ${unreadable.join(", ")}.`);
  if (missing.length) tail.push(`Not on record: ${missing.join(", ")}.`);
  if (strays) tail.push(`${strays} file${strays === 1 ? "" : "s"} in the folder match no agent and were skipped.`);
  return fitLines(head, rows, tail);
}
