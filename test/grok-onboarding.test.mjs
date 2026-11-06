import { test, describe } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";
import { GROK_LESSONS, GROK_CLASS_URL } from "../src/grok-onboarding.ts";

const env = { APEX_DOMAIN: "harbor.example.com" };
const URL_ = "https://harbor.example.com/onboarding/grok";
const call = (init, url = URL_) => worker.fetch(new Request(url, init), env, { waitUntil() {} });

describe("GET /onboarding/grok (Grok Bot Class onboarding)", () => {
  test("200 HTML", async () => {
    const res = await call();
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
  });

  test("HEAD: 200, no body", async () => {
    const res = await call({ method: "HEAD" });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "");
  });

  test("lists a link to Grok Bot Class for every lesson", async () => {
    const html = await (await call()).text();
    assert.ok(GROK_LESSONS.length >= 1);
    for (const l of GROK_LESSONS) {
      assert.ok(l.url.startsWith("https://grokbotclass.com/"), l.id);
      assert.ok(html.includes(`href="${l.url}"`) && html.includes(`data-lesson="${l.id}"`), l.id);
      assert.ok(html.includes(l.title), l.id);
    }
  });

  test("Progress Tracker section with one checkbox per lesson", async () => {
    const html = await (await call()).text();
    assert.match(html, /<section id="progress">\s*<h2>Progress Tracker<\/h2>/);
    const boxes = [...html.matchAll(/<input type="checkbox" name="lesson" value="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(boxes, GROK_LESSONS.map((l) => l.id));
  });

  test("Get Started button goes to Grok Bot Class", async () => {
    const html = await (await call()).text();
    const m = html.match(/<a class="cta" id="get-started" href="([^"]+)"[^>]*>Get Started<\/a>/);
    assert.ok(m);
    assert.equal(m[1], GROK_CLASS_URL);
    assert.equal(GROK_CLASS_URL, "https://grokbotclass.com/en");
  });

  test("lesson ids are unique", () => {
    assert.equal(new Set(GROK_LESSONS.map((l) => l.id)).size, GROK_LESSONS.length);
  });

  test("other methods: 405 with Allow", async () => {
    const res = await call({ method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  });
});
