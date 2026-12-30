/**
 * Later and quiet hours (runway 306 / 649X). A snooze is one person's own: it never hides a card from anyone else, and it decides
 * nothing. Quiet hours hold Harbor's own phone alerts and hand them over in one message when they end.
 *
 * This file holds the pure decisions; IntakeBrain (src/intake.ts) stores and sends.
 */

import type { Alert } from "./notify";

export const SNOOZE_MAX_MS = 31 * 86_400_000;
/** A usable return time: in the future, within a month. */
export function snoozeOk(until: unknown, now: number): until is number {
  return typeof until === "number" && Number.isInteger(until) && until > now + 30_000 && until < now + SNOOZE_MAX_MS;
}

/** Minutes after midnight in the person's own time zone. from > to crosses midnight. */
export interface Quiet { on: boolean; from: number; to: number; tz: string }
export function readQuiet(v: unknown): Quiet | null {
  const q = v as Partial<Quiet> | null, min = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 1440;
  if (!q || typeof q.on !== "boolean" || !min(q.from) || !min(q.to) || q.from === q.to || typeof q.tz !== "string" || q.tz.length > 60) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: q.tz }); } catch { return null; }
  return { on: q.on, from: q.from, to: q.to, tz: q.tz };
}
export function quietNow(q: Quiet | null | undefined, now: number): boolean {
  if (!q?.on) return false;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: q.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const at = Number(p.hour) * 60 + Number(p.minute);
  return q.from < q.to ? at >= q.from && at < q.to : at >= q.from || at < q.to;
}

export type Held = Pick<Alert, "title" | "body" | "url">;
export const HELD_MAX = 50;
/** Everything held, as one alert. One held alert keeps its own words and link. */
export function heldAlert(held: Held[], home: string): Alert | null {
  if (!held.length) return null;
  if (held.length === 1) return { level: "normal", ...held[0]! };
  const titles = [...new Set(held.map((h) => h.title))];
  return { level: "normal", title: `${held.length} alerts while it was quiet`, body: titles.slice(-4).reverse().map((t) => t.slice(0, 80)).join("\n") + (titles.length > 4 ? `\nand ${titles.length - 4} more` : ""), url: home };
}
/** The alert for cards that just came back. */
export function backAlert(titles: string[], home: string): Alert {
  return titles.length === 1 ? { level: "normal", title: "Back from later", body: titles[0]!.slice(0, 200), url: home } : { level: "normal", title: `${titles.length} cards are back`, body: titles.slice(0, 4).map((t) => t.slice(0, 80)).join("\n"), url: home };
}

// ── quiet by default (31, 109) ───────────────────────────────────────────────
/** News nobody has to act on is kept and told once a day, at this Central hour. What needs a person still rings at once. */
export const ROUNDUP_HOUR = 18;
/** One message for the day. Null when nothing happened: a round-up that says "nothing" is noise. */
export function roundup(held: Held[], home: string): Alert | null {
  if (!held.length) return null;
  const titles = [...new Set(held.map((h) => h.title))];
  return { level: "normal", title: `Today in Harbor: ${titles.length} ${titles.length === 1 ? "thing" : "things"} to know`, body: titles.slice(-6).map((t) => t.slice(0, 90)).join("\n") + (titles.length > 6 ? `\nand ${titles.length - 6} more` : "") + "\nNothing here waits for you.", url: home };
}
/** Focus: how long a person's phone stays quiet from now. Whole minutes, at most eight hours; 0 ends it. */
export const focusOk = (m: unknown): m is number => typeof m === "number" && Number.isInteger(m) && m >= 0 && m <= 480;
