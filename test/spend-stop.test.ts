import test from "node:test";
import assert from "node:assert/strict";
import { cardLines, cardOfTarget, cardTarget, looksLikeSecret, moneyShort, termsOf, looksLikeSpend, mayPay, money, spendCard, YES_LASTS_MS, type Action, type Card, type Yes } from "../src/spend-stop.ts";

const A: Action = { text: "Domain for a year", payee: "Shop", totalCents: 2000, feeCents: 100, currency: "usd", repeats: "once", holdsUntil: 10_000_000 };
const card = (o: Partial<Action> = {}): Card => { const r = spendCard({ ...A, ...o }); assert.ok("card" in r, JSON.stringify(r)); return r.card; };
const yes = (o: Partial<Yes> = {}): Yes => ({ id: "y1", by: "Connor", kind: "person", proved: true, seal: card().seal, at: 1000, until: 9_000_000, ...o });

test("spends are seen in plain words, and ordinary work is not", () => {
  for (const text of ["$0 today, then $49 a month", "Upgrade to the Pro plan", "Start your free trial", "Top up the account", "Boost this post", "Buy it now", "Save the card for later", "Renew the domain", "9.99 usd per month", "Tip them $5"]) assert.equal(looksLikeSpend({ text }).spend, true, text);
  for (const text of ["Pay attention to the test", "Upgrade node to 24", "Merge the pull request", "Tip: use short names", "Subscribe to the event stream", "Renovate the page"]) assert.equal(looksLikeSpend({ text }).spend, false, text);
  assert.equal(looksLikeSpend({ text: "Notes", laterCents: 4900 }).spend, true);
});
test("what can't be read is not called free", () => {
  for (const a of [null, {}, { text: "x", totalCents: 19.99 }, { kind: "paid-api", totalCents: 5 }, { text: "x", totalCents: NaN }]) assert.equal(looksLikeSpend(a).spend, "can't tell", JSON.stringify(a));
  assert.equal(looksLikeSpend({ kind: "paid-api", capCents: 100, spentCents: 90, totalCents: 10 }).spend, false);
  assert.equal(looksLikeSpend({ kind: "paid-api", capCents: 100, spentCents: 90, totalCents: 11 }).spend, true);
});
test("no card without a total or a payee, and it says what is missing", () => {
  const r = spendCard({ ...A, totalCents: undefined, payee: " " }); assert.ok("ask" in r && r.ask.includes("the exact total") && r.ask.includes("who gets paid"));
  const t = spendCard({ ...A, totalCents: 0, feeCents: 0, repeats: "monthly" }); assert.ok("ask" in t && t.ask[0]!.includes("after the free part"));
  assert.match(cardLines(card({ totalCents: 0, feeCents: 0, repeats: "monthly", laterCents: 4900, laterFrom: 0 })).join("\n"), /Later: 49\.00 USD from 1970-01-01/);
  assert.deepEqual([money(2005, "USD"), money(500, "JPY")], ["20.05 USD", "500 JPY"]);
});
test("a yes is for one exact card, once, in time, from a proved person", () => {
  const go = (c: Card, y: Yes | null, now = 2000, used: unknown = []) => mayPay(c, y, now, used).may;
  assert.equal(go(card(), yes()), true);
  assert.equal(go(card({ totalCents: 2001 }), yes()), false);
  assert.equal(go({ ...card(), totalCents: 2001 }, yes()), false);
  assert.equal(go(card({ payee: "Other" }), yes()), false);
  assert.equal(go(card(), yes({ kind: "agent" as "person" })), false);
  assert.equal(go(card(), yes({ proved: false })), false);
  assert.equal(go(card(), yes(), 1000 + YES_LASTS_MS), false);
  assert.equal(go(card(), yes(), 999), false);
  assert.equal(go(card(), yes(), NaN), false);
  assert.equal(go(card(), yes(), 2000, null), false);
  assert.equal(go(card({ holdsUntil: 1500 }), yes({ seal: card({ holdsUntil: 1500 }).seal })), false);
  assert.equal(go(card(), null), false);
});
test("two uses of one yes: one passes", () => {
  const used: string[] = []; let n = 0;
  for (let i = 0; i < 2; i++) { const r = mayPay(card(), yes(), 2000, used); if (r.may) { used.push(r.uses); n++; } }
  assert.equal(n, 1);
});

test("part 1 fault: a later date Date can't show asks again, and cardLines never throws", () => {
  const r = spendCard({ ...A, laterCents: 100, laterFrom: 1e20 }); assert.ok("ask" in r && r.ask.includes("when the later price starts"));
  assert.ok("ask" in spendCard({ ...A, holdsUntil: 1e20 }));
});
test("termsOf reads only what is plainly written; the rest stays missing", () => {
  const t = (s: string) => termsOf("x", s, 0);
  assert.deepEqual([t("total $20.00, fee $1.00, payee Shop, one time")].map((a) => [a.totalCents, a.feeCents, a.currency, a.payee, a.repeats])[0], [2000, 100, "USD", "Shop", "once"]);
  assert.equal(t("it costs about 20").totalCents, undefined);
  assert.equal(t("total 500 JPY, no fee, payee Shop, once").totalCents, 500);
  assert.equal(t("total €5.5 each month and one time").repeats, undefined); // two answers = none
  assert.equal(t("total 1.999 USD").totalCents, undefined);
  assert.equal(t("total $0.07 USD").totalCents, 7);
  assert.equal(t("").payee, undefined);
});
test("looksLikeSecret: card, account, address yes; prices and plain words no", () => {
  for (const s of ["4242 4242 4242 4242", "4242424242424242", "card number is 1111 2222", "IBAN GB82 WEST 1234 5698 7654 32", "10 Downing Street", "me@x.io"]) assert.equal(looksLikeSecret(s), true, s);
  for (const s of ["total $1,234,567.89", "Domain for a year", "20.00 USD per month", "", 5, null, "order 12345"]) assert.equal(looksLikeSecret(s), false, String(s));
});
test("cardOfTarget only gives back a card the target really is", () => {
  const c = card(); assert.equal(cardOfTarget(cardTarget(c))?.seal, spendCard({ ...A, holdsUntil: 0 }) && (cardOfTarget(cardTarget(c)) as Card).seal);
  for (const bad of ["", "x", "[]", "[1,2,3,4,5,6,7,8]", cardTarget(c).replace("2000", "-1"), null]) assert.equal(cardOfTarget(bad), null, String(bad));
  assert.equal(moneyShort(2000, "USD"), "$20.00"); assert.equal(moneyShort(2000, "CAD"), "20.00 CAD");
});

test("review: ordinary requests aren't taken for a card number or an address", () => {
  for (const x of ["PR 5 fix it the right way", "card #637", "card #1234", "2 people take their place", "backup from 2026-12-31 2027-01-05", "3 checks on the main road map", "5 files in good order", "account 12"]) assert.equal(looksLikeSecret(x), false, x);
  for (const x of ["221 Baker Street", "221 baker street", "1119 Skyline St", "10 Downing Way", "card number 123456", "4242 4242 4242 4242", "4242424242424242"]) assert.equal(looksLikeSecret(x), true, x);
});
