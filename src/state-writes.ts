// Two agents never wipe out each other's save (runway 165, part 1)
// Pure: the caller passes the time in. No network, no model.
// Added from X post 2113150105750564917: append-only log, nothing overwritten, corrections append and outvote.

export interface Change {
  version: number;
  field?: string;
  value: any;
  who: string;
  at: number;
  source: string;
}

export interface Store {
  version: number;
  data: Record<string, any>;
  log: Change[];
}

export type Refused = { refused: "divergent_update"; since: any; do: string };

export function save(store: Store, change: Change): Store | Refused {
  if (change.version < store.version) {
    return { refused: "divergent_update", since: store.data, do: "read again and redo" };
  }
  return {
    ...store,
    version: store.version + 1,
    data: { ...store.data, [change.field || "val"]: change.value },
    log: [...store.log, change],
  };
}
