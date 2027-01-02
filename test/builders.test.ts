// Runway 320, part 1: the one list of builders, and the rules for giving an order to one.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, TRIAL } from "../scripts/open-builder.mjs";
import { BUILDERS, FREE_PROVEN, FREE_TRIAL, MESSAGE_SLOTS, MESSAGE_TEMPLATE, buildersIntent, buildersText, countWords, findBuilder, freeCounts, freeOffers, holder, orderMessage, sortedBuilders, whyNotBrowser, whyNotFree } from "../src/builders";

const body = (files: string) => `**Goal:** x\n\nDepends on: none\n\n## Files you may touch\n\n${files}\n\n## Files you may not touch\n\n\`.github/\`\n\n## Proof\n\nIt works.\n`;
const order = (n: number, x: Record<string, unknown> = {}) => ({ number: n, state: "open", title: "Thing (runway 9)", author_association: "OWNER", labels: [], body: body("`src/a.ts` (new), `test/a.test.ts` (new)"), ...x });

test("the free builders match MODELS and TRIAL in scripts/open-builder.mjs", () => {
  assert.deepEqual(FREE_PROVEN, MODELS);
  assert.deepEqual(FREE_TRIAL, TRIAL);
  const free = BUILDERS.filter((b) => b.kind === "free");
  assert.deepEqual(free.map((b) => [b.id, b.model, b.label, b.state]), [...Object.entries(MODELS).map(([k, v]) => [k, v, `open:${k}`, "proven"]), ...Object.entries(TRIAL).map(([k, v]) => [k, v, `open:${k}`, "trial"])]);
});
test("the browser builders start as not tried; the Gemini app is not a builder; ids are unique", () => {
  const b = BUILDERS.filter((x) => x.kind === "browser");
  assert.deepEqual(b.map((x) => x.name), ["Antigravity (browser)", "GitHub Copilot", "Mistral Vibe Code", "Freebuff Cloud"]);
  assert.ok(b.every((x) => x.stateText === "Not tried here yet" && /^https:\/\//.test(x.page!)));
  assert.equal(findBuilder("gemini"), null);
  assert.equal(new Set(BUILDERS.map((x) => x.id)).size, BUILDERS.length);
  assert.deepEqual(BUILDERS.filter((x) => x.kind === "seat").map((x) => x.id), ["claude", "grok", "antigravity"]);
});
test("proven first, then on trial, then the browser ones", () => {
  const s = sortedBuilders().map((x) => x.state), last = (w: string) => s.lastIndexOf(w);
  assert.ok(s.indexOf("trial") > last("proven") && s.indexOf("untried") > last("trial"));
});
test("names: id, full name, first word; odd or empty input finds nothing", () => {
  assert.equal(findBuilder("mimo")?.id, "mimo"); assert.equal(findBuilder("Mistral Vibe Code")?.id, "mistral"); assert.equal(findBuilder("mistral")?.id, "mistral");
  assert.equal(findBuilder("antigravity")?.kind, "seat"); assert.equal(findBuilder("")?.id, undefined); assert.equal(findBuilder("💥 ../x\u0000"), null); assert.equal(findBuilder(undefined), null);
});
test("a free builder is offered new-file orders only, with no ready, building or open: label", () => {
  assert.equal(whyNotFree(order(1)), null);
  assert.match(whyNotFree(order(2, { body: body("`src/a.ts`") }))!, /new files only/);
  assert.match(whyNotFree(order(3, { labels: [{ name: "ready" }] }))!, /Claude builder has it/);
  assert.match(whyNotFree(order(4, { labels: ["building", "engine:grok"] }))!, /Grok builder has it/);
  assert.match(whyNotFree(order(5, { labels: ["open:mimo"] }))!, /^mimo has it/);
  assert.match(whyNotFree(order(6, { state: "closed" }))!, /not open/);
  assert.match(whyNotFree(order(7, { pull_request: {} }))!, /pull request/);
  assert.match(whyNotFree(order(8, { author_association: "NONE" }))!, /may write/);
  assert.match(whyNotFree(order(9, { title: "no sprint" }))!, /sprint/);
  assert.match(whyNotFree(order(10, { body: "just words" }))!, /lists no files/);
  assert.match(whyNotFree(order(11, { body: body("`.github/x.ts` (new)") }))!, /plain file/);
  assert.match(whyNotFree(order(12, { body: body(Array.from({ length: 9 }, (_, i) => `\`src/f${i}.ts\` (new)`).join(" ")) }))!, /more than 8/);
  assert.match(whyNotFree({} as never)!, /could not be read/);
  assert.deepEqual(freeOffers([order(20), order(19), order(21, { labels: ["ready"] })], []).map((o) => o.number), [19, 20]);
});
test("an order given to a browser builder is not offered again, and the holder is named", () => {
  const given = [{ issue: 1, builder: "mistral" }];
  assert.equal(holder(order(1), given), "Mistral Vibe Code");
  assert.match(whyNotFree(order(1), given)!, /Mistral Vibe Code has it/);
  assert.match(whyNotBrowser(order(1), given)!, /Mistral Vibe Code has it/);
  assert.equal(whyNotBrowser(order(2), given), null);
  assert.equal(whyNotBrowser(order(3, { labels: ["open:hy4"] }), [])!.startsWith("hy4"), true);
  assert.equal(freeOffers([order(1)], given).length, 0);
});
test("the message is the one in docs/browser-builders.md, with the numbers, and nothing else of the order", () => {
  const doc = readFileSync(new URL("../docs/browser-builders.md", import.meta.url), "utf8");
  assert.ok(doc.includes(`> ${MESSAGE_TEMPLATE}`), "the doc and MESSAGE_TEMPLATE differ");
  assert.ok(MESSAGE_TEMPLATE.includes(MESSAGE_SLOTS));
  assert.match(orderMessage([12, 7])!, /issues #12, #7\./);
  assert.ok(!orderMessage([12])!.includes("__"));
  for (const bad of [[], ["1"], [0], [-3], [1.5], [NaN], [1e9], Array.from({ length: 9 }, (_, i) => i + 1)]) assert.equal(orderMessage(bad as unknown[]), null);
});
test("counts: read and empty is 0, could not read and not on record are different words", () => {
  const p = (model: string, merged: boolean, ref = "open/issue-5-1") => ({ head: { ref }, body: `Built by a free open model (\`${model}\`) from order #5.`, merged_at: merged ? "2027-01-01" : null });
  const c = freeCounts([p(MODELS.deepseek, true), p(MODELS.deepseek, false), p(TRIAL.mimo, true, "claude/issue-4"), { head: { ref: "open/issue-1" }, body: null }])!;
  assert.deepEqual(c.deepseek, { built: 2, merged: 1 }); assert.deepEqual(c.mimo, { built: 0, merged: 0 });
  const get = (id: string, cs: typeof c | null) => countWords(BUILDERS.find((b) => b.id === id)!, cs).text;
  assert.equal(get("deepseek", c), "2 built, 1 merged"); assert.equal(get("mistral", c), "not on record"); assert.equal(get("claude", c), "not on record");
  assert.equal(freeCounts(null), null); assert.equal(get("deepseek", null), "could not read"); assert.equal(get("mistral", null), "not on record");
  assert.equal(freeCounts([])!.hy4!.built, 0);
});
test("words: builders, give, take back", () => {
  assert.deepEqual(buildersIntent("builders"), { kind: "list" }); assert.deepEqual(buildersIntent("Builders?"), { kind: "list" });
  assert.deepEqual(buildersIntent("give #123 to mimo"), { kind: "give", numbers: [123], to: "mimo" });
  assert.deepEqual(buildersIntent("give #1, #2 and #1 to Mistral Vibe Code."), { kind: "give", numbers: [1, 2], to: "Mistral Vibe Code" });
  assert.deepEqual(buildersIntent("take back #4"), { kind: "back", numbers: [4] });
  for (const no of ["", "give to mimo", "give #x to mimo", "give #0 to mimo", "give #1 please to mimo", "builders please", "give #1 to", "build #1"]) assert.equal(buildersIntent(no), null, no);
  assert.match(buildersText(null), /could not read/); assert.doesNotMatch(buildersText(null), /\b0 built/);
});
