// Later (runway 306 / 649X): put a card off until a better moment, for yourself only, and the order the rest is shown in.
// The times are the phone's own. Harbor keeps them and says when a card is back.

const at = (now, days, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0, 0, 0);
const clock = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** The moments on offer. Tonight only while it is still ahead; Monday only when it isn't tomorrow. */
export function choices(now = new Date()) {
  const soon = new Date(now.getTime() + 3 * 3_600_000), toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: "In 3 hours", until: soon.getTime(), hint: clock(soon) },
    ...(now.getHours() < 17 ? [{ label: "Tonight", until: at(now, 0, 19).getTime(), hint: "19:00" }] : []),
    { label: "Tomorrow", until: at(now, 1, 8).getTime(), hint: "08:00" },
    ...(toMonday > 1 ? [{ label: "Monday", until: at(now, toMonday, 8).getTime(), hint: "08:00" }] : []),
  ];
}
/** "today 19:00", "tomorrow 08:00", "Mon 08:00", "12 Jan 08:00". */
export function backWord(until, now = new Date()) {
  const d = new Date(until), days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
  return `${days <= 0 ? "today" : days === 1 ? "tomorrow" : days < 7 ? d.toLocaleDateString(undefined, { weekday: "short" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${clock(d)}`;
}
const tier = (x) => (x.kind === "spec" ? 0 : { P0: 1, P1: 2, P2: 3 }[x.priority] ?? 4);
/** What holds others up first: a spec has a builder waiting on it, then by priority, then whoever has waited longest. */
export function rank(list, back = []) {
  const b = new Set(back);
  return [...(list ?? [])].sort((x, y) => tier(x) - tier(y) || Number(b.has(y.id)) - Number(b.has(x.id)) || (x.since ?? Infinity) - (y.since ?? Infinity));
}
/** The Bridge's data as this person sees it: what was put off is out of the list and out of the counts, and kept in `put`. */
export function awake(d, now = Date.now()) {
  if (!d) return d;
  const until = (x) => (d.later?.[x.id] > now ? d.later[x.id] : 0), put = (d.decide ?? []).filter(until), off = (k) => put.filter((x) => x.kind === k).length;
  return { ...d, decide: rank((d.decide ?? []).filter((x) => !until(x)), d.back), put: put.map((x) => ({ ...x, until: until(x) })).sort((a, b) => a.until - b.until),
    ...(d.queue ? { queue: { ...d.queue, cards: Math.max(0, d.queue.cards - off("card")), specs: Math.max(0, d.queue.specs - off("spec")) } } : {}) };
}
