// Prove it was broken first (runway 281, part 1)
// From X posts 2136804880820142381 (Isolate, Build, Prove, Ship) and
// 2133566261262995619 (software factory gates, verify must exit 0).

/** @param {string} kind */
export function proofFor(kind) {
  if (kind === "bug") return "failing test";
  if (kind === "screen") return "before and after picture";
  if (kind === "speed") return "same timing ten times";
  return "old tests unchanged";
}
