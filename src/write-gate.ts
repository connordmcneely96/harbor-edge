// The rule sits where the write happens (runway 187, part 1).
// Pure code: no network, no model, no clock. The caller passes the time in. Nothing in Harbor calls it yet.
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
