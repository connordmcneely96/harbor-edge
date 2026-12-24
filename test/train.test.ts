// T01 · hand-off notes post themselves into Harbor (src/train.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { engineMember, handoffBlock, mentionToken, trainEngine, trainKey, trainPost } from "../src/train.ts";
import { requestText } from "../src/hub.ts";

const hook = (labels: string[], added = "building", extra: Record<string, unknown> = {}) => ({
  action: "labeled", label: { name: added },
  issue: { number: 155, title: "T01 · Hand-off", html_url: "https://github.com/o/r/issues/155", state: "open", labels: labels.map((name) => ({ name })), ...extra },
});
const members = [{ id: "u1", displayName: "Connor", kind: "person" }, { id: "a1", displayName: "Grok", kind: "agent" }, { id: "a2", displayName: "Gemini", kind: "agent" }];

describe("trainEngine", () => {
  test("building + engine:grok / engine:gemini", () => {
    assert.equal(trainEngine(hook(["ready", "building", "engine:grok"]))?.engine, "grok");
    assert.equal(trainEngine(hook(["building", "engine:gemini"]))?.engine, "gemini");
    assert.equal(trainEngine(hook(["building", "engine:grok"], "engine:grok"))?.engine, "grok");
  });
  test("claude, no engine, both engines, not building, other label, PR, closed, other action: nothing", () => {
    assert.equal(trainEngine(hook(["building", "engine:claude"])), null);
    assert.equal(trainEngine(hook(["building", "engine:grok", "started:github"])), null); // Grok already started on GitHub
    assert.equal(trainEngine(hook(["building"])), null);
    assert.equal(trainEngine(hook(["building", "engine:grok", "engine:gemini"])), null);
    assert.equal(trainEngine(hook(["engine:grok", "ready"], "engine:grok")), null);
    assert.equal(trainEngine(hook(["building", "engine:grok"], "train")), null);
    assert.equal(trainEngine(hook(["building", "engine:grok"], "building", { pull_request: {} })), null);
    assert.equal(trainEngine(hook(["building", "engine:grok"], "building", { state: "closed" })), null);
    assert.equal(trainEngine({ ...hook(["building", "engine:grok"]), action: "unlabeled" }), null);
  });
});

describe("the post", () => {
  test("finds the agent member, never a person", () => {
    assert.equal(engineMember(members, "grok")?.id, "a1");
    assert.equal(engineMember(members, "gemini")?.id, "a2");
    assert.equal(engineMember([{ id: "u9", displayName: "Grok Fan", kind: "person" }], "grok"), null);
    // Gemini's builds go to Antigravity once it has a seat; the Gemini app can't open a repo (23 Dec).
    const both = [...members, { id: "a9", displayName: "Antigravity" }];
    assert.equal(engineMember(both, "gemini")?.id, "a9");
    assert.equal(engineMember(both, "grok")?.id, "a1");
    assert.equal(engineMember([{ id: "u8", displayName: "Antigravity Fan", kind: "person" }, ...members], "gemini")?.id, "a2");
  });
  test("holds number, title, link, the phrase, and a mention token Rowboat's parser strips", () => {
    const text = trainPost(members[1]!, { number: 155, title: "T01 · Hand-off", url: "https://github.com/o/r/issues/155" });
    assert.ok(text.startsWith("[@Grok](#member:a1)"));
    assert.match(text, /#155/);
    assert.match(text, /T01 · Hand-off/);
    assert.match(text, /https:\/\/github\.com\/o\/r\/issues\/155/);
    assert.match(text, /one patch back in this thread/);
    assert.equal(mentionToken(members[2]!), "[@Gemini](#member:a2)");
    assert.ok(!requestText(text).includes("#member:"));
  });
  test("the once-only key is per repo and issue", () => {
    assert.equal(trainKey("O/R", 155), trainKey("o/r", 155));
    assert.notEqual(trainKey("o/r", 155), trainKey("o/r", 156));
  });
});

describe("a personal agent (T01, 22 Dec)", () => {
  test("is caught before the post, with the setting to change; a channel agent is not", () => {
    assert.match(handoffBlock({ id: "a", displayName: "Gemini Agent", personal: true })!, /Personal[\s\S]*Who can use it[\s\S]*Channel/);
    assert.equal(handoffBlock({ id: "a", displayName: "Gemini Agent", personal: false }), null);
    assert.equal(handoffBlock({ id: "a", displayName: "Gemini Agent" }), null);
  });
});
