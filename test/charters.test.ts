// Runway 138: every charter in docs/charters is ready to use, and no two bots do the same job.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { CHARTER_DIR, checkCharter, rosterCheck } from "../src/charter.ts";

const all = readdirSync(CHARTER_DIR).filter((f) => f.endsWith(".md")).map((f) => ({ f, text: readFileSync(`${CHARTER_DIR}/${f}`, "utf8") }));

test("each charter passes the charter check", () => {
  assert.ok(all.length >= 4);
  for (const { f, text } of all) assert.deepEqual(checkCharter(text).findings.map((x) => x.text), [], f);
});

test("no two have the same job, and a charter with its stop rule cut out fails", () => {
  assert.deepEqual(rosterCheck(all.map((x) => x.text)), []);
  assert.equal(checkCharter(all[0]!.text.replace(/## Where it stops[\s\S]*?(?=## )/, "")).ok, false);
});
