import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { IntakeBrain, normalizeUrl, seenWebLinks } from "../../src/intake.ts";

describe("normalizeUrl (intake dedup)", () => {
  test("removes utm_* and fbclid, keeps other params", () => {
    assert.equal(
      normalizeUrl("https://developer.mozilla.org/en-US/docs/Web/API/URL?utm_source=x&utm_Medium=y&fbclid=abc&lang=en"),
      "https://developer.mozilla.org/en-US/docs/Web/API/URL?lang=en",
    );
  });
  test("removes fragments and trailing slashes", () => {
    assert.equal(normalizeUrl(" https://example.com/a/b/#section "), "https://example.com/a/b");
    assert.equal(normalizeUrl("https://example.com/?utm_campaign=z#top"), normalizeUrl("https://example.com"));
  });
  test("short and long links for the same item are equal", () => {
    const yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    assert.equal(normalizeUrl("https://youtu.be/dQw4w9WgXcQ?si=share&t=42"), yt);
    assert.equal(normalizeUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"), yt);
    assert.equal(normalizeUrl("https://twitter.com/someone/status/123?s=20"), normalizeUrl("https://x.com/other/status/123"));
  });
  test("non-http and unparseable input come back trimmed", () => {
    assert.equal(normalizeUrl(" not a url "), "not a url");
    assert.equal(normalizeUrl("mailto:a@b.c"), "mailto:a@b.c");
  });
});

describe("/_intake/run?url=", () => {
  test("returns 200 with normalized_url and does not start a run", async () => {
    const brain = Object.create(IntakeBrain.prototype) as IntakeBrain;
    let scheduled = false;
    Object.assign(brain, { env: { HARBOR_INTERNAL_KEY: "k" }, schedule: async () => { scheduled = true; } });
    const link = encodeURIComponent("https://example.com/post/?utm_source=x#c");
    const res = await brain.fetch(new Request(`https://h.example/_intake/run?key=k&url=${link}`));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { normalized_url: string };
    assert.equal(body.normalized_url, "https://example.com/post");
    assert.equal(scheduled, false);
  });
});

describe("one card per page, however it was shared (636H)", () => {
  test("www, http and tracking tags fold to one form", () => {
    const one = "https://example.com/blog/post";
    for (const form of [
      "http://www.example.com/blog/post/",
      "https://www.example.com/blog/post?utm_source=x&gclid=123",
      "https://example.com/blog/post?mc_cid=a&mc_eid=b#comments",
      "https://EXAMPLE.com/blog/post?igshid=z&ref_src=twsrc",
    ]) assert.equal(normalizeUrl(form), one, form);
  });
  test("real query parameters and paths are kept", () => {
    assert.equal(normalizeUrl("https://example.com/search?q=pumps&page=2"), "https://example.com/search?q=pumps&page=2");
    assert.notEqual(normalizeUrl("https://example.com/a"), normalizeUrl("https://example.com/b"));
    assert.equal(normalizeUrl("https://www2.example.com/a"), "https://www2.example.com/a");
  });
  test("a link saved before normalization is still recognised", () => {
    const seen = seenWebLinks([
      { url: "http://www.example.com/blog/post/?utm_campaign=old", status: "posted" },
      { url: null, status: "posted" },
    ]);
    assert.equal(seen.get(normalizeUrl("https://example.com/blog/post")), "posted");
    assert.equal(seen.size, 1);
  });
});
