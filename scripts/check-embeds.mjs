// setup.sh embeds src/*.ts, wrangler.toml, package.json and tsconfig.json between HARBOR_EOF
// markers. They must stay byte-identical to the real files (AGENTS.md rule 2). Exit 1 on drift.
import { readFileSync } from "node:fs";

const setup = readFileSync("setup.sh", "utf8");
const re = /cat > (\S+) <<'HARBOR_EOF'\n([\s\S]*?)HARBOR_EOF/g;
let n = 0;
const bad = [];
for (const m of setup.matchAll(re)) {
  n++;
  if (readFileSync(m[1], "utf8") !== m[2]) bad.push(m[1]);
}
if (!n) {
  console.error("no HARBOR_EOF embeds found in setup.sh");
  process.exit(1);
}
if (bad.length) {
  console.error(`setup.sh is out of sync with: ${bad.join(", ")}. Copy each file into its HARBOR_EOF block unchanged.`);
  process.exit(1);
}
console.log(`setup.sh embeds: ${n} file(s), all identical`);
