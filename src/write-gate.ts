// The last gate before anything is written outside (runway 187, part 1).
// Pure: the caller passes the time in. No network, no model.
// Added from X post 2128957012197441573: harness comparisons, permissions and tools outside the model.

export function judgeWrite(
  write: any,
  caller: { isPerson: boolean },
  policy: any,
): { decision: "deny" | "ask" | "allow"; reason: string } {
  if (!policy) return { decision: "deny", reason: "policy that can't be read denies everything" };
  if (write.undoable && !caller.isPerson) return { decision: "deny", reason: "can't be undone, needs person at screen" };
  return { decision: "allow", reason: "ok" };
}

export function hookOk(event: { signature?: boolean }): boolean {
  return !!event.signature;
}
