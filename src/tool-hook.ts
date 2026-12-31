// Watch, fix or stop a tool call (runway 133, part 1, #499).
// Pure code: no network, no model, no storage, no clock read. The caller passes `now`.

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
      record: record(fallbackCall, { outcome: "stop", rule: "could not read" }, now),
    };
  }

  const unreadable = (rule: string, reason: string, instead: string): HookResult => {
    const c: ToolCall = { tool: cleanName((call as ToolCall).tool), args: {} };
    return { status: "could not read", outcome: "stop", call: c, rule, reason, instead, changes: [], notes: [], record: record(c, { outcome: "stop", rule }, now) };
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
    record: record(current, { outcome, rule: topRule }, now),
  };
}
