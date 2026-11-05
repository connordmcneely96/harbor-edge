// EveryApp CLI entry (GOAL #69): `npm run everyapp -- --version` prints the CLI version pinned in
// package.json (config.everyappCli). Nothing is installed, deployed or fetched.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const version = pkg.config?.everyappCli ?? "unpinned";
const arg = (process.argv[2] ?? "help").toLowerCase();

if (arg === "--version" || arg === "-v" || arg === "version") {
  console.log(`everyapp ${version}`);
} else if (arg === "help" || arg === "--help") {
  console.log("everyapp: --version shows the EveryApp CLI version pinned in package.json (config.everyappCli).");
} else {
  console.error(`everyapp: unknown command "${arg}". Try: everyapp help`);
  process.exit(1);
}
