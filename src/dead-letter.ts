// A failed send is tried again at sensible times, then kept aside with its reason (runway 192, part 1).
// Pure code: no network, no model, no clock and no dice. The caller passes the time and a random number from 0 up to 1.
// Outcome words are the outbox's own: "refused" did not happen, "unknown" may have happened. Nothing in Harbor calls this yet.
import { outcomeOf } from "./outbox";
import { scrub } from "./attempts";

export const FIRST_WAIT_MS = 30_000;
export const LONGEST_WAIT_MS = 6 * 3_600_000;
/** An answer may ask us to wait, but not for ever: longer than this and a person hears about it. */
export const LONGEST_ASKED_MS = 24 * 3_600_000;

export interface Failure { status?: number; retryAfterMs?: number; message?: string }
export interface Caps { maxTries: number; firstMs?: number; longestMs?: number }
export type Plan =
  | { do: "retry"; at: number; waitMs: number; why: string }
  | { do: "look first"; why: string }
  | { do: "park"; why: string };

const text = (e: unknown): string => (typeof e === "string" ? e : e instanceof Error ? e.message : String((e as Failure | null)?.message ?? ""));
const statusOf = (e: unknown): number | null => {
  const s = (e as Failure | null)?.status; if (typeof s === "number" && Number.isInteger(s)) return s;
  const m = / → (\d{3})\b/.exec(text(e)); return m ? Number(m[1]) : null;
};
/** What the far side meant. 408 and 5xx may have happened, so they are "unknown", like the outbox says. */
export function kindOf(error: unknown): "busy" | "refused for good" | "unknown" {
  const s = statusOf(error);
  if (s === 429 || s === 425 || (s === 403 && /rate limit|secondary|abuse/i.test(text(error)))) return "busy";
  if (s === null) return "unknown";
  return outcomeOf(new Error(`x → ${s}`)) === "refused" ? "refused for good" : "unknown";
}

/** `attempts` is how many tries were made, this one included. */
export function plan(attempts: unknown, error: unknown, now: number, random: number, caps: Caps): Plan {
  if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 1) return { do: "park", why: "it is not known how often it was tried" };
  if (!caps || !Number.isInteger(caps.maxTries) || caps.maxTries < 1) return { do: "park", why: "no limit was set, so it is not tried again" };
  if (!Number.isFinite(now)) return { do: "park", why: "the time is not known" };
  const k = kindOf(error), s = statusOf(error);
  if (k === "unknown") return { do: "look first", why: `it was sent and no clear answer came back${s ? ` (${s})` : ""}: look by the same key before sending again` };
  if (k === "refused for good") return { do: "park", why: `it was refused (${s}) and trying again won't change that` };
  if (attempts >= caps.maxTries) return { do: "park", why: `tried ${attempts} times` };
  const asked = (error as Failure | null)?.retryAfterMs;
  if (typeof asked === "number" && Number.isFinite(asked) && asked >= 0) {
    if (asked > LONGEST_ASKED_MS) return { do: "park", why: "the other side asks to wait longer than a day" };
    return { do: "retry", at: now + asked, waitMs: asked, why: "the other side said when to come back" };
  }
  const first = good(caps.firstMs, FIRST_WAIT_MS), top = Math.max(first, good(caps.longestMs, LONGEST_WAIT_MS));
  const base = Math.min(top, first * 2 ** Math.min(attempts - 1, 40)), r = Number.isFinite(random) ? Math.min(Math.max(random, 0), 1) : 0.5;
  const waitMs = Math.round(base / 2 + (base / 2) * r); // between half and the whole of it, so many don't come back at once
  return { do: "retry", at: now + waitMs, waitMs, why: `try ${attempts + 1} of ${caps.maxTries}` };
}
const good = (v: unknown, or: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : or);
/** How long from `now` until it is due. Never below zero, and never longer than planned when the clock was moved back. */
export const waitLeft = (p: { at: number; waitMs: number }, now: number): number => (Number.isFinite(now) ? Math.min(Math.max(p.at - now, 0), p.waitMs) : p.waitMs);

export interface Item { key: string; meant: string; to: string; tries: number; error?: unknown; private?: boolean; isNotice?: boolean }
export interface Parked { key: string; meant: string; to: string; tries: number; reason: string; error: string; at: number; private: boolean; isNotice: boolean; state: "parked" | "replayed" }
const tidy = (v: unknown, n: number): string => scrub(v, n);
/** Keeps what a person needs to decide, with keys taken out. No key means it could be sent twice later, so that is refused. */
export function park(item: Item, reason: string, now: number): Parked | { error: string } {
  if (!item || typeof item.key !== "string" || !item.key.trim()) return { error: "it has no key, so a second copy could not be told apart" };
  if (!Number.isFinite(now)) return { error: "the time is not known" };
  return { key: item.key, meant: tidy(item.meant, 200) || "not on record", to: tidy(item.to, 100) || "not on record", tries: Number.isInteger(item.tries) && item.tries >= 0 ? item.tries : 0, reason: tidy(reason, 200) || "not on record", error: tidy(text(item.error) || (item.error ? "no words given" : ""), 300) || "not on record", at: now, private: item.private === true, isNotice: item.isNotice === true, state: "parked" };
}
/** Same key, so the far side or the outbox sees one effect. A second replay of the same item gives nothing to send. */
export function replay(p: Parked): { send: { key: string; lookFirst: true } | null; item: Parked } {
  return p.state === "parked" ? { send: { key: p.key, lookFirst: true }, item: { ...p, state: "replayed" } } : { send: null, item: p };
}
/** One message for all of them, or null. A notice that failed is never told by another notice: it only shows in the count. */
export function notice(items: unknown): string | null {
  if (!Array.isArray(items)) return "The list of set-aside sends could not be read.";
  const open = (items as Parked[]).filter((p) => p && p.state === "parked"), news = open.filter((p) => !p.isNotice), failedNotices = open.length - news.length;
  if (!news.length) return null;
  const by = new Map<string, number>(); for (const p of news) by.set(p.reason, (by.get(p.reason) ?? 0) + 1);
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `- ${n} × ${r}`), more = by.size - top.length;
  const one = news.length === 1 ? news[0]! : null;
  return [one ? `One send was set aside: ${one.private ? "a private item" : `${one.meant}, for ${one.to}`}` : `${news.length} sends were set aside`, ...top, ...(more > 0 ? [`- and ${more} other reason${more > 1 ? "s" : ""}`] : []), ...(failedNotices ? [`${failedNotices} earlier notice${failedNotices > 1 ? "s" : ""} also didn't arrive.`] : [])].join("\n");
}
