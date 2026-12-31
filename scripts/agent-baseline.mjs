// Are our agents inside their limits? (runway 149, part 1)
// Prints the baseline controls. Nothing is checked yet.
import { readFileSync } from "node:fs";

const { controls } = JSON.parse(readFileSync(new URL("../docs/agent-baseline.json", import.meta.url), "utf8"));

console.log("What is running: agents");
console.log("Is it inside its limits: not checked");
console.log("Can we prove it: not checked");
for (const c of controls) {
  console.log(`${c.number} ${c.name}: not checked`);
}
