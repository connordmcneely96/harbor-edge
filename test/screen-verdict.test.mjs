// Browser check verdict tests (runway 131, part 1, issue #349).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SCREENS } from "../scripts/look.mjs";
import {
  STATUS_BLOCKED, STATUS_FAILED, STATUS_NOT_TESTED, STATUS_PASSED,
  TOTAL_FAILED, TOTAL_NOT_FINISHED, TOTAL_PASSED,
  formatVerdictReport, runScreenVerdict, totalVerdict,
} from "../scripts/screen-verdict.mjs";

test("proof: a planted broken button is failed with a picture", async () => {
  const res = await runScreenVerdict({
    changedFiles: ["harbor-app/deck.js"],
    runner: async (checks) => checks.map((c) => ({ ...c, status: STATUS_FAILED, why: "button #hero-go did not open .deck-card", picture: "decide-deck-fail.png" })),
  });
  assert.equal(res.total, TOTAL_FAILED);
  assert.equal(res.checks[0].status, STATUS_FAILED);
  const md = formatVerdictReport(res);
  assert.match(md, /decide-deck-fail\.png/);
  assert.match(md, /failed/);
});

test("proof: a browser that won't start makes all checks blocked, not failed", async () => {
  const res = await runScreenVerdict({
    changedFiles: ["harbor-app/deck.js"],
    runner: async (checks) => checks.map((c) => ({ ...c, status: STATUS_BLOCKED, why: "browser did not start: chrome missing" })),
  });
  assert.equal(res.total, TOTAL_NOT_FINISHED);
  assert.equal(res.checks.every((c) => c.status === STATUS_BLOCKED), true);
  assert.equal(res.checks.some((c) => c.status === STATUS_FAILED), false);
});

test("proof: a new unmapped app file lists every screen as not tested and gives 'not finished'", async () => {
  const res = await runScreenVerdict({ changedFiles: ["harbor-app/brand-new-widget.js"] });
  assert.equal(res.unmapped, true);
  assert.equal(res.total, TOTAL_NOT_FINISHED);
  assert.equal(res.checks.length, SCREENS.length);
  assert.equal(res.checks.every((c) => c.status === STATUS_NOT_TESTED), true);
});

test("proof: a change to docs only lists no screens and says so", async () => {
  const res = await runScreenVerdict({ changedFiles: ["docs/readme.md", "AGENTS.md"] });
  assert.equal(res.docsOnly, true);
  assert.deepEqual(res.screens, []);
  assert.match(formatVerdictReport(res), /No screens touched/);
});

test("total is passed only when every check passed", () => {
  assert.equal(totalVerdict([{ status: STATUS_PASSED }, { status: STATUS_PASSED }]), TOTAL_PASSED);
  assert.equal(totalVerdict([{ status: STATUS_PASSED }, { status: STATUS_BLOCKED }]), TOTAL_NOT_FINISHED);
  assert.equal(totalVerdict([{ status: STATUS_PASSED }, { status: STATUS_NOT_TESTED }]), TOTAL_NOT_FINISHED);
  assert.equal(totalVerdict([{ status: STATUS_PASSED }, { status: STATUS_FAILED }]), TOTAL_FAILED);
  assert.equal(totalVerdict([]), TOTAL_NOT_FINISHED);
});

test("break: empty input and concurrent checks", async () => {
  const [a, b] = await Promise.all([
    runScreenVerdict({ changedFiles: [] }),
    runScreenVerdict({ changedFiles: ["harbor-app/settings.js"], runner: async (checks) => checks.map((c) => ({ ...c, status: STATUS_PASSED })) }),
  ]);
  assert.equal(a.docsOnly, true);
  assert.equal(b.total, TOTAL_PASSED);
});
