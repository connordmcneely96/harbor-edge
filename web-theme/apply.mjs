#!/usr/bin/env node
// Applies the Harbor look to a built Spaces web app (deploy-web.sh calls this). Usage: node web-theme/apply.mjs <dist>
// Copies harbor-theme.css, harbor-night.js and harbor-mark.svg into <dist>, then in each HTML entry:
//   - runs harbor-night.js before Rowboat's theme.js (Night by default, before first paint)
//   - links harbor-theme.css last in <head>, so it overrides the app's own tokens
//   - names the tab "Harbor" with the Harbor mark as its icon
// Fails loudly if an entry doesn't look like Rowboat's web.html, so a Rowboat upgrade can't silently drop the look.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FILES = ["harbor-theme.css", "harbor-night.js", "harbor-home.js", "harbor-mark.svg"];

/** The Harbor app's settings, from deploy config: where its Bridge data lives and which Rowboat org it opens. */
export function appConfig(env) {
  const apex = (env.APEX_DOMAIN || "").trim();
  const org = (env.AGENT_ORG || "").trim();
  if (!/^[a-z0-9.-]+$/i.test(apex) || !/^[a-z0-9-]+$/i.test(org)) throw new Error("APEX_DOMAIN and AGENT_ORG are needed for the Harbor app");
  return `window.HARBOR = ${JSON.stringify({ api: `https://${org}.${apex}`, apex: `https://${apex}`, org })};\n`;
}

/** 634D: the Harbor app at /harbor/ on the same site, so it shares the Rowboat sign-in. */
export function installApp(dist, env) {
  const src = join(HERE, "..", "harbor-app");
  const out = join(dist, "harbor");
  mkdirSync(out, { recursive: true });
  const files = readdirSync(src).filter((f) => /\.(html|css|js|webmanifest)$/.test(f));
  for (const f of files) copyFileSync(join(src, f), join(out, f));
  writeFileSync(join(out, "config.js"), appConfig(env));
  if (!files.includes("index.html")) throw new Error("harbor-app has no index.html");
  return `Harbor app installed at /harbor/ (${files.length + 1} files)`;
}

export function applyToHtml(html) {
  if (!/<head>/i.test(html) || !/<\/head>/i.test(html)) throw new Error("no <head> in the built page");
  if (html.includes("/harbor-theme.css")) return html; // already applied
  let out = html;
  const night = '<script src="/harbor-home.js"></script><script src="/harbor-night.js"></script>';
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
  console.log(installApp(dist, process.env));
}
