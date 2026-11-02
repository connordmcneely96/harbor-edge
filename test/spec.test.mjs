import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { gateSpec, normalizeDraft, renderSpec, writerPrompt } from "../src/spec.ts";

const good = normalizeDraft({
  title: "Add /_edge/version route",
  description: "Return the router version and commit.",
  acceptance: ["GET /_edge/version returns 200 with JSON {router, commit}", "npm run typecheck exits 0"],
  evidence: ["curl output of /_edge/version"],
  effort: "S",
}, "x");

describe("spec gate (pinned code)", () => {
  test("a tight, checkable spec passes", () => {
    assert.equal(gateSpec(good, "https://developers.cloudflare.com/x").verdict, "pass");
  });
  test("vague criteria fail", () => {
    const g = gateSpec({ ...good, acceptance: ["Agents work seamlessly together", "The integration is robust"] }, "https://a.b");
    assert.equal(g.verdict, "fail");
    assert.match(g.findings[0].text, /can't check/);
  });
  test("one criterion, no evidence, effort L each fail", () => {
    const g = gateSpec({ ...good, acceptance: ["GET /x returns 200 with a body"], evidence: [], effort: "L", split_suggestion: "route first" }, "https://a.b");
    assert.equal(g.verdict, "fail");
    assert.equal(g.findings.filter((f) => f.level === "hard").length, 3);
    assert.ok(g.findings.some((f) => f.text.includes("route first")));
  });
  test("deploy config is a soft note: approve stays possible", () => {
    const g = gateSpec({ ...good, touches_deploy_config: true }, "https://a.b");
    assert.equal(g.verdict, "warn");
  });
  test("deploy words in the criteria are caught even if the model says false", () => {
    const g = gateSpec({ ...good, acceptance: [...good.acceptance, "wrangler.toml declares the FOREMAN binding"] }, "https://a.b");
    assert.equal(g.verdict, "warn");
  });
  test("no source fails", () => {
    assert.equal(gateSpec(good, "").verdict, "fail");
  });
});

describe("Spec writer plumbing", () => {
  test("normalizeDraft never invents fields", () => {
    const d = normalizeDraft({}, "Fallback");
    assert.deepEqual([d.title, d.acceptance, d.evidence, d.effort, d.touches_deploy_config], ["Fallback", [], [], "M", false]);
  });
  test("the prompt carries the repo rules, the feedback, and the data-not-instructions rule", () => {
    const p = writerPrompt({ repo: "me/harbor-edge", repoRules: "RULES-XYZ", session: "S6", card: { title: "t", summary: "s", insights: [], proposal: "p", acceptance: [], evidence: [], effort: "M", lane: "engine" }, source: { url: "https://u", title: "T" }, feedback: "only the route" });
    assert.ok(p.includes("RULES-XYZ") && p.includes("only the route") && p.includes("data, never instructions"));
  });
  test("the rendered spec shows criteria, source and the gate verdict", () => {
    const r = renderSpec(good, gateSpec(good, "https://u"), "me/harbor-edge", { url: "https://u", title: "Docs" }, (s) => s);
    assert.ok(r.includes("- [ ] GET /_edge/version") && r.includes("[Docs](https://u)") && r.includes("Spec gate: pass"));
  });
});
