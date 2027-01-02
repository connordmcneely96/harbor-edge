// Runway 41: plain code shares a batch of orders between several builders.
// Pure code: no network, no clock, no model, no randomness.

export interface DealOrder { id: number; files: string[]; changesExisting: boolean; size: 1 | 2 | 3 }
export interface DealBuilder { name: string; takes: number; newFilesOnly: boolean; away: boolean }
export type DealResult =
  | { ok: true; given: { name: string; orders: number[] }[]; left: { id: number; why: string }[] }
  | { ok: false; error: string };

export function deal(orders: DealOrder[], builders: DealBuilder[]): DealResult {
  const seenIds = new Set<number>();
  for (const o of orders) {
    if (seenIds.has(o.id)) return { ok: false, error: `two orders have the id ${o.id}.` };
    seenIds.add(o.id);
  }
  const seenNames = new Set<string>();
  for (const b of builders) {
    if (seenNames.has(b.name)) return { ok: false, error: `two builders have the name ${b.name}.` };
    seenNames.add(b.name);
  }
  for (const b of builders) {
    if (!Number.isInteger(b.takes) || b.takes < 0) return { ok: false, error: `builder ${b.name} has a takes that is not a whole number from 0 up.` };
  }
  for (const o of orders) {
    if (o.size !== 1 && o.size !== 2 && o.size !== 3) return { ok: false, error: `order ${o.id} has a size that is not 1, 2 or 3.` };
  }

  const totals = builders.map(() => 0);
  const counts = builders.map(() => 0);
  const assigned: number[][] = builders.map(() => []);
  // file -> the builder holding it and the lowest given order id naming it. Left orders hold no files.
  const holder = new Map<string, { builder: number; lowest: number }>();
  const left: { id: number; why: string }[] = [];

  const mayTake = (i: number, o: DealOrder): boolean => {
    const b = builders[i]!;
    return !b.away && counts[i]! < b.takes && !(b.newFilesOnly && o.changesExisting);
  };
  const give = (i: number, o: DealOrder): void => {
    totals[i] = totals[i]! + o.size;
    counts[i] = counts[i]! + 1;
    assigned[i]!.push(o.id);
    for (const f of o.files) {
      const h = holder.get(f);
      if (h) h.lowest = Math.min(h.lowest, o.id);
      else holder.set(f, { builder: i, lowest: o.id });
    }
  };

  const sorted = [...orders].sort((a, b) => b.size - a.size || a.id - b.id);
  for (const o of sorted) {
    const holders = new Set<number>();
    let lowestSharing = Infinity;
    for (const f of o.files) {
      const h = holder.get(f);
      if (h) { holders.add(h.builder); lowestSharing = Math.min(lowestSharing, h.lowest); }
    }
    if (holders.size > 0) {
      let only = -1;
      for (const h of holders) only = h;
      if (holders.size === 1 && mayTake(only, o)) give(only, o);
      else left.push({ id: o.id, why: `shares a file with #${lowestSharing}` });
      continue;
    }

    let best = -1;
    for (let i = 0; i < builders.length; i++) {
      if (!mayTake(i, o)) continue;
      if (best < 0 || totals[i]! < totals[best]! || (totals[i] === totals[best] && counts[i]! < counts[best]!)) best = i;
    }
    if (best >= 0) { give(best, o); continue; }

    let why: string;
    if (builders.length === 0 || builders.every((b) => b.away)) {
      why = "no builder is here";
    } else if (
      o.changesExisting &&
      builders.some((b, i) => !b.away && counts[i]! < b.takes) &&
      builders.every((b, i) => b.away || counts[i]! >= b.takes || b.newFilesOnly)
    ) {
      why = "only builders of new files have room";
    } else {
      why = "every builder is full";
    }
    left.push({ id: o.id, why });
  }

  left.sort((a, b) => a.id - b.id);
  return {
    ok: true,
    given: builders.map((b, i) => ({ name: b.name, orders: [...assigned[i]!].sort((a, c) => a - c) })),
    left,
  };
}
