// Deal shares one batch of orders between several builders: biggest size first,
// a file always stays with the builder that already holds it. Pure code: no
// network, no clock, no model, no randomness. The inputs are never changed.

export interface DealOrder { id: number; files: string[]; changesExisting: boolean; size: 1 | 2 | 3 }
export interface DealBuilder { name: string; takes: number; newFilesOnly: boolean; away: boolean }
export type DealResult =
  | { ok: true; given: { name: string; orders: number[] }[]; left: { id: number; why: string }[] }
  | { ok: false; error: string };

function isWholeNumberUp(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) && v >= 0;
}

function validate(orders: DealOrder[], builders: DealBuilder[]): { ok: false; error: string } | null {
  const seenIds = new Set<number>();
  for (const o of orders) {
    if (seenIds.has(o.id)) return { ok: false, error: `Order id ${o.id} is on record more than once.` };
    seenIds.add(o.id);
    if (o.size !== 1 && o.size !== 2 && o.size !== 3) {
      return { ok: false, error: `Order ${o.id} has size ${o.size}, which is not 1, 2, or 3.` };
    }
  }
  const seenNames = new Set<string>();
  for (const b of builders) {
    if (seenNames.has(b.name)) return { ok: false, error: `Builder ${b.name} is on record more than once.` };
    seenNames.add(b.name);
    if (!isWholeNumberUp(b.takes)) {
      return { ok: false, error: `Builder ${b.name} takes ${b.takes}, which is not a whole number from 0 up.` };
    }
  }
  return null;
}

export function deal(orders: DealOrder[], builders: DealBuilder[]): DealResult {
  const bad = validate(orders, builders);
  if (bad) return bad;

  // Rule 1: biggest size first, then the lower id. Work on a copy.
  const todo = [...orders].sort((a, b) => b.size - a.size || a.id - b.id);

  const byName = new Map<string, DealBuilder>();
  const load = new Map<string, { size: number; count: number }>();
  const given = new Map<string, number[]>();
  for (const b of builders) {
    byName.set(b.name, b);
    load.set(b.name, { size: 0, count: 0 });
    given.set(b.name, []);
  }

  // Which builder holds each file, and which given orders named it (rule 4).
  const fileHolder = new Map<string, string>();
  const fileOrders = new Map<string, number[]>();
  const left: { id: number; why: string }[] = [];

  const mayTake = (name: string, order: DealOrder): boolean => {
    const b = byName.get(name)!;
    const l = load.get(name)!;
    return !b.away && l.count < b.takes && (!b.newFilesOnly || !order.changesExisting);
  };

  const give = (order: DealOrder, name: string): void => {
    const l = load.get(name)!;
    l.size += order.size;
    l.count += 1;
    given.get(name)!.push(order.id);
    for (const f of order.files) {
      fileHolder.set(f, name);
      const ids = fileOrders.get(f);
      if (ids) ids.push(order.id); else fileOrders.set(f, [order.id]);
    }
  };

  for (const order of todo) {
    // Rule 4: files held by earlier dealt orders pin the order to one builder.
    const holders = new Set<string>();
    let sharedWith: number | null = null;
    for (const f of order.files) {
      const ids = fileOrders.get(f);
      if (ids !== undefined) {
        for (const id of ids) {
          if (sharedWith === null || id < sharedWith) sharedWith = id;
        }
        holders.add(fileHolder.get(f)!);
      }
    }
    if (sharedWith !== null) {
      const holder = holders.size === 1 ? [...holders][0] : null;
      if (holder === null || !mayTake(holder, order)) {
        left.push({ id: order.id, why: `shares a file with #${sharedWith}` });
        continue;
      }
      give(order, holder);
      continue;
    }

    const anyHere = builders.some((b) => !b.away);
    if (!anyHere) {
      left.push({ id: order.id, why: "no builder is here" });
      continue;
    }

    // Rule 2 + 3: eligible builders, smallest total size, then fewer orders,
    // then first in the list.
    const eligible = new Set<string>();
    for (const b of builders) {
      if (mayTake(b.name, order)) eligible.add(b.name);
    }
    if (eligible.size === 0) {
      let hereWithRoom = false;
      for (const b of builders) {
        if (!b.away && load.get(b.name)!.count < b.takes) { hereWithRoom = true; break; }
      }
      left.push({ id: order.id, why: hereWithRoom ? "only builders of new files have room" : "every builder is full" });
      continue;
    }

    let best: string | null = null;
    let bestSize = 0;
    let bestCount = 0;
    for (const b of builders) {
      if (!eligible.has(b.name)) continue;
      const l = load.get(b.name)!;
      if (best === null || l.size < bestSize || (l.size === bestSize && l.count < bestCount)) {
        best = b.name;
        bestSize = l.size;
        bestCount = l.count;
      }
    }
    give(order, best!);
  }

  // Rule 7: every builder in list order, orders low to high; left by id low to high.
  return {
    ok: true,
    given: builders.map((b) => ({ name: b.name, orders: [...(given.get(b.name) ?? [])].sort((a, z) => a - z) })),
    left: [...left].sort((a, z) => a.id - z.id),
  };
}
