// 630Y (runway 19): team data never goes to a provider that may train on it.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { assertDataRule, dataRulesLine, NO_TRAINING, route } from "../src/models.ts";
import { dataClass, secretLink } from "../src/intake.ts";

const withGemini = { GEMINI_API_KEY: "k" } as never;

describe("data class", () => {
  test("public links are public", () => {
    for (const u of ["https://www.youtube.com/watch?v=abc", "https://x.com/a/status/1", "https://github.com/every-app/every-app", "https://example.com/post?utm_source=x&page=2"]) {
      assert.equal(dataClass({ url: u }), "public", u);
    }
  });
  test("a private-Space save is the team's", () => assert.equal(dataClass({ url: "https://example.com", privateSpace: "sp1" }), "team"));
  test("secret links are the team's", () => {
    for (const u of [
      "https://docs.google.com/document/d/abc/edit?usp=sharing",
      "https://drive.google.com/file/d/abc/view",
      "https://www.dropbox.com/s/abc/plan.pdf?dl=0",
      "https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Signature=abc&X-Amz-Expires=60",
      "https://api.example.com/v1/x?token=abc",
      "https://example.com/invite?key=abc",
      "https://user:pass@example.com/",
      "https://www.notion.so/team/Plan-abc",
      "not a url",
    ]) assert.equal(secretLink(u), true, u);
  });
});

describe("routing and the guard", () => {
  test("public items may be read by Gemini; team items go to Workers AI even when Gemini is set", () => {
    assert.equal(route("intake.read", withGemini).provider, "gemini");
    assert.equal(route("intake.read", withGemini, "team").provider, "workers-ai");
    assert.equal(route("intake.read", withGemini, "team").data, "private");
  });
  test("every route that carries plans, notes or threads is on a no-training provider", () => {
    for (const t of ["intake.score", "sprint.plan", "spec.write", "lld.answer"] as const) assert.ok(NO_TRAINING.includes(route(t, withGemini).provider), t);
  });
  test("the guard refuses team data to Gemini and allows it to Workers AI", () => {
    // enforces: r-ea42ac08 (AGENTS.md: "never go around it", the data rule)
    assert.throws(() => assertDataRule(route("intake.read", withGemini), "team"), /data rule: intake\.read would send team data to gemini/);
    assert.doesNotThrow(() => assertDataRule(route("intake.read", withGemini, "team"), "team"));
    assert.doesNotThrow(() => assertDataRule(route("intake.read", withGemini), "public"));
  });
  test("status says where data goes", () => {
    assert.match(dataRulesLine(withGemini), /Workers AI only \(no training\)\. Gemini's free tier reads public pages and videos only\./);
    assert.match(dataRulesLine({} as never), /Gemini is off/);
  });
});
