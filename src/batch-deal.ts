export interface DealOrder { id: number; files: string[]; changesExisting: boolean; size: 1 | 2 | 3 }
export interface DealBuilder { name: string; takes: number; newFilesOnly: boolean; away: boolean }
export type DealResult =
  | { ok: true; given: { name: string; orders: number[] }[]; left: { id: number; why: string }[] }
  | { ok: false; error: string };

type BState = {
  name: string;
  takes: number;
  newFilesOnly: boolean;
  away: boolean;
  totalSize: number;
  count: number;
  orders: number[];
};

function isWhole(n: number): boolean {
  return Number.isInteger(n) && n >= 0;
}

function err(message: string): DealResult {
  return { ok: false, error: message };
}

export function deal(orders: DealOrder[], builders: DealBuilder[]): DealResult {
  const seenOrderIds = new Set<number>();
  for (const o of orders) {
    if (!Number.isInteger(o.id)) return err(`Order id ${String(o.id)} is not valid.`);
    if (seenOrderIds.has(o.id)) return err(`Order id ${o.id} is listed more than once.`);
    seenOrderIds.add(o.id);
    if (o.size !== 1 && o.size !== 2 && o.size !== 3) return err(`Order id ${o.id} has a size that is not 1, 2 or 3.`);
  }

  const seenNames = new Set<string>();
  for (const b of builders) {
    if (seenNames.has(b.name)) return err(`Builder name ${b.name} is listed more than once.`);
    seenNames.add(b.name);
    if (!isWhole(b.takes)) return err(`Builder name ${b.name} has takes that is not a whole number from 0 up.`);
  }

  const states: BState[] = builders.map((b) => ({
    name: b.name,
    takes: b.takes,
    newFilesOnly: b.newFilesOnly,
    away: b.away,
    totalSize: 0,
    count: 0,
    orders: [],
  }));

  const orderList = orders.map((o) => ({ id: o.id, files: [...o.files], changesExisting: o.changesExisting, size: o.size }));
  orderList.sort((a, b) => b.size - a.size || a.id - b.id);

  const fileOwner = new Map<string, number>();
  const fileOrder = new Map<string, number>();
  const left: { id: number; why: string }[] = [];

  const canTake = (bi: number, o: { changesExisting: boolean }): boolean => {
    const b = states[bi];
    if (b.away) return false;
    if (b.count >= b.takes) return false;
    if (b.newFilesOnly && o.changesExisting) return false;
    return true;
  };

  for (const o of orderList) {
    const conflicts = new Map<number, number>();
    for (const f of o.files) {
      const owner = fileOwner.get(f);
      if (owner !== undefined) {
        const prev = conflicts.get(owner);
        const oid = fileOrder.get(f) as number;
        if (prev === undefined || oid < prev) conflicts.set(owner, oid);
      }
    }

    if (conflicts.size > 0) {
      const lowest = Math.min(...Array.from(conflicts.values()));
      if (conflicts.size > 1) {
        left.push({ id: o.id, why: `shares a file with #${lowest}` });
        continue;
      }
      const [owner] = Array.from(conflicts.keys());
      if (!canTake(owner, o)) {
        left.push({ id: o.id, why: `shares a file with #${lowest}` });
        continue;
      }
      assign(owner, o);
      continue;
    }

    const here = states.some((b) => !b.away);
    if (!here) {
      left.push({ id: o.id, why: "no builder is here" });
      continue;
    }

    const eligible = states
      .map((_, i) => i)
      .filter((i) => canTake(i, o));

    if (eligible.length === 0) {
      const hasRoom = states.some((b) => !b.away && b.count < b.takes);
      if (hasRoom && o.changesExisting && states.every((b) => b.away || b.count >= b.takes || b.newFilesOnly)) {
        left.push({ id: o.id, why: "only builders of new files have room" });
      } else {
        left.push({ id: o.id, why: "every builder is full" });
      }
      continue;
    }

    eligible.sort((a, b) => {
      const sa = states[a];
      const sb = states[b];
      return sa.totalSize - sb.totalSize || sa.count - sb.count || a - b;
    });
    assign(eligible[0], o);
  }

  function assign(bi: number, o: { id: number; files: string[]; size: 1 | 2 | 3 }) {
    const b = states[bi];
    b.orders.push(o.id);
    b.count += 1;
    b.totalSize += o.size;
    for (const f of o.files) {
      if (!fileOwner.has(f)) {
        fileOwner.set(f, bi);
        fileOrder.set(f, o.id);
      }
    }
  }

  const given = states.map((b) => ({ name: b.name, orders: [...b.orders].sort((a, c) => a - c) }));
  left.sort((a, b) => a.id - b.id);
  return { ok: true, given, left };
}
