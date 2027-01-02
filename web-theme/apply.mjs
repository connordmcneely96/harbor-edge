#!/usr/bin/env node
// Applies the Harbor look to a built Spaces web app (deploy-web.sh calls this). Usage: node web-theme/apply.mjs <dist>
// Copies harbor-theme.css, harbor-night.js and harbor-mark.svg into <dist>, then in each HTML entry:
//   - runs harbor-night.js before Rowboat's theme.js (Night by default, before first paint)
//   - links harbor-theme.css last in <head>, so it overrides the app's own tokens
//   - names the tab "Harbor" with the Harbor mark as its icon
// Fails loudly if an entry doesn't look like Rowboat's web.html, so a Rowboat upgrade can't silently drop the look.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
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

/** 172: the app's copy of the speech rules, made from src/speech-text.ts (plain JS, types removed). There is one set of rules; a test fails when the copy differs. */
export function speechRules(source = join(HERE, "..", "src", "speech-text.ts")) {
  const js = stripTypeScriptTypes(readFileSync(source, "utf8"));
  if (!/export function forSpeech\b/.test(js) || !/export function leftOver\b/.test(js) || !/export function chunks\b/.test(js)) throw new Error("src/speech-text.ts no longer exports forSpeech, leftOver and chunks");
  return `// Made from src/speech-text.ts by web-theme/apply.mjs. Do not edit: change the source.\n${js}`;
}

/** 634D: the Harbor app at /harbor/ on the same site, so it shares the Rowboat sign-in. */
export function installApp(dist, env) {
  const src = join(HERE, "..", "harbor-app");
  const out = join(dist, "harbor");
  mkdirSync(out, { recursive: true });
  const files = readdirSync(src).filter((f) => /\.(html|css|js|json|webmanifest|woff2|png|txt)$/.test(f));
  for (const f of files) copyFileSync(join(src, f), join(out, f));
  writeFileSync(join(out, "config.js"), appConfig(env));
  writeFileSync(join(out, "speech-rules.js"), speechRules());
  if (!files.includes("index.html")) throw new Error("harbor-app has no index.html");
  writeFileSync(join(out, "sw.js"), serviceWorker(out, readFileSync(join(src, "sw.js"), "utf8")));
  return `Harbor app installed at /harbor/ (${files.length + 2} files)`;
}

/** The service worker with this deploy's file list, and a build name that changes only when a file does (296). */
export function serviceWorker(out, source) {
  const names = readdirSync(out).filter((f) => !["sw.js", "index.html", "manifest.webmanifest", "fonts-license.txt"].includes(f) && !/^icon-/.test(f)).sort();
  const hash = createHash("sha256").update(source);
  for (const f of ["index.html", ...names]) hash.update(f).update(readFileSync(join(out, f)));
  const files = ["/harbor/", ...names.map((f) => `/harbor/${f}`), "/harbor-mark.svg"];
  const done = source.replace('const BUILD = "dev";', `const BUILD = "${hash.digest("hex").slice(0, 12)}";`).replace("const FILES = [];", `const FILES = ${JSON.stringify(files)};`);
  if (!/BUILD = "[0-9a-f]{12}"/.test(done) || !/FILES = \["/.test(done)) throw new Error("sw.js: the build lines were not found");
  return done;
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
  out = out.replace(/<\/head>/i, '<link rel="icon" type="image/svg+xml" href="/harbor-mark.svg"><meta name="theme-color" content="#08141d"><link rel="stylesheet" href="/harbor-theme.css"></head>');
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
