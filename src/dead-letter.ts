// Try again a few times, then stop and tell someone (runway 192, part 1)
// Pure: the caller passes the time in. No network, no model.
// Added from X post 2120052514393633179: notification service design, retries with backoff.

// An error that will never succeed on retry stops at once.
const PERMANENT = ["not allowed", "not found"];

export function plan(attempts: number, error: string, now: number, random: number, cap: number): { wait: number; stop: boolean } {
  if (PERMANENT.some((p) => error.includes(p))) return { wait: 0, stop: true };
  const base = Math.min(Math.pow(2, Math.max(0, attempts)) * 1000, Math.max(0, cap));
  // `now` is kept for the caller's clock; the wait never depends on it, so a clock that moves back can't make it negative.
  void now;
  return { wait: Math.max(0, base + Math.max(0, random)), stop: attempts > 5 };
}

export function park<T extends Record<string, unknown>>(item: T, reason: string): T & { reason: string; parkedAt: number } {
  return { ...item, reason: reason.replace(/key[^ ]*/gi, "[redacted]"), parkedAt: Date.now() };
}
