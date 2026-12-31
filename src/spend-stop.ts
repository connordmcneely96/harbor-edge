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
/** A time `Date` can show. Without this a huge finite number made `cardLines` throw (part 1 fault). */
const inRange = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 8.64e15;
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
  if (later && !inRange(a?.laterFrom)) ask.push("when the later price starts");
  if (a?.repeats !== "once" && a?.totalCents === 0 && !later) ask.push("what it costs after the free part");
  if (!inRange(a?.holdsUntil)) ask.push("until when the price holds");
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

// ── Part 2: the words an agent writes become a card; card numbers are refused (runway 170, part 2) ──
const NO_MINOR = /^(?:JPY|KRW|VND|CLP|ISK|XAF|XOF)$/;
const symbolOf: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };
/** "$20.00" for the three common symbols, else "20.00 CAD". */
export function moneyShort(n: number, currency: string): string {
  const s = symbolOf[currency];
  return s && !NO_MINOR.test(currency) ? s + money(n, currency).split(" ")[0] : money(n, currency);
}

const luhn = (d: string): boolean => { let sum = 0, dbl = false; for (let i = d.length - 1; i >= 0; i--) { let n = d.charCodeAt(i) - 48; if (dbl) { n *= 2; if (n > 9) n -= 9; } sum += n; dbl = !dbl; } return sum % 10 === 0; };
const LABELLED = /\b(?:card|account|acct|routing|iban|cvv|cvc|sort ?code)\b\s*(?:(?:number|num|no|nr|#|is|:|=|code)\b\.?\s*)+[:=#]?\s*\d[\d -]{5,}/i; // six digits or more: "card #637" is a pull request
const OTHER_SECRET: RegExp[] = [
  /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/, // IBAN
  /\bcv[vc]\s*:?\s*\d{3,4}\b/i,
  /\b(?:exp(?:iry|ires)?|valid thru)\b\s*:?\s*\d{1,2}\s*[/-]\s*\d{2,4}/i,
  // A street: plain words only for the unmistakable kinds, a capital letter for the rest ("PR 5 fix it the right way" is no address).
  /\b\d{1,6}\s+(?:(?!(?:the|a|an|to|of|in|on|for|and|or|per|more|other)\b)[\p{L}\d.'-]+\s+){1,3}(?:street|road|avenue|lane|boulevard|blvd)\b/iu,
  /\b\d{1,6}\s+(?:\p{Lu}[\p{L}\d.'-]*\s+){1,3}(?:St|Rd|Ave|Ln|Drive|Dr|Court|Ct|Way|Place|Pl)\b/u,
  /\b(?:billing|shipping|home|mailing|street) address\b\s*(?:is|:)/i,
  /\bp\.?o\.? box\s*\d+/i,
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // an email address
];
/** True when the text holds what looks like a card number, an account, an address or an email. Says nothing about which part, so it can't repeat it. */
export function looksLikeSecret(...parts: unknown[]): boolean {
  for (const p of parts) {
    if (typeof p !== "string") continue;
    const t = p.normalize("NFKC").replace(/[\p{Cf}\p{Cc}]/gu, (c) => (c === "\n" || c === "\t" ? " " : "")).replace(/\b\d{4}-\d{2}-\d{2}\b/g, "a date");
    for (const m of t.matchAll(/(?<![\d.,$€£])\d(?:[ -]?\d){12,18}(?!\d)/g)) {
      const digits = m[0].replace(/\D/g, "");
      if (digits.length >= 13 && digits.length <= 19 && (/[ -]/.test(m[0]) || luhn(digits))) return true;
    }
    if (LABELLED.test(t) || OTHER_SECRET.some((re) => re.test(t))) return true;
  }
  return false;
}

const AMT = String.raw`(?:([$€£])\s?(\d[\d,]{0,14})(?:\.(\d{1,2}))?|(\d[\d,]{0,14})(?:\.(\d{1,2}))?\s?(usd|eur|gbp|dollars?|euros?|pounds?|[a-z]{3}\b))`;
interface Raw { int: string; frac: string; sym: string; unit: string }
const rawAt = (t: string, before: string, after = ""): Raw | null => {
  const m = new RegExp(before + AMT + after, "i").exec(t);
  return m ? { sym: m[1] ?? "", int: (m[2] ?? m[4] ?? "").replace(/,/g, ""), frac: m[3] ?? m[5] ?? "", unit: (m[6] ?? "").toUpperCase() } : null;
};
const CODES = /\b(USD|EUR|GBP|CAD|AUD|NZD|CHF|JPY|KRW|SEK|NOK|DKK|MXN|INR|BRL|PLN|CZK|SGD|HKD|ZAR|CNY)\b/i;
/** What an agent wrote, read into the Action fields. A field that isn't plainly there stays missing, so `spendCard` asks for it. Never guesses a total. */
export function termsOf(what: string, text: string, now: number): Action {
  const t = text.normalize("NFKC").replace(/\s+/g, " ");
  const sep = String.raw`\s*(?:is|of|:|=)?\s*`;
  const total = rawAt(t, String.raw`\btotal\b(?:\s+(?:charged|today|now|due))*${sep}`) ?? rawAt(t, "", String.raw`\s*(?:today|now|due now|up ?front)\b`);
  const feeAmt = rawAt(t, String.raw`\bfees?\b${sep}`);
  const noFee = /\bno (?:extra |other )?fees?\b|\bfees?\s*(?:is|of|:|=)?\s*(?:none|nil|zero)\b|\bwithout (?:a |any )?fees?\b|\bfee[- ]free\b/i.test(t);
  const later = rawAt(t, String.raw`\b(?:then|later|after(?: that)?|afterwards)\b\s*:?\s*`);
  const code = CODES.exec(t)?.[1]?.toUpperCase();
  const sym = [total, feeAmt, later].map((r) => r?.sym).find(Boolean);
  const unit = [total, feeAmt, later].map((r) => r?.unit).find(Boolean);
  const currency = code ?? (sym === "€" ? "EUR" : sym === "£" ? "GBP" : sym === "$" ? "USD" : unit && /^(?:USD|DOLLARS?)$/.test(unit) ? "USD" : unit && /^(?:EUR|EUROS?)$/.test(unit) ? "EUR" : unit && /^(?:GBP|POUNDS?)$/.test(unit) ? "GBP" : unit && /^[A-Z]{3}$/.test(unit) ? unit : undefined);
  const conv = (r: Raw | null): number | undefined => {
    if (!r || !/^\d{1,13}$/.test(r.int)) return undefined;
    const n = NO_MINOR.test(currency ?? "") ? (r.frac ? NaN : Number(r.int)) : Number(r.int) * 100 + Number((r.frac + "0").slice(0, 2));
    return Number.isSafeInteger(n) ? n : undefined;
  };
  const kinds = new Set<string>();
  if (/\bone[- ]?time\b|\bonce\b|\bsingle payment\b/i.test(t)) kinds.add("once");
  if (/\b(?:each|every|a|per) month\b|\bmonthly\b|\/ ?mo(?:nth)?\b/i.test(t)) kinds.add("monthly");
  if (/\b(?:each|every|a|per) (?:year|yr)\b|\b(?:yearly|annual(?:ly)?)\b|\/ ?(?:yr|year)\b/i.test(t)) kinds.add("yearly");
  if (/\b(?:each|every|a|per) week\b|\bweekly\b|\/ ?wk\b/i.test(t)) kinds.add("weekly");
  const iso = /\b(?:from|starting|starts|on)\s+(\d{4})-(\d{2})-(\d{2})\b/i.exec(t), days = /\b(?:after|in)\s+(\d{1,3})\s+(day|week)s?\b/i.exec(t);
  let laterFrom: number | undefined;
  if (iso) { const d = Date.UTC(+iso[1]!, +iso[2]! - 1, +iso[3]!); if (new Date(d).toISOString().startsWith(`${iso[1]}-${iso[2]}-${iso[3]}`)) laterFrom = d; }
  else if (days) laterFrom = now + Number(days[1]) * (days[2]!.toLowerCase() === "week" ? 7 : 1) * 86_400_000;
  const laterCents = conv(later);
  const payee = /\b(?:payee|paid to|pay(?:ing)? to|payable to|merchant)\b\s*(?:is|:|=)?\s*([^,;\n]{1,80})/i.exec(t)?.[1]?.split(/\s+(?:total|fee|one[- ]?time|once|each|every|monthly|yearly|weekly)\b/i)[0]?.replace(/[.\s]+$/, "");
  const a: Action = { text: what, payee, totalCents: conv(total), currency, holdsUntil: now + YES_LASTS_MS };
  a.feeCents = feeAmt ? conv(feeAmt) : noFee ? 0 : undefined;
  if (kinds.size === 1) a.repeats = [...kinds][0] as Action["repeats"];
  if (laterCents !== undefined) { a.laterCents = laterCents; if (laterFrom !== undefined) a.laterFrom = laterFrom; }
  return a;
}
/** The card's terms as one string, without the clock: the same terms are the same target, a new total is a new one. */
export const cardTarget = (c: Card): string => JSON.stringify([c.what, c.payee, c.totalCents, c.feeCents, c.currency, c.repeats, c.laterCents, c.laterFrom]);
/** The card a target stands for, or null when it is not one (never a guess). */
export function cardOfTarget(target: unknown): Card | null {
  try {
    const v: unknown = JSON.parse(String(target));
    if (!Array.isArray(v) || v.length !== 8) return null;
    const [text, payee, totalCents, feeCents, currency, repeats, laterCents, laterFrom] = v as [string, string, number, number, string, Action["repeats"], number | null, number | null];
    const r = spendCard({ text, payee, totalCents, feeCents, currency, repeats, holdsUntil: 0, ...(laterCents === null ? {} : { laterCents, laterFrom: laterFrom ?? undefined }) });
    return "card" in r && cardTarget(r.card) === String(target) ? r.card : null;
  } catch { return null; }
}
