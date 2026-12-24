// Sprint train dispatcher (runway 69 / 640T): the pinned rules of scripts/dispatch.mjs.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MARK, DEFAULT_CAP, DEFAULT_FALLBACK_HOURS, answeredIssues, dependsOn, dispatchBody, engineCaps, engineOf, fallbackHours, plan } from "../scripts/dispatch.mjs";

const issue = (number, labels, body = "", comments = []) => ({ number, labels, body, comments });
const sent = { user: "connordmcneely96", body: `${MARK}\n@claude run this GOAL` };
const failed = { user: "claude[bot]", body: "Claude encountered an error" };

describe("dispatcher: slots, order and the kill switch", () => {
  test("starts the lowest-numbered ready issues up to the cap, and no more", () => {
    const issues = [7, 3, 5, 9, 11, 13].map((n) => issue(n, ["ready"]));
    const a = plan({ issues });
    assert.equal(DEFAULT_CAP, 4);
    assert.deepEqual(a.map((x) => [x.type, x.issue]), [["dispatch", 3], ["dispatch", 5], ["dispatch", 7], ["dispatch", 9]]);
  });

  test("a building issue holds its slot; a merge (the issue gone) frees it", () => {
    const building = [1, 2, 3, 4].map((n) => issue(n, ["ready", "building"], "", [sent]));
    assert.deepEqual(plan({ issues: [...building, issue(5, ["ready"])] }), []);
    const a = plan({ issues: [...building.slice(1), issue(5, ["ready"])] });
    assert.deepEqual(a.map((x) => x.issue), [5]);
  });

  test("the kill switch stops everything; an issue nobody marked ready never starts", () => {
    assert.deepEqual(plan({ issues: [issue(1, ["ready"])], enabled: false }), []);
    assert.deepEqual(plan({ issues: [issue(1, ["engine:claude"]), issue(2, ["needs-human", "ready"])] }), []);
  });

  test("an issue waits until everything it depends on is closed as completed", () => {
    assert.deepEqual(dependsOn("Goal\nDepends on: #12, #13\nmore"), [12, 13]);
    const issues = [issue(20, ["ready"], "Depends on: #12"), issue(21, ["ready"])];
    assert.deepEqual(plan({ issues }).map((x) => x.issue), [21]);
    assert.deepEqual(plan({ issues, done: new Set([12]) }).map((x) => x.issue), [20, 21]);
  });

  test("one failed build is retried once; two hand the issue to a person and free the slot", () => {
    const once = issue(1, ["ready", "building"], "", [sent, failed]);
    assert.deepEqual(plan({ issues: [once] }), [{ type: "retry", issue: 1, attempt: 2, engine: "claude" }]);
    const twice = issue(1, ["ready", "building"], "", [sent, failed, sent, failed]);
    const a = plan({ issues: [twice, issue(2, ["ready"])], cap: 1 });
    assert.deepEqual(a.map((x) => [x.type, x.issue]), [["needs-human", 1], ["dispatch", 2]]);
    // Someone else typing the same words is not a builder failure.
    assert.deepEqual(plan({ issues: [issue(1, ["ready", "building"], "", [sent, { user: "stranger", body: "encountered an error" }])] }), []);
  });
});

describe("dispatcher: one engine per issue", () => {
  test("no engine label means Claude; two labels or an unknown engine goes to a person", () => {
    assert.equal(engineOf(issue(1, ["ready"])), "claude");
    assert.equal(engineOf(issue(1, ["engine:grok"])), "grok");
    assert.equal(engineOf(issue(1, ["engine:grok", "engine:gemini"])), null);
    assert.equal(engineOf(issue(1, ["engine:deepseek"])), null);
    const a = plan({ issues: [issue(1, ["ready", "engine:grok", "engine:claude"]), issue(2, ["ready"])] });
    assert.equal(a[0].type, "needs-human");
    assert.deepEqual([a[1].type, a[1].issue, a[1].engine], ["dispatch", 2, "claude"]);
  });

  test("Grok and Gemini hold at most two slots each, so they cannot stall the Claude builder", () => {
    const issues = [1, 2, 3].map((n) => issue(n, ["ready", "engine:grok"])).concat([issue(4, ["ready", "engine:gemini"]), issue(5, ["ready"]), issue(6, ["ready"])]);
    const a = plan({ issues });
    assert.deepEqual(a.map((x) => `${x.issue}:${x.engine}`), ["1:grok", "2:grok", "4:gemini", "5:claude"]);
    assert.deepEqual(engineCaps("grok=1, gemini=3, deepseek=9, claude=x"), { grok: 1, gemini: 3 });
    assert.deepEqual(plan({ issues, caps: engineCaps("grok=1") }).map((x) => x.issue), [1, 4, 5, 6]);
  });

  test("only Claude is mentioned; Grok and Gemini get a patch-only hand-off that names the issue to close", () => {
    assert.match(dispatchBody({ number: 9 }, 1), /@claude run this GOAL \(dispatch attempt 1\)[\s\S]*Closes #9/);
    for (const e of ["grok", "gemini"]) {
      const b = dispatchBody({ number: 9 }, 1, e);
      assert.ok(b.startsWith(MARK));
      assert.doesNotMatch(b, /@claude/);
      assert.match(b, /one patch through Harbor/);
      assert.match(b, /never pushes, merges or deploys/);
      assert.match(b, /Closes #9/);
    }
    // A Grok or Gemini slot is never "retried" by mentioning the Claude builder.
    assert.deepEqual(plan({ issues: [issue(1, ["ready", "building", "engine:grok"], "", [sent, failed])] }), []);
  });
});

describe("dispatcher workflow", () => {
  const yml = readFileSync(new URL("../.github/workflows/dispatch.yml", import.meta.url), "utf8");
  test("it can read the repo and nothing else, and it holds no merge or deploy step", () => {
    assert.match(yml, /permissions:\n  contents: read\n/);
    assert.doesNotMatch(yml, /contents: write|pull-requests: write|wrangler|deploy\.yml|gh pr merge/);
    assert.match(yml, /github\.event\.pull_request\.merged == true/);
    assert.match(yml, /github\.event\.label\.name == 'ready'/);
  });

  test("a run with nothing to do can't push out a real one: the group and the job use the same condition", () => {
    const flat = (x) => x.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    const group = /group: >-\n([\s\S]*?)\n  cancel-in-progress: false/.exec(yml)[1];
    const job = /    if: \|\n([\s\S]*?)\n    runs-on:/.exec(yml)[1];
    assert.equal(flat(group), `\${{ (${flat(job)}) && 'dispatch' || format('dispatch-skipped-{0}', github.run_id) }}`);
  });
});

describe("dispatcher: a quiet Grok or Gemini hand-off moves to Claude", () => {
  const now = Date.parse("2026-12-24T06:00:00Z");
  const note = (engine, at) => ({ user: "connordmcneely96", body: dispatchBody({ number: 1 }, 1, engine), at });
  const held = (n, engine, at) => issue(n, ["ready", "building", `engine:${engine}`], "", [note(engine, at)]);

  test("moves after the limit, not before, and never when it is off or the switch is off", () => {
    const old = held(1, "grok", "2026-12-24T00:00:00Z"), fresh = held(2, "gemini", "2026-12-24T00:00:01Z");
    assert.equal(DEFAULT_FALLBACK_HOURS, 6);
    assert.deepEqual(plan({ issues: [old, fresh], now }), [{ type: "fallback", issue: 1, attempt: 1, engine: "claude", from: "grok" }]);
    assert.deepEqual(plan({ issues: [old], now, fallback: 0 }), []);
    assert.deepEqual(plan({ issues: [old], now, enabled: false }), []);
  });

  test("a returned patch or an open pull request keeps it where it is", () => {
    const answered = answeredIssues([
      { pull: true, body: "Closes #1", labels: [] },
      { pull: false, body: "Patch for #2", labels: ["hub"] },
      { pull: false, body: "mentions #3", labels: ["train"] },
    ]);
    assert.deepEqual([...answered], [1, 2]);
    assert.deepEqual(plan({ issues: [held(1, "grok", "2026-12-23T00:00:00Z")], now, answered }), []);
  });

  test("a Claude build is never moved, and a hand-off with no readable time waits", () => {
    assert.deepEqual(plan({ issues: [issue(1, ["building"], "", [{ ...sent, at: "2026-12-20T00:00:00Z" }]), held(2, "grok", undefined)], now }), []);
  });

  test("the slot stays held, and the first engine gets its own cap back", () => {
    const issues = [held(1, "grok", "2026-12-23T00:00:00Z"), held(2, "grok", "2026-12-24T05:00:00Z"), issue(3, ["ready", "engine:grok"]), issue(4, ["ready"])];
    assert.deepEqual(plan({ issues, now, cap: 3 }).map((x) => [x.type, x.issue]), [["fallback", 1], ["dispatch", 3]]);
  });

  test("after the move, Claude gets its retry and then a person: the first engine's note is not counted", () => {
    const moved = (...after) => issue(1, ["ready", "building", "engine:claude"], "", [note("grok", "2026-12-23T00:00:00Z"), sent, ...after]);
    assert.deepEqual(plan({ issues: [moved(failed)], now }).map((x) => [x.type, x.attempt]), [["retry", 2]]);
    assert.deepEqual(plan({ issues: [moved(failed, sent, failed)], now }).map((x) => x.type), ["needs-human"]);
  });

  test("the hours setting: default, a number, off, and junk", () => {
    assert.deepEqual([undefined, "", "4", "0", "soon", "-1"].map(fallbackHours), [6, 6, 4, 0, 6, 6]);
  });

  test("Harbor's timer, GitHub's workflow and wrangler agree", () => {
    const yml = readFileSync(new URL("../.github/workflows/dispatch.yml", import.meta.url), "utf8");
    assert.match(yml, /repository_dispatch:\n\s+types: \[train\]/);
    assert.equal(yml.match(/github\.event_name == 'repository_dispatch'/g).length, 2, "the group and the job agree");
    const cron = /WATCH_CRON = "([^"]+)"/.exec(readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8"))[1];
    assert.ok(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8").includes(`"${cron}"`));
  });
});
