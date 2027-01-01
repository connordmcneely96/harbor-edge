// A call that never answers must not hold up everything behind it (31 Dec: one did, and Harbor filed no build for the rest of the evening).
// No network and no model here. "No answer" is its own outcome: it never means refused, and never means done.

/** How long Harbor waits for one answer from GitHub. */
export const ANSWER_MS = 45_000;
/** The chat runs in a container that may have to wake up first. */
export const CHAT_MS = 90_000;
/** A pass over the build queue that has run longer than this is given up, so the next one may start. */
export const PASS_MS = 4 * 60_000;

export class NoAnswer extends Error {}

/** The promise, or NoAnswer after `ms`. The late answer is ignored; it can still have happened, so a caller asks before it tries again. */
export async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  work.catch(() => {}); // a failure after the wait is over is nobody's unhandled error
  try {
    return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new NoAnswer(`${what}: no answer in ${Math.round(ms / 1000)} seconds`)), ms); })]);
  } finally { clearTimeout(timer); }
}

/** One pass at a time, but a stuck pass is not waited for for ever. `run` starts one; `stuck` hears when one was given up. */
export class OnePass {
  private now: { at: number; work: Promise<void> } | null = null;
  async go(run: () => Promise<void>, stuck: (since: number) => void = () => {}, clock: () => number = Date.now, ms = PASS_MS): Promise<void> {
    const cur = this.now;
    if (cur && clock() - cur.at < ms) return cur.work;
    if (cur) stuck(cur.at);
    const mine = { at: clock(), work: Promise.resolve() };
    this.now = mine;
    mine.work = run().finally(() => { if (this.now === mine) this.now = null; }); // an old pass that ends late never clears the new one
    return mine.work;
  }
}
