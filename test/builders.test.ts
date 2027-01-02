// Runway 320, part 1: the one list of builders, and the rules for giving an order to one.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, TRIAL } from "../scripts/open-builder.mjs";
import { nightStep, emptyRecord } from "../src/night-shift.ts";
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
  assert.deepEqual(b.map((x) => x.name), ["Codex (ChatGPT)", "Antigravity (browser)", "GitHub Copilot", "Mistral Vibe Code", "Freebuff Cloud"]);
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
  assert.equal(findBuilder("codex")?.id, "codex"); assert.equal(findBuilder("antigravity")?.kind, "seat"); assert.equal(findBuilder("")?.id, undefined); assert.equal(findBuilder("💥 ../x\u0000"), null); assert.equal(findBuilder(undefined), null);
});
test("a free builder is offered new-file orders only, with no ready, building or open: label", () => {
  assert.equal(whyNotFree(order(1)), null);
  assert.match(whyNotFree(order(2, { body: body("`src/a.ts`") }))!, /new files only/);
  assert.match(whyNotFree(order(3, { labels: [{ name: "ready" }] }))!, /Claude builder has it/);
  assert.match(whyNotFree(order(4, { labels: ["building", "engine:grok"] }))!, /Grok builder has it/);
  assert.match(whyNotFree(order(5, { labels: ["open:mimo"] }))!, /^MiMo has it/);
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
  assert.match(whyNotBrowser(order(4, { labels: ["engine:grok"] }), [])!, /^the Grok builder has it/); // kept for Grok before it starts
  assert.equal(whyNotBrowser(order(4, { labels: ["engine:claude"] }), []), null);
  assert.match(whyNotBrowser(order(5, { body: "a thought" }), [])!, /not an order/);
  assert.equal(whyNotBrowser(order(3, { labels: ["open:hy4"] }), [])!.startsWith("Hy4"), true);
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
test("counts: by the line in the pull request; no line is not on record, never 0; could not read stays apart", () => {
  const p = (body: string | null, merged: boolean) => ({ body, pull_request: { merged_at: merged ? "2027-01-01" : null } });
  const c = freeCounts([p("text\r\nFree builder: `open:deepseek`\r\nmore", true), p("Free builder: open:deepseek", false), p("Free builder: open:nobody", true), p("the Free builder: open:hy4 in a sentence", true), p("Free builder: open:constructor", true), p(null, true)])!;
  assert.deepEqual(c, { deepseek: { built: 2, merged: 1 } });
  const get = (id: string, cs: typeof c | null) => countWords(BUILDERS.find((b) => b.id === id)!, cs).text;
  assert.equal(get("deepseek", c), "2 built, 1 merged"); assert.equal(get("hy4", c), "not on record"); assert.equal(get("mistral", c), "not on record"); assert.equal(get("claude", c), "not on record");
  assert.equal(freeCounts(null), null); assert.equal(get("deepseek", null), "could not read"); assert.equal(get("mistral", null), "not on record");
  assert.deepEqual(freeCounts([]), {});
});
test("the night shift never starts an order a browser builder has", async () => {
  const night = (number: number) => ({ number, state: "open", title: `Thing ${number} (runway 9)`, labels: [{ name: "night" }, { name: "train" }, { name: "engine:claude" }], body: "**Goal:** the list sorts by age\n\nBudget: 60 minutes, 2 tries, 300 lines\n\n## Files you may touch\n`src/list.ts`\n\n## Files you may not touch\n`.github/`\n\n## Checks\n- `npm test` passes\n", html_url: "" });
  const run = async (given: number[]) => {
    const put: string[] = [];
    const gh = async (m: string, path: string) => { if (m === "POST" && path.endsWith("/labels")) put.push(path); return m === "GET" && path.includes("/issues?") ? [night(1), night(2)] : []; };
    await nightStep({ gh, save: async () => {}, stopRun: async () => ({ ok: true, text: "" }), given: () => given }, "o/r", { enabled: true, startMinutes: 0, stopMinutes: 1439 } as never, emptyRecord(), Date.parse("2027-01-02T06:00:00Z"));
    return put.map((x) => x.match(/issues\/(\d+)/)![1]);
  };
  const free = await run([]); assert.ok(free.includes("1"), `nothing started: ${free}`);
  assert.ok(!(await run([1])).includes("1"));
});
test("words: builders, give, take back", () => {
  assert.deepEqual(buildersIntent("builders"), { kind: "list" }); assert.deepEqual(buildersIntent("Builders?"), { kind: "list" });
  assert.deepEqual(buildersIntent("give #123 to mimo"), { kind: "give", numbers: [123], to: "mimo" });
  assert.deepEqual(buildersIntent("give #1, #2 and #1 to Mistral Vibe Code."), { kind: "give", numbers: [1, 2], to: "Mistral Vibe Code" });
  assert.deepEqual(buildersIntent("take back #4"), { kind: "back", numbers: [4] });
  for (const no of ["", "give to mimo", "give #x to mimo", "give #0 to mimo", "give #1 please to mimo", "builders please", "give #1 to", "build #1"]) assert.equal(buildersIntent(no), null, no);
  assert.match(buildersText(null), /could not read/); assert.doesNotMatch(buildersText(null), /\b0 built/);
});
