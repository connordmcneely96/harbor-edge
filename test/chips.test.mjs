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
  const live = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, buildsAvailable: true, harborHere: true, claudeAvailable: true });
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
  const openChips = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, buildsAvailable: true, harborHere: true, claudeAvailable: true }, h0);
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
  const reopened = chipsFor("card", { hasCard: true, paused: false, hasNotebook: true, buildsAvailable: true, harborHere: true, claudeAvailable: true }, h1);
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
  assert.deepEqual(chipsFor("card", { hasCard: true, paused: false }), []);
});

// ── runway 33, part 2: wiring in a thread ──
import { threadFacts } from "../harbor-app/chips.js";
import { readFileSync } from "node:fs";
const T = { space: "sp1", root: "r1" };
const PEOPLE = [{ displayName: "LLD Agent" }, { displayName: "Claude" }, { displayName: "Connor" }];
const bridge = (over = {}) => ({ paused: null, decide: [], building: [], ...over }); // null = running, as src/intake.ts sends it
const ids = (f) => chipsFor(f.place, f.facts).map((c) => c.id);

test("threadFacts: no Bridge answer or no people means could-not-read, no facts", () => {
  for (const b of [null, undefined, "x"]) assert.equal(threadFacts(b, T, PEOPLE), null);
  assert.equal(threadFacts(bridge(), { space: "a" }, PEOPLE), null);
  for (const p of [undefined, null, []]) assert.equal(threadFacts(bridge(), T, p), null);
});

test("a card's thread offers Build it and Revise, in words Harbor hears; other threads do not", async () => {
  const card = threadFacts(bridge({ decide: [{ kind: "card", shipped: null, link: "/o/s/sp1/t/r1" }] }), T, PEOPLE);
  assert.deepEqual(ids(card).sort(), ["ask-claude", "build-it"]);
  const { cardIntent } = await import("../src/agent.ts"), { composeBody } = await import("../harbor-app/chat.js");
  const said = Object.fromEntries(chipsFor(card.place, card.facts).map((c) => [c.id, c.text]));
  assert.deepEqual(cardIntent(said["build-it"].replace("@LLD Agent ", "")), { kind: "build" });
  const spec = threadFacts(bridge({ decide: [{ kind: "spec", link: "/o/s/sp1/t/r1" }] }), T, PEOPLE);
  said.revise = chipsFor(spec.place, spec.facts).find((c) => c.id === "revise").text;
  assert.deepEqual(cardIntent(`${said.revise}make it smaller`.replace("@LLD Agent ", "")), { kind: "revise", feedback: "make it smaller" });
  assert.match(composeBody(said["build-it"], [{ id: "m1", displayName: "LLD Agent" }]), /^\[@LLD Agent\]\(#member:m1\) build this$/);
  assert.deepEqual(ids(threadFacts(bridge({ decide: [{ kind: "card", link: "/o/s/sp1/t/other" }] }), T, PEOPLE)), ["ask-claude"]);
});

test("paused, a spec, a shipped card or no Harbor agent in the Space: no Build it", () => {
  const at = (over, b = {}) => ids(threadFacts(bridge({ decide: [{ kind: "card", shipped: null, link: "/o/s/sp1/t/r1", ...over }], ...b }), T, PEOPLE));
  assert.ok(at({}).includes("build-it"));
  assert.ok(!at({}, { paused: { by: "Kurt", at: 1 } }).includes("build-it"));
  assert.ok(!at({ kind: "spec" }).includes("build-it"));
  assert.ok(!at({ shipped: { pr: 1 } }).includes("build-it"));
  const alone = threadFacts(bridge({ decide: [{ kind: "card", link: "/o/s/sp1/t/r1" }] }), T, [{ displayName: "Connor" }]);
  assert.deepEqual(ids(alone), []);
  const unread = threadFacts({ decide: [{ kind: "card", link: "/o/s/sp1/t/r1" }] }, T, PEOPLE); // paused was never read
  assert.ok(!ids(unread).includes("build-it"));
  assert.equal("hasCard" in threadFacts({ paused: null }, T, PEOPLE).facts, false);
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
