import test from "node:test";
import assert from "node:assert/strict";
import { cardLines, looksLikeSpend, mayPay, money, spendCard, YES_LASTS_MS, type Action, type Card, type Yes } from "../src/spend-stop.ts";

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
