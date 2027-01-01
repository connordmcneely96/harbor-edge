// Runway 72, 113, 131: what the look at the app covers, and that it never calls something it didn't see a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
// @ts-expect-error plain JS, no types
import { NOT_HERE, SCREENS, plan, report, verdict } from "../scripts/look.mjs";
const app = readdirSync("harbor-app").filter((f) => f.endsWith(".js"));
test("every file of the app is looked at, or named as not looked at", () => {
  const drawn = new Set(SCREENS.flatMap((s: { files: string[] }) => s.files));
  assert.deepEqual(app.filter((f) => !drawn.has(f) && !(f in NOT_HERE)), [], "add the new screen to scripts/look.mjs");
  assert.deepEqual([...drawn].filter((f) => !existsSync(`harbor-app/${f as string}`)), []);
});
test("the plan comes from the change", () => {
  assert.deepEqual(plan(["src/intake.ts"]), { screens: [], missed: [] }); assert.deepEqual(plan(["harbor-app/agents.js"]), { screens: ["Agents"], missed: [] });
  assert.equal(plan(["harbor-app/app.css"]).screens.length, SCREENS.length); assert.equal(plan(["web-theme/apply.mjs"]).screens.length, SCREENS.length); assert.equal(plan(undefined).screens.length, SCREENS.length);
  assert.match(plan(["harbor-app/sw.js", "harbor-app/brand-new.js"]).missed.join(), /sw\.js \(offline copy\).*brand-new\.js \(no screen/);
});
test("four words, and the worst one wins; a machine that couldn't look has passed nothing", () => {
  const r = (word: string, id = "A", at = "390") => ({ id, at, word, why: word === "failed" ? ["cut | off `x`\n<b>"] : [] });
  assert.equal(verdict([]), "not tested"); assert.equal(verdict([r("passed"), r("blocked")]), "blocked"); assert.equal(verdict([r("blocked"), r("failed")]), "failed"); assert.equal(verdict([r("passed")]), "passed");
  const t = report([r("failed"), r("passed", "B")], ["sw.js"]); assert.match(t, /\| A \| 🔴 Failed: cut {3}off {2}x {3}b {2}\| ◻️ Not tested \|/); assert.match(t, /Not tested here: sw\.js/);
});
// enforces: r-93d7529c (AGENTS.md: "Never put a real name, message or plan there")
test("the made-up world holds nothing real, and the job reads only", () => {
  const w = readFileSync("test/look/world.mjs", "utf8"); assert.doesNotMatch(w, /connor|kurt|leadershiplegacy|nexus-prime|rbk_|@[a-z]+\.com/i);
  const y = readFileSync(".github/workflows/ci.yml", "utf8"); assert.match(y, /look\.mjs/); assert.doesNotMatch(y, /secrets\.|contents: write|pull_request_target/);
});
