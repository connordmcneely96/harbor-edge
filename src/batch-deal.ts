// Runway 41: a batch of orders shared between builders, so nobody hands them out by hand.
// Pure code: no network, no clock, no model, no randomness.

export interface DealOrder { id: number; files: string[]; changesExisting: boolean; size: 1 | 2 | 3 }
export interface DealBuilder { name: string; takes: number; newFilesOnly: boolean; away: boolean }
export type DealResult =
  | { ok: true; given: { name: string; orders: number[] }[]; left: { id: number; why: string }[] }
  | { ok: false; error: string };

/**
 * Deal `orders` to `builders` one at a time, biggest `size` first (lower `id` first on a tie). An order naming a file
 * an earlier dealt order holds goes to that builder or is left. Neither list nor any object in it is ever changed.
 */
export function deal(orders: DealOrder[], builders: DealBuilder[]): DealResult {
  if (!Array.isArray(orders)) return { ok: false, error: "the orders are not a list" };
  if (!Array.isArray(builders)) return { ok: false, error: "the builders are not a list" };

  const ids = new Set<number>();
  for (const o of orders) {
    if (ids.has(o.id)) return { ok: false, error: `two orders have id ${o.id}` };
    ids.add(o.id);
  }
  const names = new Set<string>();
  for (const b of builders) {
    if (names.has(b.name)) return { ok: false, error: `two builders are named ${b.name}` };
    names.add(b.name);
  }
  for (const b of builders) {
    if (!Number.isInteger(b.takes) || b.takes < 0) return { ok: false, error: `builder ${b.name} has a takes that is not a whole number from 0 up` };
  }
  for (const o of orders) {
    if (o.size !== 1 && o.size !== 2 && o.size !== 3) return { ok: false, error: `order ${o.id} has a size other than 1, 2 or 3` };
  }

  const seq = [...orders].sort((a, b) => b.size - a.size || a.id - b.id);
  const count = builders.map(() => 0);
  const total = builders.map(() => 0);
  const got: number[][] = builders.map(() => []);
  const held: { id: number; by: number; files: string[] }[] = [];
  const left: { id: number; why: string }[] = [];

  const mayTake = (i: number, o: DealOrder): boolean =>
    !builders[i].away && count[i] < builders[i].takes && (!builders[i].newFilesOnly || !o.changesExisting);
  const give = (i: number, o: DealOrder): void => {
    got[i].push(o.id);
    count[i]++;
    total[i] += o.size;
    held.push({ id: o.id, by: i, files: o.files });
  };

  for (const o of seq) {
    const files = new Set(o.files);
    const sharers = held.filter((h) => h.files.some((f) => files.has(f)));
    if (sharers.length) {
      const bys = new Set(sharers.map((h) => h.by));
      const n = Math.min(...sharers.map((h) => h.id));
      // One builder holds every file it names: only that builder may get it, or it is left.
      if (bys.size === 1 && mayTake(sharers[0].by, o)) give(sharers[0].by, o);
      else left.push({ id: o.id, why: `shares a file with #${n}` });
      continue;
    }
    let pick = -1;
    for (let i = 0; i < builders.length; i++) {
      if (!mayTake(i, o)) continue;
      if (pick < 0 || total[i] < total[pick] || (total[i] === total[pick] && (count[i] < count[pick] || (count[i] === count[pick] && i < pick)))) pick = i;
    }
    if (pick >= 0) { give(pick, o); continue; }
    if (!builders.length || builders.every((b) => b.away)) left.push({ id: o.id, why: "no builder is here" });
    else if (builders.some((b, i) => !b.away && count[i] < b.takes)) left.push({ id: o.id, why: "only builders of new files have room" });
    else left.push({ id: o.id, why: "every builder is full" });
  }

  return {
    ok: true,
    given: builders.map((b, i) => ({ name: b.name, orders: [...got[i]].sort((a, b2) => a - b2) })),
    left: left.sort((a, b) => a.id - b.id),
  };
}
