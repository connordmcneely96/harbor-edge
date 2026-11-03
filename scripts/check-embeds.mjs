// setup.sh embeds every file under src/ (*.ts), plus wrangler.toml, package.json and tsconfig.json,
// between HARBOR_EOF markers. They must stay byte-identical to the real files (AGENTS.md rule 2).
// Exit 1 on drift, on a src file that is not embedded, or on an embedded file importing one that is not (637K).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const setup = readFileSync("setup.sh", "utf8");
const re = /cat > (\S+) <<'HARBOR_EOF'\n([\s\S]*?)HARBOR_EOF/g;
const embedded = new Set();
const bad = [];
for (const m of setup.matchAll(re)) {
  embedded.add(normalize(m[1]));
  if (!existsSync(m[1]) || readFileSync(m[1], "utf8") !== m[2]) bad.push(m[1]);
}
if (!embedded.size) {
  console.error("no HARBOR_EOF embeds found in setup.sh");
  process.exit(1);
}

// Every source file under src/ must be embedded, or the deployed build lacks it.
const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const missing = walk("src").filter((f) => f.endsWith(".ts") && !embedded.has(normalize(f)));

// Every relative import inside an embedded file must resolve to an embedded file.
const broken = [];
for (const f of embedded) {
  if (!f.endsWith(".ts")) continue;
  const src = readFileSync(f, "utf8");
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
    const base = normalize(join(dirname(f), m[1]));
    const hit = [base, `${base}.ts`, join(base, "index.ts")].find((c) => embedded.has(c));
    if (!hit) broken.push(`${f} imports ${m[1]}`);
  }
}

let fail = false;
if (bad.length) {
  console.error(`setup.sh is out of sync with: ${bad.join(", ")}. Copy each file into its HARBOR_EOF block unchanged.`);
  fail = true;
}
if (missing.length) {
  console.error(`not embedded in setup.sh: ${missing.join(", ")}. Add a HARBOR_EOF block for each (and mkdir -p its folder).`);
  fail = true;
}
if (broken.length) {
  console.error(`imports of files setup.sh does not embed: ${broken.join("; ")}.`);
  fail = true;
}
if (fail) process.exit(1);
console.log(`setup.sh embeds: ${embedded.size} file(s), all identical; every src file embedded`);
