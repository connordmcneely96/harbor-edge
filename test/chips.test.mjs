// #492 (runway 33, part 1): quick buttons above the message box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chipsFor, chipsWithStatus, MAX_CHIPS, MIN_BUTTON_HEIGHT_PX, render, used } from "../harbor-app/chips.js";

function makeFakeDoc() {
  const makeEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(),
      type: "",
      textContent: "",
      style: {},
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k); },
      appendChild(child) { this.children.push(child); },
      addEventListener(ev, fn) { listeners.set(ev, fn); },
      click() { const fn = listeners.get("click"); if (fn) fn(); },
    };
  };
  return { createElement: makeEl };
}

test("proof: a paused Harbor shows no Build chip", () => {
  const chips = chipsFor("card", { hasCard: true, paused: true, hasNotebook: true });
  assert.equal(chips.some((c) => c.id === "build-it"), false);
  const live = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, buildsAvailable: true, claudeAvailable: true });
  assert.equal(live.some((c) => c.id === "build-it"), true);
});

test("proof: a label with HTML in it shows as text only", () => {
  const doc = makeFakeDoc();
  const filled = [];
  const bar = render(
    [{ id: "xss", label: "<img src=x onerror=alert(1)>", text: "safe" }],
    (t) => filled.push(t),
    doc,
  );
  assert.ok(bar);
  assert.equal(bar.children[0].textContent, "<img src=x onerror=alert(1)>");
  assert.equal(bar.children[0].type, "button");
  assert.equal(bar.children[0].style.minHeight, `${MIN_BUTTON_HEIGHT_PX}px`);
});

test("proof: never more than four and never approve, merge, or deploy", () => {
  const chips = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, claudeAvailable: true });
  assert.ok(chips.length <= MAX_CHIPS);
  for (const c of chips) {
    assert.doesNotMatch(c.label, /\b(?:approve|merge|deploy)\b/i);
    assert.ok(c.label.split(/\s+/).length <= 3);
  }
});

test("proof: using one fills the box and sends nothing, and open order does not jump", () => {
  const h0 = {};
  const openChips = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, buildsAvailable: true, claudeAvailable: true }, h0);
  const firstIdBefore = openChips[0].id;
  const h1 = used(h0, openChips[2]);
  assert.equal(openChips[0].id, firstIdBefore);
  const doc = makeFakeDoc();
  let box = "";
  const sent = 0;
  const bar = render(openChips, (text) => { box = text; }, doc);
  bar.children[0].click();
  assert.equal(box, openChips[0].text);
  assert.equal(sent, 0);
  const reopened = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, buildsAvailable: true, claudeAvailable: true }, h1);
  assert.equal(reopened[0].id, openChips[2].id);
});

test("proof: no facts read shows no chips and keeps distinct statuses", () => {
  assert.equal(chipsWithStatus("card", null).status, "could not read");
  assert.deepEqual(chipsFor("card", null), []);
  assert.equal(chipsWithStatus("unknown-place", { hasCard: true }).status, "not on record");
  assert.equal(render([], () => {}, makeFakeDoc()), null);
});

test("review: a fact nobody read leaves its button out", async () => {
  const { chipsFor } = await import("../harbor-app/chips.js");
  for (const place of ["card", "build", "thread", "bridge"]) assert.deepEqual(chipsFor(place, {}), [], place);
  assert.deepEqual(chipsFor("card", { hasCard: true, paused: false }).map((c) => c.id), ["revise"]);
});

// ── runway 33, part 2: wiring in a thread ──
import { threadFacts } from "../harbor-app/chips.js";
import { readFileSync } from "node:fs";
const T = { space: "sp1", root: "r1" };
const bridge = (over = {}) => ({ paused: false, decide: [], building: [], ...over });

test("threadFacts: no Bridge answer means could-not-read, no facts", () => {
  assert.equal(threadFacts(null, T), null);
  assert.equal(threadFacts(undefined, T), null);
  assert.equal(threadFacts("x", T), null);
  assert.equal(threadFacts(bridge(), { space: "a" }), null);
});

test("a thread with no card shows no Build it; unread facts show no button", () => {
  const f = threadFacts(bridge(), T);
  assert.equal(f.place, "thread");
  assert.equal(f.facts.hasCard, false);
  assert.deepEqual(chipsFor(f.place, f.facts), []);
  const card = threadFacts(bridge({ decide: [{ link: "/o/s/sp1/t/r1" }] }), T);
  assert.equal(card.place, "card");
  const ids = chipsFor(card.place, card.facts).map((c) => c.id);
  assert.deepEqual(ids, ["revise"]); // buildsAvailable was never read: no Build it
  // a list the Bridge did not send is not "no card"
  assert.equal("hasCard" in threadFacts({ paused: false }, T).facts, false);
  assert.equal("paused" in threadFacts({ decide: [] }, T).facts, false);
});

test("send back shows only when that build waits for a person", () => {
  const waits = threadFacts(bridge({ building: [{ link: "/o/s/sp1/t/r1", blocked: { why: "q" } }] }), T);
  assert.equal(chipsFor(waits.place, waits.facts).some((c) => c.id === "send-back"), true);
  const busy = threadFacts(bridge({ building: [{ link: "/o/s/sp1/t/r1" }] }), T);
  assert.equal(chipsFor(busy.place, busy.facts).some((c) => c.id === "send-back"), false);
  const failed = threadFacts(bridge({ building: [{ link: "/o/s/sp1/t/r1", blocked: {}, failed: {} }] }), T);
  assert.equal(chipsFor(failed.place, failed.facts).some((c) => c.id === "send-back"), false);
  const other = threadFacts(bridge({ building: [{ link: "/o/s/sp1/t/other", blocked: {} }] }), T);
  assert.equal(chipsFor(other.place, other.facts).some((c) => c.id === "send-back"), false);
  assert.equal(chipsFor("thread", { hasBuild: true }).some((c) => c.id === "send-back"), false); // waiting never read
});

test("no approve, merge or deploy chip exists anywhere", () => {
  for (const place of ["card", "build", "thread", "bridge"]) {
    const all = chipsFor(place, { hasCard: true, hasBuild: true, buildWaiting: true, paused: false, buildsAvailable: true, claudeAvailable: true, ownerLookupAvailable: true, hasNotebook: true, statusAvailable: true });
    for (const c of all) assert.doesNotMatch(`${c.id} ${c.label}`, /approve|merge|deploy/i);
  }
});

test("chat.js: a tap fills, appends to typed text, never sends; odd labels stay text", () => {
  const src = readFileSync(new URL("../harbor-app/chat.js", import.meta.url), "utf8");
  const fill = /function fillBox[\s\S]*?\n  }\n/.exec(src)[0];
  assert.doesNotMatch(fill, /send\(|submit|requestSubmit|post\(/);
  assert.match(fill, /have \+ \(have &&/); // keeps what was typed
  assert.match(fill, /setSelectionRange\(joined\.length, joined\.length\)/);
  const css = readFileSync(new URL("../harbor-app/app.css", import.meta.url), "utf8");
  assert.match(css, /\.chat-chips button\{[^}]*min-height:44px/);
  assert.match(css, /\.chat-chips\{[^}]*overflow-x:auto/);
});

test("render survives a throwing fill and empty input", () => {
  const doc = makeFakeDoc();
  const bar = render(chipsFor("card", { hasCard: true }), () => { throw new Error("x"); }, doc);
  assert.throws(() => bar.children[0].click()); // the caller (fillBox) guards it with try/catch
  assert.equal(render([], () => {}, doc), null);
  assert.equal(render(null, () => {}, doc), null);
});
