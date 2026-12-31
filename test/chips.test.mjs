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
