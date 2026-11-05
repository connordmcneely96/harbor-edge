#!/usr/bin/env node
// Applies the Harbor look to a built Spaces web app (deploy-web.sh calls this). Usage: node web-theme/apply.mjs <dist>
// Copies harbor-theme.css, harbor-night.js and harbor-mark.svg into <dist>, then in each HTML entry:
//   - runs harbor-night.js before Rowboat's theme.js (Night by default, before first paint)
//   - links harbor-theme.css last in <head>, so it overrides the app's own tokens
//   - names the tab "Harbor" with the Harbor mark as its icon
// Fails loudly if an entry doesn't look like Rowboat's web.html, so a Rowboat upgrade can't silently drop the look.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FILES = ["harbor-theme.css", "harbor-night.js", "harbor-mark.svg"];

export function applyToHtml(html) {
  if (!/<head>/i.test(html) || !/<\/head>/i.test(html)) throw new Error("no <head> in the built page");
  if (html.includes("/harbor-theme.css")) return html; // already applied
  let out = html;
  const night = '<script src="/harbor-night.js"></script>';
  out = /<script src="\/theme\.js"><\/script>/.test(out)
    ? out.replace(/<script src="\/theme\.js"><\/script>/, `${night}<script src="/theme.js"></script>`)
    : out.replace(/<head>/i, `<head>${night}`);
  out = out.replace(/<title>[^<]*<\/title>/i, "<title>Harbor</title>");
  out = out.replace(/<link rel="icon"[^>]*>/i, "");
  out = out.replace(/<\/head>/i, '<link rel="icon" type="image/svg+xml" href="/harbor-mark.svg"><meta name="theme-color" content="#0b1822"><link rel="stylesheet" href="/harbor-theme.css"></head>');
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2];
  if (!dist || !existsSync(dist)) throw new Error(`usage: apply.mjs <dist> (got ${dist})`);
  for (const f of FILES) copyFileSync(join(HERE, f), join(dist, f));
  let n = 0;
  for (const page of ["web.html", "index.html"]) {
    const p = join(dist, page);
    if (!existsSync(p)) continue;
    writeFileSync(p, applyToHtml(readFileSync(p, "utf8")));
    n++;
  }
  if (!n) throw new Error("no web.html or index.html in dist");
  console.log(`Harbor look applied to ${n} page(s)`);
}
