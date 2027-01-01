// The builder's network watch (runway 146, part 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const yml = readFileSync(new URL("../.github/workflows/claude.yml", import.meta.url), "utf8");
const at = yml.indexOf("step-security/harden-runner@");
const step = yml.slice(yml.lastIndexOf("      - name:", at), yml.indexOf("      - uses: actions/checkout", at));

test("the watch is there once and pinned to one exact version", () => {
  assert.equal(yml.split("step-security/harden-runner@").length, 2);
  assert.match(step, /harden-runner@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
});

test("it says watch only: the action's own default would block the build", () => {
  assert.match(step, /^ {10}egress-policy: audit$/m);
});

test("it starts before anything is downloaded, and a fault in it never stops a build", () => {
  const first = yml.search(/^ {6}- uses: |^ {8}uses: /m);
  assert.ok(first > 0 && yml.slice(first).split("\n")[0].includes("harden-runner"), "another action runs before the watch");
  assert.match(step, /continue-on-error: true/);
});

test("it gets no key of ours", () => {
  assert.doesNotMatch(step, /secrets\.|api-key|use-policy-store/);
});
