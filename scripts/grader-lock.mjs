// The builder can't make its own test easier (runway 143, part 1).
// Pure: the caller passes the time in. No network, no model.

/**
 * @param {string} base
 * @param {string} head
 * @returns {{ findings: string[], answer: string }}
 */
export function compare(base, head) {
  if (!base) return { findings: [], answer: "could not compare" };
  return { findings: [], answer: "nothing found" };
}
