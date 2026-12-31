// Watch, fix or stop a tool call (runway 133, part 1, #499).
// `run` is pure code: no network, no model, no storage, no clock read. The caller passes `now`.
// Part 2 (#558) adds Harbor's three rules, the 200-record log and the status line below it.

export type HookAction = "stop" | "change" | "note";

export interface ToolCall {
  tool: string;
  args?: Record<string, unknown>;
}

export interface HookRule {
  name: string;
  /** Exact tool name, or "*" for every tool. */
  tool: string;
  reason: string;
  action: HookAction;
  /** Optional guidance for what to do instead when stopping. */
  instead?: string;
  /** Predicate deciding whether this rule applies to `call`. */
  match: (call: ToolCall) => boolean;
  /** Required for action === "change": returns a safer copy of `call`. */
  apply?: (call: ToolCall) => ToolCall;
}

export interface HookRecord {
  tool: string;
  rule: string;
  outcome: "allow" | "changed" | "stop";
  time: number | "not on record";
}

export interface HookResult {
  status: "ok" | "could not read";
  outcome: "allow" | "changed" | "stop";
  call: ToolCall;
  rule: string;
  reason: string;
  instead: string | null;
  changes: string[];
  notes: string[];
  /** Names of the note rules that matched (the notes hold name and reason). */
  noted: string[];
  record: HookRecord;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function cleanName(v: unknown, fallback = "unknown"): string {
  if (typeof v !== "string") return fallback;
  const s = v
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function cloneCall(call: ToolCall): ToolCall {
  const args: Record<string, unknown> = {};
  if (call.args && typeof call.args === "object" && !Array.isArray(call.args)) {
    for (const [k, v] of Object.entries(call.args)) {
      args[k] = v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v;
    }
  }
  return { tool: cleanName(call.tool, "unknown"), args };
}

function normalizePathStr(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

function isPathWidened(before: string, after: string): boolean {
  const b = normalizePathStr(before);
  const a = normalizePathStr(after);
  if (a === b) return false;
  if (a.split("/").includes("..") || /[*?]/.test(a)) return true;
  if (b === "." || b === "./") return a.startsWith("/") || a.startsWith("~");
  // Only the same place or somewhere inside it is no wider. A sibling or an unrelated folder is.
  return !a.startsWith(b === "/" ? "/" : `${b}/`);
}

/**
 * Verify a change rule did NOT add a write, widen a path, or remove a dry run.
 * Returns a plain reason string if unsafe, or null if safe.
 */
export function checkChangeSafety(before: ToolCall, after: ToolCall): string | null {
  if (before.tool !== after.tool) return "change swapped the tool";
  const bArgs = before.args ?? {};
  const aArgs = after.args ?? {};
  for (const k of ["dryRun", "dry_run", "dry-run"]) if (bArgs[k] === true && aArgs[k] !== true) return `change removed ${k}`;
  for (const k of ["force", "overwrite", "delete", "recursive", "yes"]) if (!bArgs[k] && aArgs[k]) return `change turned on ${k}`;
  if (bArgs.write !== true && aArgs.write === true) return "change added write access";
  if (bArgs.readonly === true && aArgs.readonly !== true) return "change removed readonly";
  if (typeof aArgs.mode === "string" && /write|rw|append/i.test(aArgs.mode) && aArgs.mode !== bArgs.mode) {
    return "change added write mode";
  }
  if (
    typeof aArgs.method === "string" &&
    WRITE_METHODS.has(aArgs.method.toUpperCase()) &&
    aArgs.method !== bArgs.method
  ) {
    return "change switched to a write HTTP method";
  }
  for (const key of ["path", "file", "dir", "folder", "target", "root", "cwd"]) {
    const bv = bArgs[key];
    const av = aArgs[key];
    if (typeof bv === "string" && typeof av !== "string") return `change removed ${key}, so it could reach everywhere`;
    if (typeof bv === "string" && typeof av === "string" && isPathWidened(bv, av)) {
      return `change widened ${key} from "${bv}" to "${av}"`;
    }
  }
  return null;
}

/** Validate and freeze a list of hook rules. Refuses any rule missing name or reason. */
export function makeHooks(rules: unknown): readonly HookRule[] {
  if (!Array.isArray(rules)) throw new Error("makeHooks: rules must be an array");
  const validated: HookRule[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i] as Partial<HookRule> | null | undefined;
    if (!r || typeof r !== "object") throw new Error(`makeHooks: rule ${i + 1} is not an object`);
    const name = typeof r.name === "string" ? r.name.trim() : "";
    if (!name) throw new Error(`makeHooks: rule ${i + 1} has no name`);
    if (seenNames.has(name)) throw new Error(`makeHooks: duplicate rule name "${name}"`);
    seenNames.add(name);
    const reason = typeof r.reason === "string" ? r.reason.trim() : "";
    if (!reason) throw new Error(`makeHooks: rule "${name}" has no reason`);
    const tool = typeof r.tool === "string" && r.tool.trim() ? r.tool.trim() : "*";
    if (r.action !== "stop" && r.action !== "change" && r.action !== "note") {
      throw new Error(`makeHooks: rule "${name}" has invalid action`);
    }
    if (typeof r.match !== "function") throw new Error(`makeHooks: rule "${name}" has no match function`);
    if (r.action === "change" && typeof r.apply !== "function") {
      throw new Error(`makeHooks: change rule "${name}" has no apply function`);
    }
    validated.push(
      Object.freeze({
        name,
        tool,
        reason,
        action: r.action,
        instead: typeof r.instead === "string" ? r.instead.trim() : undefined,
        match: r.match,
        apply: r.apply,
      }),
    );
  }
  return Object.freeze(validated);
}

/** Build a safe audit record with NO contents, NO arguments, and NO keys. */
export function record(
  call: ToolCall | { tool?: string } | null | undefined,
  result: { outcome: "allow" | "changed" | "stop"; rule: string },
  now?: number,
): HookRecord {
  const time = typeof now === "number" && Number.isFinite(now) ? now : "not on record";
  return {
    tool: cleanName(call?.tool, "unknown"),
    rule: cleanName(result.rule, "none"),
    outcome: result.outcome,
    time,
  };
}

/**
 * Evaluate hooks against `call`.
 * - Stop wins over change.
 * - Changes run in list order, each at most once.
 * - Any unsafe change stops the call.
 * - Any rule that throws stops the call and names the broken rule.
 * - A tool with no matching rule passes and is noted.
 */
export function run(call: unknown, hooks: readonly HookRule[], now?: number): HookResult {
  if (
    !call ||
    typeof call !== "object" ||
    Array.isArray(call) ||
    typeof (call as ToolCall).tool !== "string" ||
    !(call as ToolCall).tool.trim()
  ) {
    const fallbackCall: ToolCall = { tool: "unknown", args: {} };
    return {
      status: "could not read",
      outcome: "stop",
      call: fallbackCall,
      rule: "could not read",
      reason: "tool call could not be read",
      instead: "fix the call shape before retrying",
      changes: [],
      notes: [],
      noted: [],
      record: record(fallbackCall, { outcome: "stop", rule: "could not read" }, now),
    };
  }

  const unreadable = (rule: string, reason: string, instead: string): HookResult => {
    const c: ToolCall = { tool: cleanName((call as ToolCall).tool), args: {} };
    return { status: "could not read", outcome: "stop", call: c, rule, reason, instead, changes: [], notes: [], noted: [], record: record(c, { outcome: "stop", rule }, now) };
  };
  // Rules that did not load are not "no rules": nothing passes until they do.
  if (!Array.isArray(hooks)) return unreadable("rules could not be read", "the rules could not be read", "load the rules, then try again");
  let original: ToolCall;
  try {
    original = cloneCall(call as ToolCall);
  } catch {
    return unreadable("could not read", "tool call could not be read", "fix the call shape before retrying");
  }
  let current = cloneCall(original);
  const rules: readonly HookRule[] = hooks;
  const changes: string[] = [];
  const notes: string[] = [];
  const noted: string[] = [];
  let matchedAny = false;

  const stopped = (rule: HookRule, reason: string, instead: string | null): HookResult => ({
    status: "ok",
    outcome: "stop",
    call: original,
    rule: rule.name,
    reason,
    instead,
    changes,
    notes,
    noted,
    record: record(current, { outcome: "stop", rule: rule.name }, now),
  });

  // Stop wins over change: a matching stop rule anywhere in the list beats every change.
  // Checked again after the changes, so a change cannot turn a call into one that a rule forbids.
  const stopCheck = (): HookResult | null => {
  for (const rule of rules) {
    if (rule.action !== "stop") continue;
    if (rule.tool !== "*" && rule.tool !== current.tool) continue;
    let hit = false;
    try {
      hit = Boolean(rule.match(cloneCall(current)));
    } catch {
      return stopped(
        rule,
        `rule "${rule.name}" threw an error while checking the call`,
        rule.instead ?? "fix the broken rule before running this tool",
      );
    }
    if (hit) return stopped(rule, rule.reason, rule.instead ?? null);
  }
    return null;
  };
  const first = stopCheck();
  if (first) return first;

  for (const rule of rules) {
    if (rule.action === "stop") continue;
    if (rule.tool !== "*" && rule.tool !== current.tool) continue;
    let hit = false;
    try {
      hit = Boolean(rule.match(cloneCall(current)));
    } catch {
      return stopped(
        rule,
        `rule "${rule.name}" threw an error while checking the call`,
        rule.instead ?? "fix the broken rule before running this tool",
      );
    }
    if (!hit) continue;
    matchedAny = true;
    if (rule.action === "note") {
      notes.push(`${rule.name}: ${rule.reason}`);
      noted.push(rule.name);
      continue;
    }
    let proposed: ToolCall;
    try {
      proposed = cloneCall(rule.apply!(cloneCall(current)));
    } catch {
      return stopped(
        rule,
        `rule "${rule.name}" threw an error while changing the call`,
        rule.instead ?? "fix the broken rule before running this tool",
      );
    }
    const unsafe = checkChangeSafety(current, proposed);
    if (unsafe) {
      return stopped(
        rule,
        `unsafe change rejected (${unsafe})`,
        "change rules may only make a call safer or tidier",
      );
    }
    current = proposed;
    changes.push(rule.name);
  }

  if (changes.length > 0) {
    const after = stopCheck();
    if (after) return after;
  }

  if (!matchedAny) notes.push(`no rule for tool "${current.tool}"`);
  const outcome = changes.length > 0 ? "changed" : "allow";
  const topRule = changes.length > 0 ? changes[changes.length - 1]! : "none";
  const reason =
    changes.length > 0
      ? `changed by ${changes.join(", ")}`
      : matchedAny
        ? "allowed after rule notes"
        : `no rule for tool "${current.tool}"`;
  return {
    status: "ok",
    outcome,
    call: current,
    rule: topRule,
    reason,
    instead: null,
    changes,
    notes,
    noted,
    record: record(current, { outcome, rule: topRule }, now),
  };
}

// ── Part 2 (#558): Harbor's own rules, the log and the status line ─────────────────────────────────

/** Tool names that look like a write. mcp.ts's read-only rule uses this same list. */
export const WRITE_WORDS = /(^|[_\-.])(create|update|delete|remove|add|send|post|publish|write|set|edit|move|archive|invite|upload|run|execute|deploy|merge|close|reply|comment)([_\-.]|$)/i;

const MAX_DEPTH = 200;
/** Every string in the args (values, and keys), in order. Too deep or too wide to read throws, so the rule that called it stops the call. */
function strings(args: unknown): { values: string[]; keys: string[] } {
  const values: string[] = [];
  const keys: string[] = [];
  const stack: Array<[unknown, number]> = [[args, 0]];
  let seen = 0;
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (d > MAX_DEPTH) throw new Error("values nested too deep to check");
    if (++seen > 100_000) throw new Error("too many values to check");
    if (typeof v === "string") values.push(v);
    else if (Array.isArray(v)) for (let i = v.length - 1; i >= 0; i--) stack.push([v[i], d + 1]);
    else if (v && typeof v === "object") {
      const e = Object.entries(v);
      for (let i = e.length - 1; i >= 0; i--) { keys.push(e[i]![0]); stack.push([e[i]![1], d + 1]); }
    }
  }
  return { values, keys };
}

const SECRET_SHAPES: RegExp[] = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /AKIA[0-9A-Z]{16}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /rbk_[A-Za-z0-9]{12,}/,
];
/** "password: abc123..." in one value. The word after it must look made up (letters and digits), so a question about passwords is not a password. */
const LABELLED = /(?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*["']?(?=[^\s"']*\d)(?=[^\s"']*[A-Za-z])[^\s"']{12,}/i;
/** An argument that is named for a key and holds one. Page tokens are not in the list: they are how lists are read on. */
const NAMED = /"(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|passw(?:or)?d|secret)":"(?=[^"]*\d)[^"\s]{12,}"/i;

/** True when the call's values hold a key or token, also when it is split over values that sit next to each other. */
export function holdsSecret(args: unknown): boolean {
  const { values, keys } = strings(args);
  const looks = (s: string) => SECRET_SHAPES.some((re) => re.test(s));
  return [...values, ...keys].some((s) => looks(s) || LABELLED.test(s)) || NAMED.test(JSON.stringify(args) ?? "") || looks(values.join("")) || looks(values.join(" ").replace(/\s+/g, ""));
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/;
const PHONE = /(?:\+?\d[\d\s().-]{7,}\d)/g;
/** True when a value holds an email address or a phone number (7 to 15 digits, with the usual spacing). */
export function holdsPerson(args: unknown): boolean {
  const { values } = strings(args);
  const phone = (m: string) => { const n = m.replace(/\D/g, "").length; return n >= 10 && n <= (/^\d+$/.test(m) ? 11 : 15); }; // a long bare number is an id
  return values.some((s) => EMAIL.test(s) || (s.replace(/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}(?::?\d{2}){0,2})?/g, " ").match(PHONE) ?? []).some(phone));
}

const harborRules = (): readonly HookRule[] =>
  makeHooks([
    {
      name: "secret-in-call", tool: "*", action: "stop",
      reason: "the call holds a key or token",
      instead: "remove it and call again; Harbor adds sign-in itself",
      match: (c: ToolCall) => holdsSecret(c.args),
    },
    {
      name: "personal-data", tool: "*", action: "note",
      reason: "the call carries a person's email or phone number",
      match: (c: ToolCall) => holdsPerson(c.args),
    },
    {
      name: "can-change-things", tool: "*", action: "note",
      reason: "the tool can change things",
      match: (c: ToolCall) => WRITE_WORDS.test(c.tool),
    },
  ]);

/** Harbor's rules, written here and nowhere else. null means they could not be built: `run` then stops every call. */
export const HARBOR_HOOKS: readonly HookRule[] | null = (() => { try { return harborRules(); } catch { return null; } })();

/** The words a stop sends back to the agent: the rule, the reason, and what to do instead. Never empty. */
export function stopText(res: HookResult, tool: string): string {
  const what = res.instead ?? "change the call so the rule no longer applies";
  return `Harbor stopped ${cleanName(tool)} before it ran. Rule: ${res.rule}. Why: ${res.reason}. Instead: ${what}.`;
}

/**
 * The one door for a Harbor tool call. Never throws: a rule that cannot be read, or a failure in `run` itself, is a stop.
 * The record names the stop rule, or the note rules that matched.
 */
export function inspect(call: unknown, hooks: readonly HookRule[] | null | undefined = HARBOR_HOOKS, now?: number): HookResult {
  let res: HookResult;
  try {
    res = run(call, hooks as readonly HookRule[], now);
  } catch {
    const c: ToolCall = { tool: cleanName((call as ToolCall | null)?.tool), args: {} };
    return { status: "could not read", outcome: "stop", call: c, rule: "hooks failed", reason: "the hooks could not run", instead: "try again; if it repeats, tell a person", changes: [], notes: [], noted: [], record: record(c, { outcome: "stop", rule: "hooks failed" }, now) };
  }
  if (res.outcome === "allow" && res.noted.length) res = { ...res, record: record(res.call, { outcome: "allow", rule: res.noted.join("+") }, now) };
  return res;
}

// The log: the newest 200 records, never a value. One key, changed inside a transaction so two calls at once both land.
export const LOG_KEY = "hook:log";
export const LOG_MAX = 200;
const WEEK = 7 * 24 * 3600 * 1000;
export interface HookStore {
  transaction<R>(fn: (tx: { get<T = unknown>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> }) => Promise<R>): Promise<R>;
}
export interface HookReadStore { get<T = unknown>(k: string): Promise<T | undefined> }

function cleanRecord(r: unknown): HookRecord | null {
  if (!r || typeof r !== "object") return null;
  const x = r as Partial<HookRecord>;
  if (x.outcome !== "allow" && x.outcome !== "changed" && x.outcome !== "stop") return null;
  return { tool: cleanName(x.tool), rule: cleanName(x.rule, "none"), outcome: x.outcome, time: typeof x.time === "number" && Number.isFinite(x.time) ? x.time : "not on record" };
}

/** Add one record and keep the newest 200. Rebuilds each record from its four fields, so nothing else can ride along. */
export async function addRecord(store: HookStore, rec: HookRecord): Promise<void> {
  const clean = cleanRecord(rec);
  if (!clean) throw new Error("not a hook record");
  await store.transaction(async (tx) => {
    const old = await tx.get<unknown>(LOG_KEY);
    // A log that cannot be read is replaced by the new record alone only when it is missing; a damaged one is kept apart, never overwritten blind.
    if (old !== undefined && !Array.isArray(old)) throw new Error("hook log could not be read");
    const list = ((old as unknown[] | undefined) ?? []).map(cleanRecord).filter((r): r is HookRecord => r !== null);
    list.push(clean);
    await tx.put(LOG_KEY, list.slice(-LOG_MAX));
  });
}

/** What is covered, said first so a quiet week is not read as "everything is watched". */
export const COVERAGE = "tool calls Harbor itself makes to connected tool servers; calls made inside Grok, Gemini or the builder are not covered";

/** The one line for "@LLD Agent status". Three answers kept apart: could not read, nothing on record, and counts. */
export async function hookLine(store: HookReadStore, now: number = Date.now()): Promise<string> {
  const head = `Tool hooks (${COVERAGE}):`;
  let log: unknown;
  try { log = await store.get(LOG_KEY); } catch { return `${head} could not read the log.`; }
  if (log === undefined) return `${head} no calls on record yet.`;
  if (!Array.isArray(log)) return `${head} could not read the log.`;
  const rows = log.map(cleanRecord).filter((r): r is HookRecord => r !== null);
  const damaged = log.length - rows.length;
  const inWeek = rows.filter((r) => typeof r.time === "number" && r.time >= now - WEEK && r.time <= now);
  const stops = inWeek.filter((r) => r.outcome === "stop");
  const noted = inWeek.filter((r) => r.outcome === "allow" && r.rule !== "none").length;
  const noTime = rows.filter((r) => r.time === "not on record").length;
  const byRule = new Map<string, number>();
  for (const r of stops) byRule.set(r.rule, (byRule.get(r.rule) ?? 0) + 1);
  const top = [...byRule.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([k, n]) => `${k} ×${n}`);
  const oldest = rows.find((r) => typeof r.time === "number");
  const cut = rows.length >= LOG_MAX && oldest && typeof oldest.time === "number" && oldest.time >= now - WEEK; // the log is full and still reaches into this week
  const parts = [`${cut ? "at least " : ""}${stops.length} stop${stops.length === 1 ? "" : "s"} this week${top.length ? ` (${top.join(", ")})` : ""}`, `${noted} noted`];
  if (noTime) parts.push(`${noTime} with no time on record`);
  if (damaged) parts.push(`${damaged} unreadable record${damaged === 1 ? "" : "s"}`);
  return `${head} ${parts.join(" · ")}.`;
}
