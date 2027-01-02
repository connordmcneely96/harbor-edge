// Runway 41: plain code shares a batch of orders between several builders, so nobody hands them out by hand.
// Pure code: no network, no clock, no model, no randomness.
// Input fields, one name each:
//   orders: DealOrder[]  ({ id, files, changesExisting, size })
//   builders: DealBuilder[]  ({ name, takes, newFilesOnly, away })

export interface DealOrder { id: number; files: string[]; changesExisting: boolean; size: 1 | 2 | 3 }
export interface DealBuilder { name: string; takes: number; newFilesOnly: boolean; away: boolean }
export type DealResult =
  | { ok: true; given: { name: string; orders: number[] }[]; left: { id: number; why: string }[] }
  | { ok: false; error: string };
export function deal(orders: DealOrder[], builders: DealBuilder[]): DealResult {
  const seenOrderIds = new Set<number>();
  for (const o of orders) {
    if (seenOrderIds.has(o.id)) return { ok: false, error: `duplicate order id ${o.id}` };
    seenOrderIds.add(o.id);
    if (o.size !== 1 && o.size !== 2 && o.size !== 3) return { ok: false, error: `order ${o.id} has size ${o.size}` };
  }
  const seenNames = new Set<string>();
  for (const b of builders) {
    if (seenNames.has(b.name)) return { ok: false, error: `duplicate builder name ${b.name}` };
    seenNames.add(b.name);
    if (typeof b.takes !== "number" || !Number.isInteger(b.takes) || b.takes < 0) return { ok: false, error: `builder ${b.name} has takes ${String(b.takes)}` };
  }

  const seq = orders.map((_, i) => i).sort((a, b) => (orders[b]!.size - orders[a]!.size) || (orders[a]!.id - orders[b]!.id));
  const owner = new Map<string, number>();
  const count = builders.map(() => 0);
  const total = builders.map(() => 0);
  const assigned: number[][] = builders.map(() => []);
  const dealt: { id: number; files: string[] }[] = [];
  const left: { id: number; why: string }[] = [];

  const mayTake = (i: number, o: DealOrder): boolean => {
    const b = builders[i]!;
    return !b.away && count[i] < b.takes && (!b.newFilesOnly || !o.changesExisting);
  };
  const better = (a: number, b: number): boolean => {
    if (total[a] !== total[b]) return total[a] < total[b];
    if (count[a] !== count[b]) return count[a] < count[b];
    return a < b;
  };
  const whyLeft = (o: DealOrder): string => {
    let minId: number | null = null;
    for (const p of dealt) {
      if (p.files.some((f) => o.files.includes(f)) && (minId === null || p.id < minId)) minId = p.id;
    }
    if (minId !== null) return `shares a file with #${minId}`;
    if (builders.length === 0 || builders.every((b) => b.away)) return `no builder is here`;
    const here = builders.map((_, i) => i).filter((i) => !builders[i]!.away);
    const withRoom = here.filter((i) => count[i] < builders[i]!.takes);
    if (withRoom.length > 0 && withRoom.every((i) => builders[i]!.newFilesOnly) && o.changesExisting) return `only builders of new files have room`;
    return `every builder is full`;
  };

  for (const idx of seq) {
    const o = orders[idx]!;
    const own = new Set<number>();
    for (const f of o.files) {
      const b = owner.get(f);
      if (b !== undefined) own.add(b);
    }
    let forced: number | null = null;
    let blocked = false;
    if (own.size > 1) blocked = true;
    else if (own.size === 1) forced = [...own][0]!;
    let cand: number[] = [];
    if (!blocked) {
      if (forced !== null) {
        if (mayTake(forced, o)) cand.push(forced);
      } else {
        for (let i = 0; i < builders.length; i++) if (mayTake(i, o)) cand.push(i);
      }
    }
    if (blocked || cand.length === 0) {
      left.push({ id: o.id, why: whyLeft(o) });
    } else {
      let best = cand[0]!;
      for (const c of cand) if (better(c, best)) best = c;
      for (const f of o.files) owner.set(f, best);
      count[best] += 1;
      total[best] += o.size;
      assigned[best].push(o.id);
    }
    dealt.push({ id: o.id, files: o.files });
  }

  const given = builders.map((b, i) => ({ name: b.name, orders: assigned[i]!.slice().sort((x, y) => x - y) }));
  left.sort((a, b) => a.id - b.id);
  return { ok: true, given, left };
}
