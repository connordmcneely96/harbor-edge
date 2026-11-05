import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { GROK_BOT_TEMPLATES, GROK_TEMPLATES_VERSION, GUIDE_TEMPLATE_SOURCES, grokTemplatesRoute, parseGuideTemplate, parseGuideTemplates } from "../src/grok-bot-templates.ts";

describe("Grok Bot Guide templates (GOAL #61)", () => {
  test("test-grok-templates-parsed", () => {
    assert.equal(GROK_BOT_TEMPLATES.length, GUIDE_TEMPLATE_SOURCES.length);
    const slugs = GROK_BOT_TEMPLATES.map((t) => t.slug);
    for (const s of ["marketing", "sales", "engineering", "recruiting"]) assert.ok(slugs.includes(s), s);
    assert.equal(new Set(slugs).size, slugs.length);
    for (const t of GROK_BOT_TEMPLATES) {
      assert.match(t.slug, /^[a-z0-9-]+$/);
      assert.ok(t.function && t.summary, t.slug);
      assert.ok(t.steps.length >= 1 && t.steps.every(Boolean), t.slug);
      assert.ok(t.tools.length >= 1, t.slug);
    }
    const eng = GROK_BOT_TEMPLATES.find((t) => t.slug === "engineering");
    assert.equal(eng.function, "Engineering");
    assert.equal(eng.steps.length, 4);
    assert.deepEqual(eng.tools, ["GitHub issues", "spec gate", "Rowboat thread"]);
  });

  test("parser rejects malformed templates", () => {
    const bad = [
      "function: X\nsummary: y\nsteps:\n- a",                 // no slug
      "slug: Bad Slug\nfunction: X\nsummary: y\nsteps:\n- a",  // bad slug
      "slug: a\nsummary: y\nsteps:\n- a",                      // no function
      "slug: a\nfunction: X\nsummary: y",                      // no steps
      "slug: a\nfunction: X\nsummary: y\n- a\nsteps:",         // item outside steps
      "slug: a\nslug: b\nfunction: X\nsummary: y\nsteps:\n- a", // duplicate key
      "slug: a\nfunction: X\nsummary: y\nrun: rm -rf\nsteps:\n- a", // unknown key
      "slug: a\nfunction: X\nsummary: y\nsteps: inline\n- a",  // inline steps
    ];
    for (const t of bad) assert.equal(parseGuideTemplate(t).ok, false, t);
    const ok = parseGuideTemplate("# comment\nslug: a\nfunction: X\nsummary: y\n\nsteps:\n- one\n- two");
    assert.deepEqual(ok, { ok: true, template: { slug: "a", function: "X", summary: "y", steps: ["one", "two"], tools: [] } });
    const one = "slug: a\nfunction: X\nsummary: y\nsteps:\n- s";
    assert.throws(() => parseGuideTemplates([one, one]), /duplicate slug a/);
  });

  test("route lists slugs and summaries, and serves one playbook by slug", async () => {
    const list = await grokTemplatesRoute(new URL("https://h.example/_intake/grok-templates")).json();
    assert.equal(list.ok, true);
    assert.equal(list.version, GROK_TEMPLATES_VERSION);
    assert.equal(list.count, GROK_BOT_TEMPLATES.length);
    assert.deepEqual(Object.keys(list.templates[0]).sort(), ["function", "slug", "summary"]);
    const one = await grokTemplatesRoute(new URL("https://h.example/_intake/grok-templates?slug=sales")).json();
    assert.equal(one.template.slug, "sales");
    assert.ok(one.template.steps.length > 0);
    const miss = grokTemplatesRoute(new URL("https://h.example/_intake/grok-templates?slug=nope"));
    assert.equal(miss.status, 404);
  });
});
