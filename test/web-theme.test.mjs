// 18a–18c: the Harbor look for the Spaces web app — injection and AA contrast of the token pairs.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyToHtml, FILES } from "../web-theme/apply.mjs";

// Rowboat's web.html at the pinned ref (apps/x/apps/renderer/web.html), as Vite emits it.
const ROWBOAT_WEB = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Rowboat Spaces</title>
    <link rel="icon" type="image/png" href="/logo-only.png" />
    <style>html.dark, html.dark body { background-color: #252525; }</style>
    <script src="/theme.js"></script>
    <script type="module" crossorigin src="/assets/web-abc.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/web-abc.css">
  </head>
  <body><div id="root"></div></body>
</html>`;

describe("applying the look", () => {
  const out = applyToHtml(ROWBOAT_WEB);
  test("Night runs before Rowboat's theme script", () => assert.ok(out.indexOf("/harbor-night.js") < out.indexOf("/theme.js")));
  test("the Harbor stylesheet comes after the app's own CSS", () => assert.ok(out.indexOf("/harbor-theme.css") > out.indexOf("/assets/web-abc.css")));
  test("tab says Harbor with the Harbor mark", () => {
    assert.match(out, /<title>Harbor<\/title>/);
    assert.match(out, /href="\/harbor-mark\.svg"/);
    assert.doesNotMatch(out, /logo-only\.png/);
  });
  test("applying twice changes nothing", () => assert.equal(applyToHtml(out), out));
  test("a page without a head fails loudly", () => assert.throws(() => applyToHtml("<html><body></body></html>"), /no <head>/));
  test("every file it copies exists", () => { for (const f of FILES) assert.ok(readFileSync(new URL(`../web-theme/${f}`, import.meta.url)).length > 50); });
});

// WCAG contrast from the token values in harbor-theme.css.
const css = readFileSync(new URL("../web-theme/harbor-theme.css", import.meta.url), "utf8");
function tokens(selector) {
  const block = css.slice(css.indexOf(`${selector} {`)).split("}")[0];
  return Object.fromEntries([...block.matchAll(/--harbor-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
}
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("contrast (AA 4.5:1 for text)", () => {
  const day = tokens("html:root");
  const night = { ...day, ...tokens("html.dark") };
  for (const [name, t] of [["Day", day], ["Night", night]]) {
    for (const fg of ["ink", "muted", "brand", "tide", "signal", "danger"]) {
      for (const bg of ["ground", "surface", "raised"]) {
        if (bg === "raised" && !["ink", "muted"].includes(fg)) continue;
        test(`${name}: ${fg} on ${bg}`, () => assert.ok(ratio(t[fg], t[bg]) >= 4.5, `${t[fg]} on ${t[bg]} is ${ratio(t[fg], t[bg]).toFixed(2)}:1`));
      }
    }
    test(`${name}: text on a brand fill (ground on brand)`, () => assert.ok(ratio(t.ground, t.brand) >= 4.5));
    test(`${name}: glow is never a text token`, () => assert.doesNotMatch(css, /--(foreground|card-foreground|muted-foreground|primary-foreground)\s*:\s*var\(--harbor-glow\)/));
  }
});
