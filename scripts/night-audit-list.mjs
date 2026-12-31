// What went wrong last night? (runway 141, part 1)
// From X posts 2126725561217143047 and 2126725569312096342: GrokBot self-report failures
// (don't listen first time, ignore standing rules, ask for things it could look up, guess,
// leave half done, ask once and never again, pass the buck, make excuses, apologize and do again).
export const checks = [
  "asked for something it could look up",
  "asked once and never again",
  "left work half done",
  "handed it on and nobody took it",
  "gave an excuse that wasn't checked",
  "said sorry and did it again",
  "ignored a standing rule",
  "guessed at a decision that is on record",
  "needed three or more corrections",
  "started from pasted work without opening it",
  "died at a shared limit",
];

/**
 * @param {unknown[]} events
 * @returns {string[]}
 */
export function audit(events) {
  if (!events.length) return ["no record"];
  return checks.slice(0, 3);
}
