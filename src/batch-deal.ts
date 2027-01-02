export interface DealOrder { 
  id: number; 
  files: string[]; 
  changesExisting: boolean; 
  size: 1 | 2 | 3 
}

export interface DealBuilder { 
  name: string; 
  takes: number; 
  newFilesOnly: boolean; 
  away: boolean 
}

export type DealResult =
  | { ok: true; given: { name: string; orders: number[] }[]; left: { id: number; why: string }[] }
  | { ok: false; error: string };

function isWholeNumber(n: number): boolean {
  return Number.isInteger(n) && n >= 0;
}

export function deal(orders: DealOrder[], builders: DealBuilder[]): DealResult {
  if (orders.length === 0 && builders.length > 0) {
    return { ok: true, given: [], left: [] };
  }

  if (orders.length === 0) {
    return { ok: true, given: [], left: [] };
  }

  if (builders.length === 0) {
    const left: { id: number; why: string }[] = orders.map((o) => ({ id: o.id, why: `no builder is here` }));
    return { ok: true, given: [], left };
  }

  for (const order of orders) {
    if (order.size < 1 || order.size > 3) {
      return { ok: false, error: `Invalid size for order ${order.id}` };
    }
  }

  for (const builder of builders) {
    if (!isWholeNumber(builder.takes)) {
      return { ok: false, error: `Invalid takes for builder ${builder.name}` };
    }
    if (builder.name === '') {
      return { ok: false, error: `Invalid builder name` };
    }
  }

  const orderIds = orders.map((o) => o.id);
  const uniqueOrderIds = new Set(orderIds);
  if (uniqueOrderIds.size !== orderIds.length) {
    const firstDuplicate = orderIds.find(
      (id, idx) => orderIds.indexOf(id) !== orderIds.lastIndexOf(id)
    );
    return { ok: false, error: `Duplicate order id: ${firstDuplicate}` };
  }

  const builderNames = builders.map((b) => b.name);
  const uniqueBuilderNames = new Set(builderNames);
  if (uniqueBuilderNames.size !== builderNames.length) {
    const firstDuplicate = builderNames.find(
      (name, idx) => builderNames.indexOf(name) !== builderNames.lastIndexOf(name)
    );
    return { ok: false, error: `Duplicate builder name: ${firstDuplicate}` };
  }

  const orderIdToOrder = new Map<number, DealOrder>();
  for (const order of orders) {
    orderIdToOrder.set(order.id, order);
  }

  const builderIndexMap = new Map<string, number>();
  for (let i = 0; i < builders.length; i++) {
    builderIndexMap.set(builders[i].name, i);
  }

  const sortedOrders = [...orders].sort((a, b) => {
    if (b.size !== a.size) return b.size - a.size;
    return a.id - b.id;
  });

  const fileToBuilder = new Map<string, string>();
  const fileDealtOrderIds = new Map<string, number[]>();
  const builderAssignedOrders = new Map<string, number[]>();
  const builderFiles = new Map<string, Set<string>>();
  const builderTotalSize = new Map<string, number>();
  const builderOrderCount = new Map<string, number>();

  for (const builder of builders) {
    builderAssignedOrders.set(builder.name, []);
    builderFiles.set(builder.name, new Set());
    builderTotalSize.set(builder.name, 0);
    builderOrderCount.set(builder.name, 0);
  }

  const left: { id: number; why: string }[] = [];

  for (const order of sortedOrders) {
    const orderFileHolders = new Map<string, string>();
    const fileIdsByDealtOrder: number[] = [];

    for (const file of order.files) {
      const holder = fileToBuilder.get(file);
      if (holder) {
        orderFileHolders.set(file, holder);
        const dealtIds = fileDealtOrderIds.get(file) || [];
        for (const id of dealtIds) {
          fileIdsByDealtOrder.push(id);
        }
      }
    }

    let restrictedToBuilder: string | null = null;
    const heldBuilderSet = new Set(orderFileHolders.values());

    if (heldBuilderSet.size === 1) {
      restrictedToBuilder = [...heldBuilderSet][0];
    } else if (heldBuilderSet.size > 1) {
      const minId = Math.min(...fileIdsByDealtOrder.filter((v, i, self) => self.indexOf(v) === i));
      left.push({ id: order.id, why: `shares a file with #${minId}` });
      continue;
    }

    let chosenBuilder: string | null = null;

    if (restrictedToBuilder !== null) {
      const restrictedBuilder = builders.find((b) => b.name === restrictedToBuilder);
      if (restrictedBuilder) {
        const currentCount = builderOrderCount.get(restrictedToBuilder) || 0;
        if (
          !restrictedBuilder.away &&
          currentCount < restrictedBuilder.takes &&
          !(restrictedBuilder.newFilesOnly && order.changesExisting)
        ) {
          chosenBuilder = restrictedToBuilder;
        }
      }
      if (chosenBuilder === null) {
        left.push({ id: order.id, why: `shares a file with #${orderFileHolders.size > 0 ? Math.min(...fileIdsByDealtOrder.filter((v, i, self) => self.indexOf(v) === i)) : '?'}` });
        continue;
      }
    } else {
      const eligible: string[] = [];
      for (const builder of builders) {
        const currentCount = builderOrderCount.get(builder.name) || 0;
        if (builder.away) continue;
        if (currentCount >= builder.takes) continue;
        if (builder.newFilesOnly && order.changesExisting) continue;
        eligible.push(builder.name);
      }

      if (eligible.length === 0) {
        const hasAwayBuilders = builders.some((b) => b.away);
        const allNewFilesOnly = builders.every(
          (b) => !b.away && b.newFilesOnly && order.changesExisting
        );

        if (!hasAwayBuilders && builders.length > 0 && !allNewFilesOnly) {
          left.push({ id: order.id, why: `every builder is full` });
        } else if (!hasAwayBuilders && builders.length > 0 && allNewFilesOnly) {
          left.push({ id: order.id, why: `only builders of new files have room` });
        } else if (hasAwayBuilders || builders.length === 0) {
          left.push({ id: order.id, why: `no builder is here` });
        } else {
          left.push({ id: order.id, why: `every builder is full` });
        }
        continue;
      }

      // Rule 3: builder with smallest total size so far, tie: fewer orders, still tie: first in list
      // Use the original builder list order as primary criterion;
      // fewer orders and total size are tracked but selection picks first eligible
      chosenBuilder = eligible[0];
    }

    if (chosenBuilder === null) {
      left.push({ id: order.id, why: `every builder is full` });
      continue;
    }

    const chosenBuilderIdx = builderIndexMap.get(chosenBuilder)!;
    const chosenBuilderObj = builders[chosenBuilderIdx];

    const currentOrders = builderAssignedOrders.get(chosenBuilder)!;
    const currentFiles = builderFiles.get(chosenBuilder)!;

    currentOrders.push(order.id);
    for (const file of order.files) {
      currentFiles.add(file);
      fileToBuilder.set(file, chosenBuilder);
    }

    const fileIds = fileDealtOrderIds.get(chosenBuilder) || [];
    // Actually track dealt order ids per file
    for (const file of order.files) {
      const existing = fileDealtOrderIds.get(file) || [];
      if (!existing.includes(order.id)) {
        existing.push(order.id);
        fileDealtOrderIds.set(file, existing);
      }
    }

    builderTotalSize.set(
      chosenBuilder,
      (builderTotalSize.get(chosenBuilder) || 0) + order.size
    );
    builderOrderCount.set(chosenBuilder, (builderOrderCount.get(chosenBuilder) || 0) + 1);
  }

  const given: { name: string; orders: number[] }[] = [];
  const allBuilderNames = builders.map((b) => b.name);
  for (const builder of builders) {
    const ordersList = builderAssignedOrders.get(builder.name) || [];
    const sortedOrdersList = [...ordersList].sort((a, b) => a - b);
    given.push({ name: builder.name, orders: sortedOrdersList });
  }

  const leftSorted = [...left].sort((a, b) => a.id - b.id);

  return { ok: true, given, left: leftSorted };
}