// Night check tests (runway 81, part 1, issue #333).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECK_ORDER, EXIT_CANT_RUN, EXIT_FAULT, EXIT_OK, formatNightReport, isLocalUrl, runNightCheck } from "../scripts/night-check.mjs";

const ALL_PASS = () => CHECK_ORDER.map((check) => ({ check, ok: true }));
const failOnly = (name, extra) => CHECK_ORDER.map((check) => (check === name ? { check, ok: false, ...extra } : { check, ok: true }));

test("proof: planted blank screen is found twice with its steps", async () => {
  const res = await runNightCheck({
    screens: [{ id: "Bridge", go: "#/bridge" }],
    checkRunner: async () => failOnly("not-blank", { steps: ["Open #/bridge"], expected: "content visible", actual: "blank", picture: "bridge.png" }),
  });
  assert.equal(res.exitCode, EXIT_FAULT);
  assert.equal(res.fault.screen, "Bridge");
  assert.equal(res.fault.check, "not-blank");
  const md = formatNightReport(res);
  assert.match(md, /Open #\/bridge/);
  assert.match(md, /bridge\.png/);
});

test("proof: planted dead button is found", async () => {
  const res = await runNightCheck({
    screens: [{ id: "Settings", go: "#/bridge", tap: "#settings-open" }],
    checkRunner: async () => failOnly("button-works", { actual: "button did nothing" }),
  });
  assert.equal(res.exitCode, EXIT_FAULT);
  assert.equal(res.fault.check, "button-works");
});

test("proof: a fault that happens once in two tries is not reported", async () => {
  const res = await runNightCheck({
    screens: [{ id: "Bridge", go: "#/bridge" }],
    checkRunner: async (_s, attempt) => (attempt === 1 ? failOnly("no-side-scroll", { actual: "flake" }) : ALL_PASS()),
  });
  assert.equal(res.exitCode, EXIT_OK);
  assert.equal(res.fault, null);
});

test("proof: an outside address is refused with exit code 2", async () => {
  assert.equal(isLocalUrl("https://harbor.example.com"), false);
  assert.equal(isLocalUrl("http://127.0.0.1:8787"), true);
  assert.equal(isLocalUrl("http://localhost:8787"), true);
  const res = await runNightCheck({ screens: [{ id: "Bridge", go: "#/bridge" }], targetUrl: "https://harbor.example.com", checkRunner: async () => ALL_PASS() });
  assert.equal(res.exitCode, EXIT_CANT_RUN);
  assert.match(res.reason, /refused outside address/);
});

test("proof: a browser that won't start ends with exit code 2", async () => {
  const res = await runNightCheck({
    screens: [{ id: "Bridge", go: "#/bridge" }],
    checkRunner: async () => { throw new Error("browser did not start"); },
  });
  assert.equal(res.exitCode, EXIT_CANT_RUN);
  assert.match(formatNightReport(res), /could not run/);
});

test("multiple reproducible faults return one full fault and count the rest by name", async () => {
  const res = await runNightCheck({
    screens: [{ id: "Bridge", go: "#/bridge" }, { id: "Spaces", go: "#/spaces" }],
    checkRunner: async (screen) => failOnly("no-side-scroll", { actual: `${screen.id} scrolled` }),
  });
  assert.equal(res.exitCode, EXIT_FAULT);
  assert.equal(res.fault.screen, "Bridge");
  assert.deepEqual(res.otherFaults, ["Spaces: no-side-scroll"]);
});

test("deadline stops cleanly and reports unreached screens once", async () => {
  let now = 0;
  const res = await runNightCheck({
    screens: [{ id: "One", go: "#/one" }, { id: "Two", go: "#/two" }, { id: "Three", go: "#/three" }],
    clock: () => now,
    deadlineMs: 100,
    checkRunner: async () => { now = 200; return ALL_PASS(); },
  });
  assert.equal(res.exitCode, EXIT_OK);
  assert.deepEqual(res.unreached, ["Two", "Three"]);
});
