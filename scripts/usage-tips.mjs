// Weekly usage tips (runway 142). The pure rules live in src/usage-tips.ts so the Worker can use them; this file is the same
// module for scripts and tests, with no copy. Node strips the types.
export * from "../src/usage-tips.ts";
