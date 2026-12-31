// The rule sits where the write happens (runway 187, part 1).
// Pure code: no network, no model. The caller passes the time in (the watch at the end defaults to the clock). `gh()` in src/intake.ts calls the watch.
// For writes Harbor itself makes. Commands are src/command-rules.ts, tool servers are src/tool-gate.ts, calls to them src/tool-hook.ts.
// Order: deny, then ask, then allow. What no rule names is denied. A tool's own description, a name or a message never decides.

export interface Write { action: string; target: string; content?: string; version?: string | number; force?: boolean; describes?: string }
/** The caller of this code proves who it is: `kind` comes from the sign-in, never from a name in a message. */
export interface Caller { id: string; kind: "person" | "agent" | "script" | "check"; atScreen?: boolean; name?: string }
/** `action` and `target` match whole; a target may end in "*" for everything that starts with it. */
export interface Rule { effect: "deny" | "ask" | "allow"; action: string; target: string }
export interface Policy { rules: Rule[] }
/** A yes for one exact write. `seen` is what `sealOf` gave for the write that was shown. */
export interface Yes { id: string; by: string; byKind: "person"; seen: string; until: number }
export type Answer = {
  answer: "deny" | "ask" | "allow"; why: string;
  /** What a person is shown: the exact target and what would change. */
  shows?: { action: string; target: string; change: string; seal: string };
  /** On an allow that used a yes: the caller must mark this yes used, in the same step as the write. */
  uses?: string;
};

const FINAL = /^(?:delete|remove|purge|destroy|drop|wipe|erase|send|publish|post|email|pay|buy|refund|transfer|revoke|rotate|suspend|close|merge|deploy)$/;
/** Can't be undone: the first word of the action, or any word of it ("issue.delete", "delete_repo", "bulk-send"). */
export const cantUndo = (action: unknown): boolean => typeof action === "string" && action.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).some((w) => FINAL.test(w) || FINAL.test(w.replace(/s$/, "")));

const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= 2000;
// A hidden or look-alike character in a target could show one thing and change another.
const odd = (v: string) => /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/u.test(v) || v !== v.normalize("NFC") || v !== v.trim();

/** The exact write as one string: action, target, version and content. Any change to one of them is another write. */
export const sealOf = (w: Write): string => JSON.stringify([w.action, w.target, w.version ?? null, typeof w.version, w.content ?? null]);

function readPolicy(p: unknown): Rule[] | null {
  const rules = (p as Policy | null)?.rules;
  if (!Array.isArray(rules)) return null;
  return rules.every((r) => r && ["deny", "ask", "allow"].includes(r.effect) && str(r.action) && str(r.target) && !r.target.slice(0, -1).includes("*")) ? rules : null;
}
const hits = (r: Rule, w: Write): boolean => (r.action === "*" || r.action === w.action) && (r.target.endsWith("*") ? !w.target.split(/[/\\]/).includes("..") && w.target.startsWith(r.target.slice(0, -1)) : r.target === w.target);

/**
 * `used` are the yeses already spent. The caller reads and writes them in one step, or two writes at once could share a yes.
 */
export function judgeWrite(write: unknown, caller: unknown, policy: unknown, opts: { yes?: Yes | null; used?: readonly string[]; now?: number; versionNow?: string | number | null } = {}): Answer {
  const w = write as Write, c = caller as Caller;
  const deny = (why: string): Answer => ({ answer: "deny", why });
  if (!w || !str(w.action) || !str(w.target) || (w.content !== undefined && typeof w.content !== "string") || (w.version !== undefined && !["string", "number"].includes(typeof w.version))) return deny("the write can't be read");
  if (odd(w.action) || odd(w.target)) return deny("the action or target holds hidden or odd characters");
  if (!c || !str(c.id) || !["person", "agent", "script", "check"].includes(c.kind)) return deny("it is not known who is asking");
  const rules = readPolicy(policy);
  if (!rules) return deny("the rules can't be read, so nothing may be written");
  const mine = rules.filter((r) => hits(r, w));
  if (!mine.length) return deny("no rule names this write");
  if (mine.some((r) => r.effect === "deny")) return deny("a rule says no");

  const final = cantUndo(w.action), seal = sealOf(w);
  const shows = { action: w.action, target: w.target, change: w.content === undefined ? (final ? "this can't be undone" : "no content given") : w.content.length > 1000 ? `${w.content.slice(0, 1000)}… (${w.content.length} characters)` : w.content, seal };
  if (final && !(c.kind === "person" && c.atScreen === true)) return { answer: "deny", why: "this can't be undone, so only a person at a screen may do it", shows };
  if (opts.versionNow !== undefined && opts.versionNow !== w.version) return { answer: "deny", why: "the target changed since this write was made: read it again", shows };
  if (!final && !mine.some((r) => r.effect === "ask")) return { answer: "allow", why: "a rule allows it" };

  const y = opts.yes, ask = (why: string): Answer => ({ answer: "ask", why, shows });
  if (!y) return ask(final ? "this can't be undone" : "a rule asks for a yes first");
  if (!str(y.id) || !str(y.by) || y.byKind !== "person") return ask("the yes isn't from a person");
  if (y.seen !== seal) return ask("the yes was for something else, or it changed since");
  if (typeof opts.now !== "number" || !Number.isFinite(opts.now) || typeof y.until !== "number" || !Number.isFinite(y.until)) return ask("it can't be told if the yes still counts");
  if (opts.now >= y.until) return ask("the yes is too old");
  if (!Array.isArray(opts.used)) return ask("it can't be told if the yes was used before");
  if (opts.used.includes(y.id)) return ask("the yes was already used");
  return { answer: "allow", why: `${y.by} said yes to exactly this`, uses: y.id };
}

export interface Event { id?: string; from?: string; signature?: "ok" | "failed" | "could not check" | null }
export interface HookCount { accepted: number; failed: number; unsigned: number; unchecked: number }
export const noHooks = (): HookCount => ({ accepted: 0, failed: 0, unsigned: 0, unchecked: 0 });
/** Only a checked signature lets an outside event in. Every other one is dropped and counted by its reason. The caller checks the signature. */
export function hookOk(event: unknown, count: HookCount = noHooks()): { ok: boolean; why: string; count: HookCount } {
  const s = event && typeof event === "object" ? (event as Event).signature : undefined;
  if (s === "ok") return { ok: true, why: "signature checked", count: { ...count, accepted: count.accepted + 1 } };
  if (s === "failed") return { ok: false, why: "dropped: the signature is wrong", count: { ...count, failed: count.failed + 1 } };
  if (s === "could not check") return { ok: false, why: "dropped: the signature couldn't be checked", count: { ...count, unchecked: count.unchecked + 1 } };
  return { ok: false, why: "dropped: no signature result", count: { ...count, unsigned: count.unsigned + 1 } };
}
/** One line. Dropped events are never told as "nothing arrived". */
export function hookLine(c: HookCount | null | undefined): string {
  if (!c) return "Outside events: not on record.";
  const dropped = c.failed + c.unsigned + c.unchecked;
  if (!c.accepted && !dropped) return "Outside events: nothing arrived.";
  return `Outside events: ${c.accepted} let in, ${dropped} dropped${dropped ? ` (${c.failed} wrong signature, ${c.unsigned} without one, ${c.unchecked} not checked)` : ""}.`;
}

// ── Watch only (runway 187, part 2) ─────────────────────────────────────────────────────────────────────────────────
// Every write Harbor makes on GitHub goes through `gh()` in src/intake.ts. Just before it, `watchWrite` names the write, asks
// `judgeWrite` and records the answer. Nothing is stopped: the answer is only counted. The record holds the kind, the target and
// the answer, never a title, a comment, a file's words or a key. Nothing in here throws, waits or repeats a write.

/** The one list of what Harbor does on GitHub today. A kind of write not named here is counted as "no rule names this". */
export const WRITE_RULES: Policy = { rules: [
  { effect: "allow", action: "issue.create", target: "*" },
  { effect: "allow", action: "issue.comment", target: "*" },
  { effect: "allow", action: "comment.edit", target: "*" },
  { effect: "allow", action: "issue.label", target: "*" },
  { effect: "allow", action: "issue.unlabel", target: "*" }, // a label can be put back, so this is not "remove"
  { effect: "allow", action: "issue.update", target: "*" },
  { effect: "allow", action: "issue.done", target: "*" }, // closing an issue: anyone can open it again, so it isn't named "close", which counts as final
  { effect: "allow", action: "file.write", target: "*" },
  { effect: "allow", action: "pr.merge", target: "*" }, // judgeWrite allows it only for a person at a screen
  { effect: "allow", action: "workflow.dispatch", target: "*" },
  { effect: "allow", action: "run.cancel", target: "*" },
] };
/** Every action the rules name, for the test that reads the code. */
export const NAMED_ACTIONS = WRITE_RULES.rules.map((r) => r.action);

export interface NamedWrite { write: Write; caller: Caller }
const HARBOR: Caller = { id: "harbor", kind: "script" };
const TAP: Caller = { id: "member-tap", kind: "person", atScreen: true };
const unseen = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/**
 * Name one GitHub write from its method and path. A path no rule names comes back as `other.<method>`, which judgeWrite denies.
 * `body` is read only for a close; its words never leave this function. The merge call is made only from a member's tap.
 */
export function nameWrite(method: string, path: string, body?: unknown): NamedWrite {
  const m = String(method).toUpperCase(), p = String(path).split("?")[0]!;
  const r = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(p);
  const w = (action: string, target: string, caller: Caller = HARBOR): NamedWrite => ({ write: { action, target }, caller });
  if (r) {
    const repo = unseen(r[1]!), rest = r[2]!;
    let x: RegExpExecArray | null;
    if (m === "POST" && rest === "issues") return w("issue.create", repo);
    if (m === "POST" && (x = /^issues\/(\d+)\/comments$/.exec(rest))) return w("issue.comment", `${repo}#${x[1]}`);
    if (m === "PATCH" && (x = /^issues\/comments\/(\d+)$/.exec(rest))) return w("comment.edit", `${repo}#comment-${x[1]}`);
    if (m === "POST" && (x = /^issues\/(\d+)\/labels$/.exec(rest))) return w("issue.label", `${repo}#${x[1]}`);
    if (m === "DELETE" && (x = /^issues\/(\d+)\/labels\/[^/]+$/.exec(rest))) return w("issue.unlabel", `${repo}#${x[1]}`);
    if (m === "PATCH" && (x = /^issues\/(\d+)$/.exec(rest))) return w((body as { state?: unknown } | null | undefined)?.state === "closed" ? "issue.done" : "issue.update", `${repo}#${x[1]}`);
    if (m === "PUT" && (x = /^contents\/(.+)$/.exec(rest))) return w("file.write", `${repo}/${unseen(x[1]!)}`);
    if (m === "PUT" && (x = /^pulls\/(\d+)\/merge$/.exec(rest))) return w("pr.merge", `${repo}#${x[1]}`, TAP);
    if (m === "POST" && rest === "dispatches") return w("workflow.dispatch", repo);
    if (m === "POST" && (x = /^actions\/runs\/(\d+)\/cancel$/.exec(rest))) return w("run.cancel", `${repo}#run-${x[1]}`);
  }
  return w(`other.${m.toLowerCase().replace(/[^a-z]/g, "") || "write"}`, unseen(p).slice(0, 120) || "unknown");
}

export interface WatchSql { exec(q: string, ...a: unknown[]): { toArray(): Record<string, unknown>[] } }
export const WEEK_MS = 7 * 86_400_000;
let saveFailures = 0; // since this copy of Harbor started; a record that could not be saved is told, never taken as "none"
export const failedSaves = (): number => saveFailures;
export const resetFailedSaves = (): void => { saveFailures = 0; };

export function ensureWatch(sql: WatchSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS write_watch (at INTEGER, action TEXT, target TEXT, answer TEXT, why TEXT)");
  sql.exec("CREATE INDEX IF NOT EXISTS write_watch_at ON write_watch(at)");
  sql.exec("CREATE TABLE IF NOT EXISTS hook_watch (at INTEGER, outcome TEXT)");
  sql.exec("CREATE INDEX IF NOT EXISTS hook_watch_at ON hook_watch(at)");
}
/**
 * Name the write, judge it, record the answer. Synchronous and total: it returns nothing and throws nothing, so the write that
 * follows is never stopped, slowed or repeated by it. Watch only: the answer is never used to hold the write back.
 */
export function watchWrite(sql: WatchSql, method: string, path: string, body?: unknown, now: number = Date.now()): void {
  try {
    const { write, caller } = nameWrite(method, path, body); let a = judgeWrite(write, caller, WRITE_RULES);
    // The merge route runs only on a member's own tap, for the commit they were shown (src/merge.ts): that tap is the yes.
    if (a.answer === "ask" && write.action === "pr.merge" && caller.kind === "person") a = { ...a, answer: "allow", why: "a person's own tap" };
    // A file's name can hold a title, so the record keeps its folder only.
    const target = write.action === "file.write" ? write.target.replace(/\/[^/]*$/, "/") : write.target;
    ensureWatch(sql);
    sql.exec("INSERT INTO write_watch (at, action, target, answer, why) VALUES (?, ?, ?, ?, ?)", now, write.action.slice(0, 40), target.slice(0, 120), a.answer, a.why.slice(0, 100));
    if (Math.random() < 0.02) { sql.exec("DELETE FROM write_watch WHERE at < ?", now - 4 * WEEK_MS); sql.exec("DELETE FROM hook_watch WHERE at < ?", now - 4 * WEEK_MS); }
  } catch { saveFailures++; }
}
/** A signed event was let in or dropped: count it by its reason. Never throws. */
export function watchHook(sql: WatchSql, event: unknown, now: number = Date.now()): void {
  try {
    const r = hookOk(event), s = (event && typeof event === "object" ? (event as Event).signature : undefined);
    const outcome = r.ok ? "accepted" : s === "failed" ? "failed" : s === "could not check" ? "unchecked" : "unsigned";
    ensureWatch(sql);
    sql.exec("INSERT INTO hook_watch (at, outcome) VALUES (?, ?)", now, outcome);
  } catch { saveFailures++; }
}

const num = (v: unknown): number | null => { const n = Number(v); return v !== null && v !== undefined && Number.isFinite(n) ? n : null; };
/** The status line. "Could not read" (storage said no), "not on record" (never written) and "none this week" are told apart. */
export function writeWatchLine(sql: WatchSql, now: number = Date.now()): string {
  const head = "Write watch (watch only, nothing is stopped):", since = now - WEEK_MS;
  const lost = saveFailures ? ` ⚠ ${saveFailures} record${saveFailures === 1 ? "" : "s"} could not be saved since the last restart, so the counts may be low.` : "";
  try {
    const have = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('write_watch','hook_watch')").toArray().length;
    if (have < 2) return `${head} not on record yet.${lost}`;
    const q = (s: string, ...a: unknown[]) => num(sql.exec(s, ...a).toArray()[0]?.n);
    const all = q("SELECT COUNT(*) AS n FROM write_watch WHERE at > ?", since), noRule = q("SELECT COUNT(*) AS n FROM write_watch WHERE at > ? AND answer = 'deny' AND why LIKE 'no rule%'", since), other = q("SELECT COUNT(*) AS n FROM write_watch WHERE at > ? AND answer != 'allow'", since);
    if (all === null || noRule === null || other === null) return `${head} could not read the count.${lost}`;
    const names = sql.exec("SELECT action, target, COUNT(*) AS n FROM write_watch WHERE at > ? AND answer != 'allow' GROUP BY action, target ORDER BY n DESC, action, target LIMIT 3", since).toArray().map((r) => `${r.action} on ${r.target}${Number(r.n) > 1 ? ` (${r.n} times)` : ""}`);
    const hooks = (outcome: string) => q("SELECT COUNT(*) AS n FROM hook_watch WHERE at > ? AND outcome = ?", since, outcome);
    const c = { accepted: hooks("accepted"), failed: hooks("failed"), unsigned: hooks("unsigned"), unchecked: hooks("unchecked") }; const k: HookCount = { accepted: c.accepted ?? 0, failed: c.failed ?? 0, unsigned: c.unsigned ?? 0, unchecked: c.unchecked ?? 0 }; // k is used only after the null check below
    if (c.accepted === null || c.failed === null || c.unsigned === null || c.unchecked === null) return `${head} ${all} writes seen. Outside events: could not read.${lost}`;
    const writes = all === 0 ? "no writes seen this week" : `${all} writes seen this week, ${noRule} no rule names${other > noRule ? `, ${other - noRule} more would be refused` : ""}${names.length ? ` (${names.join(", ")})` : ""}`;
    return `${head} ${writes}. ${k.accepted + k.failed + k.unsigned + k.unchecked === 0 ? "Outside events: none let in this week." : hookLine(k)} (Events turned away before they reach Harbor are not counted here yet.)${lost}`;
  } catch { return `${head} could not read it.${lost}`; }
}
