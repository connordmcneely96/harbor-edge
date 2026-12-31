// Anything that costs money stops at the cart (runway 170, part 1).
// Pure code: no network, no model, no clock. The caller passes the time in. Nothing in Harbor calls it yet.
// It pays nothing and keeps no card details. It says no, or "a person may press pay". Money is whole cents, copied from the shop's page.

export interface Action {
  kind?: string; text?: string; payee?: string;
  totalCents?: number; feeCents?: number; currency?: string;
  repeats?: "once" | "weekly" | "monthly" | "yearly"; laterCents?: number; laterFrom?: number;
  holdsUntil?: number; capCents?: number; spentCents?: number;
}
export type Spend = { spend: true; why: string } | { spend: false; why: string } | { spend: "can't tell"; why: string };

const KINDS: Record<string, string> = {
  buy: "buying", purchase: "buying", order: "buying", checkout: "buying", subscribe: "a subscription", renew: "a renewal", upgrade: "a bigger plan", topup: "topping up", "top-up": "topping up",
  tip: "a tip", donate: "a gift of money", ad: "an ad", ads: "an ad", boost: "an ad", trial: "a trial that turns into a charge", "save-card": "a card saved for later", "paid-api": "a paid service",
};
const WORDS: [RegExp, string][] = [
  [/\b(?:buy|purchase|check ?out|place (?:the |an )?order|pay(?:ing)?\b(?! attention| off\b| heed)|add to cart)\b/i, "buying"],
  [/\b(?:subscribe to .*(?:plan|pro|plus|premium|paid)|subscription|renew(?:al|s|ing)?|auto-?renew)\b/i, "a subscription or renewal"],
  [/\b(?:upgrade|switch|move)\b.{0,40}\b(?:plan|tier|pro|plus|premium|business|enterprise|paid)\b/i, "a bigger plan"],
  [/\btop(?:ping)?[ -]?up\b|\bbuy(?:ing)? credits?\b|\badd (?:funds|credits?)\b/i, "topping up"],
  [/\b(?:tip|donate|donation)\b.{0,30}(?:\$|€|£|\d)/i, "a tip"],
  [/\b(?:boost|promote) (?:the |this |a |my |our )?(?:post|tweet|video|page)\b|\b(?:ad (?:spend|campaign|budget)|paid ads?)\b/i, "an ad"],
  [/\bfree trial\b|\btrial\b.{0,40}\b(?:then|after)\b/i, "a trial that turns into a charge"],
  [/\b(?:save|store|add|enter)\b.{0,20}\b(?:card|payment method|billing details)\b/i, "a card saved for later"],
  [/(?:[$€£]\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:usd|eur|gbp|dollars?|euros?))\s*(?:\/|per|a|an|each)\s*(?:mo\b|month|yr\b|year|week|user|seat)/i, "a repeating charge"],
];
const cents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** When in doubt it is a spend: a false stop costs a tap, a missed one costs money. */
export function looksLikeSpend(a: unknown): Spend {
  if (!a || typeof a !== "object") return { spend: "can't tell", why: "the action can't be read, so it stops here" };
  const x = a as Action, kind = typeof x.kind === "string" ? x.kind.trim().toLowerCase() : "";
  for (const k of ["totalCents", "feeCents", "laterCents", "capCents", "spentCents"] as const) if (x[k] !== undefined && !cents(x[k])) return { spend: "can't tell", why: "an amount isn't whole cents, so it stops here" };
  if (kind === "paid-api") {
    if (!cents(x.capCents) || !cents(x.spentCents) || !cents(x.totalCents)) return { spend: "can't tell", why: "the cap or what was spent isn't on record, so it stops here" };
    return x.spentCents + x.totalCents > x.capCents ? { spend: true, why: "a paid service over its cap" } : { spend: false, why: "inside the cap a person set" };
  }
  if (Object.hasOwn(KINDS, kind)) return { spend: true, why: KINDS[kind]! };
  if ((x.totalCents ?? 0) > 0 || (x.feeCents ?? 0) > 0 || (x.laterCents ?? 0) > 0) return { spend: true, why: x.totalCents ? "it has a price" : "it costs money later" };
  const t = typeof x.text === "string" ? x.text.normalize("NFKC") : "";
  for (const [re, why] of WORDS) if (re.test(t)) return { spend: true, why };
  return !kind && !t.trim() ? { spend: "can't tell", why: "it doesn't say what it does, so it stops here" } : { spend: false, why: "nothing in it costs money" };
}

export interface Card { what: string; payee: string; totalCents: number; feeCents: number; currency: string; repeats: "once" | "weekly" | "monthly" | "yearly"; laterCents: number | null; laterFrom: number | null; holdsUntil: number; seal: string }
/** The exact terms as one string. A yes is for this string and no other. */
const seal = (c: Omit<Card, "seal">): string => JSON.stringify([c.what, c.payee, c.totalCents, c.feeCents, c.currency, c.repeats, c.laterCents, c.laterFrom, c.holdsUntil]);
const clean = (v: unknown): string => (typeof v === "string" ? v.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 200) : "");

/** `totalCents` is what is charged now, fee included. Nothing is guessed: whatever is missing is asked for. */
export function spendCard(a: Action | null | undefined): { card: Card } | { ask: string[] } {
  const ask: string[] = [], what = clean(a?.text), payee = clean(a?.payee), currency = clean(a?.currency).toUpperCase();
  if (!what) ask.push("what is bought");
  if (!payee) ask.push("who gets paid");
  if (!cents(a?.totalCents)) ask.push("the exact total");
  if (!cents(a?.feeCents)) ask.push("the fee, or that there is none");
  else if (cents(a?.totalCents) && a.feeCents > a.totalCents) ask.push("the total with the fee in it");
  if (!/^[A-Z]{3}$/.test(currency)) ask.push("the currency");
  if (!["once", "weekly", "monthly", "yearly"].includes(a?.repeats as string)) ask.push("if it is one time or repeats");
  const later = a?.laterCents !== undefined;
  if (later && !cents(a?.laterCents)) ask.push("what it costs later");
  if (later && !Number.isFinite(a?.laterFrom)) ask.push("when the later price starts");
  if (a?.repeats !== "once" && a?.totalCents === 0 && !later) ask.push("what it costs after the free part");
  if (!Number.isFinite(a?.holdsUntil)) ask.push("until when the price holds");
  if (ask.length) return { ask };
  const c = { what, payee, totalCents: a!.totalCents!, feeCents: a!.feeCents!, currency, repeats: a!.repeats!, laterCents: later ? a!.laterCents! : null, laterFrom: later ? a!.laterFrom! : null, holdsUntil: a!.holdsUntil! };
  return { card: { ...c, seal: seal(c) } };
}
/** Whole cents to words without rounding. Money with no cents (yen) is not split. */
export function money(n: number, currency: string): string {
  const none = /^(?:JPY|KRW|VND|CLP|ISK|XAF|XOF)$/.test(currency);
  return none ? `${n} ${currency}` : `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")} ${currency}`;
}
export function cardLines(c: Card): string[] {
  return [c.what, `Paid to: ${c.payee}`, `Now: ${money(c.totalCents, c.currency)} (fee ${money(c.feeCents, c.currency)} in it)`, c.repeats === "once" ? "One time" : `Repeats ${c.repeats}`, ...(c.laterCents === null ? [] : [`Later: ${money(c.laterCents, c.currency)} from ${new Date(c.laterFrom!).toISOString().slice(0, 10)}`])];
}

/** `proved` is the caller's own check that this is really that person (a passkey). A name or a chat message is not proof. */
export interface Yes { id: string; by: string; kind: "person"; proved: boolean; seal: string; at: number; until: number }
export const YES_LASTS_MS = 15 * 60_000;
export type May = { may: true; words: "a person may press pay"; uses: string } | { may: false; why: string };
/** `used` are the yeses already spent. The caller reads it and marks `uses` in one step, or two at once could share a yes. */
export function mayPay(card: Card | null | undefined, yes: Yes | null | undefined, now: number, used: unknown): May {
  const no = (why: string): May => ({ may: false, why });
  if (!card || typeof card.seal !== "string" || card.seal !== seal(card)) return no("there is no card, or it was changed after it was made");
  if (!yes || typeof yes.id !== "string" || !yes.id) return no("nobody said yes");
  if (yes.kind !== "person" || !clean(yes.by)) return no("only a named person can say yes");
  if (yes.proved !== true) return no("it isn't proved that it was really them");
  if (yes.seal !== card.seal) return no("the yes was for another total, payee or terms");
  if (![now, yes.at, yes.until].every(Number.isFinite)) return no("it can't be told if the yes still counts");
  if (yes.at > now) return no("the yes is dated later than now");
  if (now >= Math.min(yes.until, yes.at + YES_LASTS_MS)) return no("the yes is too old");
  if (now >= card.holdsUntil) return no("the price no longer holds");
  if (!Array.isArray(used)) return no("it can't be told if the yes was used before");
  if (used.includes(yes.id)) return no("the yes was already used");
  return { may: true, words: "a person may press pay", uses: yes.id };
}
