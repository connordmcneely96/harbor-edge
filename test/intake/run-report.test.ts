// "@LLD Agent run intake": the reply never claims a result before the run, and the report leads with what happened.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { summarizeRun, IntakeBrain } from "../../src/intake.ts";

describe("intake run report", () => {
  test("Connor's 5 Nov run: six cards, one unreadable, queue lines folded", () => {
    const log = ["queued url:https://grokbot.dev|harbor-edge: lane engine at 2", "queued url:https://every.app|harbor-edge: lane engine at 2",
      "inbox: read 8 message(s)", "captures: 0 saved message(s), 0 link(s)", "candidates: 7", "unreadable x:2118070786535895350: 0 characters of content", "rowboat: posted 6 card(s)"];
    const out = summarizeRun(log, 17);
    assert.match(out.split("\n")[0], /^🧾 Intake run finished in 17s\. 📇 6 new cards in #team · 📭 1 couldn't be read .* · ⏳ 2 still waiting for a free lane\.$/);
    assert.doesNotMatch(out, /queued url:/);
    assert.match(out, /- rowboat: posted 6 card\(s\)/);
  });
  test("nothing new says so, with the reason the log gives", () => {
    const out = summarizeRun(["inbox: read 0 message(s)", "captures: 0 saved message(s), 0 link(s)", "candidates: 0"], 3);
    assert.match(out, /^🧾 Intake run finished in 3s\. No new cards\.\n\(candidates: 0\)/);
  });
  test("errors are counted, not hidden", () => assert.match(summarizeRun(["candidates: 2", "analyze url:x failed: 500"], 5), /🔴 1 error/));
});

describe("the start reply", () => {
  test("promises a report instead of claiming a result", async () => {
    const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: () => ({ toArray: () => [] }) }, list: async () => new Map(), get: async () => undefined, put: async () => {}, delete: async () => {}, setAlarm: async () => {} } };
    const b = new IntakeBrain(ctx as never, { INBOX_SPACE: "inbox" } as never);
    const out = await b.runNow("Connor", "sp", "rt");
    assert.match(out, /^▶️ Intake run started by Connor: reading #inbox/);
    assert.doesNotMatch(out, /no cards/i);
  });
});

describe("own links", () => {
  test("Rowboat uploads and web-app links are skipped; outside links are kept", () => {
    const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: () => ({ toArray: () => [] }) } } };
    const b = new IntakeBrain(ctx as never, { APEX_DOMAIN: "spaces.example.com", WEB_DOMAIN: "app.example.com" } as never) as unknown as { ownLink(l: string): boolean };
    assert.equal(b.ownLink("https://lld-team.spaces.example.com/s/01M6AS/b/abc?name=7BE2636B.png"), true);
    assert.equal(b.ownLink("https://app.example.com/lld-team/s/x"), true);
    assert.equal(b.ownLink("https://github.com/NVIDIA-NeMo"), false);
    assert.equal(b.ownLink("https://notspaces.example.com.evil.io/x"), false);
  });
});
