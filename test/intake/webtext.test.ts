// Intake never reads an error page, a file, or Rowboat's own sign-in-only links as an item's content (4 Nov).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { IntakeBrain } from "../../src/intake.ts";

function brain() {
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: () => ({ toArray: () => [] }) }, list: async () => new Map(), get: async () => undefined, put: async () => {}, setAlarm: async () => {} } };
  return new IntakeBrain(ctx as never, { APEX_DOMAIN: "spaces.example.com" } as never) as unknown as { webText(u: string): Promise<{ title: string; text: string }> };
}
const page = "<html><head><title>A real page</title></head><body>" + "Useful words about building agents. ".repeat(10) + "</body></html>";

describe("webText reads only real pages", () => {
  test("a normal HTML page is read", async () => {
    globalThis.fetch = (async () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
    const out = await brain().webText("https://example.org/post");
    assert.equal(out.title, "A real page");
    assert.ok(out.text.length > 140);
  });
  test("a 404 page is not content", async () => {
    globalThis.fetch = (async () => new Response(page.replace("A real page", "404 Not Found"), { status: 404, headers: { "content-type": "text/html" } })) as typeof fetch;
    assert.deepEqual(await brain().webText("https://example.org/gone"), { title: "", text: "" });
  });
  test("a video or other file is not content", async () => {
    globalThis.fetch = (async () => new Response("binary", { headers: { "content-type": "video/mp4" } })) as typeof fetch;
    assert.deepEqual(await brain().webText("https://cdn.example.org/clip.mp4"), { title: "", text: "" });
  });
  test("Rowboat's own links are never fetched", async () => {
    globalThis.fetch = (async () => { throw new Error("must not fetch"); }) as typeof fetch;
    assert.deepEqual(await brain().webText("https://lld-team.spaces.example.com/s/abc/b/123?name=demo.mp4"), { title: "", text: "" });
  });
});
