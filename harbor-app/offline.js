// The app's copy of Harbor's offline rules (runway 310, part 2), plus the store that keeps copies on this phone.
// The block below is src/offline-keep.ts with its types taken out. Do not edit it here: change the .ts file, then copy it here with its types removed
// (test/harbor-app.test.mjs fails when the two differ, ignoring spaces.) The app is served as plain files, so it can't import from src/.

// ---- copy of src/offline-keep.ts ----
/**
 * Offline keep rules (runway 310, part 1).
 *
 * Pure code: no network, no model, no clock (the caller passes now in ms).
 * Nothing in Harbor calls this yet.
 *
 * Fields on an item, one name each:
 * id, kind ("waiting" | "spec" | "thread" | "map"), owner, private,
 * size (bytes), lastReadAt, copiedAt, secret, keepOffline
 * Times are milliseconds since 1970 UTC. lastReadAt may be missing or null.
 *
 * plan(person, items, limits, now) -> { keep, drop }, each entry { id, reason }.
 * Order: waiting for this person, then marked keepOffline, then newest (latest of
 * lastReadAt and copiedAt). Stop at limits.maxBytes; never cut an item in half.
 * Private items only for their owner; secret items never; older than seven days
 * never unless marked keepOffline.
 *
 * onSignOut(copies, person) returns the copies to delete. A copy says for whom it was
 * kept (keptFor), which is not the owner of the card: a teammate's card kept for me goes
 * when I sign out. No keptFor: deleted too. A list that can't be read gives null, and
 * then the caller deletes everything.
 *
 * ageWords(copiedAt, now, tz) gives "now", "12 minutes ago", "yesterday at
 * 14:05", "3 days ago"; future or missing time is "time not known".
 *
 * mayAct(kind): with no signal "read", "write-idea", "write-message" and "vote"
 * are allowed. "merge", "deploy", "spending", "sign-in" and "settings" are not,
 * each with one plain line. Anything else is not allowed.
 */

const DAY_MS = 86_400_000;
const KEEP_MS = 7 * DAY_MS;
const KINDS = ["waiting", "spec", "thread", "map"];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

export function plan(
  person,
  items,
  limits,
  now,
) {
  const keep = [];
  const drop = [];
  if (!Array.isArray(items)) {
    drop.push({ id: "", reason: "could not read items" });
    return { keep, drop };
  }

  const rows = [];
  const nowOk = isNum(now);
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      drop.push({ id: "", reason: "could not read item" });
      continue;
    }
    const it = raw;
    if (typeof it.id !== "string" || it.id.length === 0) {
      drop.push({ id: "", reason: "id not on record" });
      continue;
    }
    const id = it.id;
    const bad = (reason) => drop.push({ id, reason });
    if (!KINDS.includes(it.kind)) {
      bad(typeof it.kind === "string" ? "unknown kind" : "kind not on record");
      continue;
    }
    if (typeof it.owner !== "string" || it.owner.length === 0) {
      bad("owner not on record");
      continue;
    }
    if (typeof it.private !== "boolean") {
      bad("private mark not on record");
      continue;
    }
    if (!isNum(it.size) || it.size < 0) {
      bad("size not on record");
      continue;
    }
    if (!isNum(it.copiedAt)) {
      bad("copy time not on record");
      continue;
    }
    if (!nowOk) {
      bad("time not known");
      continue;
    }
    if (it.copiedAt > now) {
      bad("copy time is in the future");
      continue;
    }
    if (it.secret === true) {
      bad("holds a secret");
      continue;
    }
    if (it.private && it.owner !== person) {
      bad("private to another person");
      continue;
    }
    const marked = it.keepOffline === true;
    if (!marked && now - it.copiedAt > KEEP_MS) {
      bad("older than seven days");
      continue;
    }
    const last = isNum(it.lastReadAt) && it.lastReadAt <= now ? it.lastReadAt : null;
    const recency = Math.max(it.copiedAt, last ?? it.copiedAt);
    const waiting = it.kind === "waiting" && it.owner === person;
    rows.push({ item: it, rank: waiting ? 0 : marked ? 1 : 2, recency });
  }
  rows.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.recency - a.recency ||
      (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0),
);
  if (!isNum(limits?.maxBytes) || limits.maxBytes < 0) {
    for (const r of rows) drop.push({ id: r.item.id, reason: "size limit not on record" });
    return { keep, drop };
  }
  let used = 0;
  let full = false;
  for (const r of rows) {
    // One item bigger than the whole limit must not empty the phone.
    if (r.item.size > limits.maxBytes) {
      drop.push({ id: r.item.id, reason: "bigger than the whole limit" });
      continue;
    }
    if (full || r.item.size > limits.maxBytes - used) {
      full = true;
      drop.push({ id: r.item.id, reason: "over the size limit" });
      continue;
    }
    used += r.item.size;
    keep.push({
      id: r.item.id,
      reason: r.rank === 0 ? "waits for this person" : r.rank === 1 ? "marked keep offline" : "newest kept",
    });
  }
  return { keep, drop };
}

export function onSignOut (copies, person) {
  if (!Array.isArray(copies)) return null;
  const out = [];
  for (const copy of copies) {
    if (!copy || typeof copy !== "object") continue;
    if (!copy.keptFor || copy.keptFor === person) out.push(copy);
  }
  return out;
}

function localParts(ms, tz) {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    const y = Number(p.year);
    const mo = Number(p.month);
    const d = Number(p.day);
    if (![y, mo, d].every(Number.isFinite)) return null;
    return {
      hh: String(p.hour).padStart(2, "0"),
      mm: String(p.minute).padStart(2, "0"),
      day: Math.floor(Date.UTC(y, mo - 1, d) / DAY_MS),
    };
  } catch {
    return null;
  }
}

export function ageWords(copiedAt, now, tz) {
  if (!isNum(copiedAt) || !isNum(now) || copiedAt > now) return "time not known";
  if (typeof tz !== "string" || tz.length === 0) return "time not known";
  const copied = localParts(copiedAt, tz);
  const current = localParts(now, tz);
  if (!copied || !current) return "time not known";
  if (copied.day === current.day) {
    const ms = now - copiedAt;
    if (ms < 60_000) return "now";
    if (ms < 3_600_000) {
      const m = Math.floor(ms / 60_000);
      return `${m} minute${m === 1 ? "" : "s"} ago`;
    }
    const h = Math.floor(ms / 3_600_000);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const days = current.day - copied.day;
  if (days === 1) return `yesterday at ${copied.hh}:${copied.mm}`;
  if (days > 1) return `${days} days ago`;
  return "time not known";
}

const MAY_READ_WRITE = new Set(["read", "write-idea", "write-message", "vote"]);
const REFUSED_LINES = {
  merge: "Merge needs a connection.",
  deploy: "Deploy needs a connection.",
  spending: "Spending needs a connection.",
  "sign-in": "Sign-in needs a connection.",
  settings: "Settings needs a connection.",
};

export function mayAct(kind) {
  if (MAY_READ_WRITE.has(kind)) return { allowed: true };
  if (Object.prototype.hasOwnProperty.call(REFUSED_LINES, kind)) {
    return { allowed: false, line: REFUSED_LINES[kind] };
  }
  return { allowed: false, line: "This action is not allowed offline." };
}
// ---- end of the copy of src/offline-keep.ts ----

// The store: the browser's own database (IndexedDB), one row per kept copy, by person. Everything here fails soft: a broken,
// blocked or full database gives "could not read" or "not kept" and never throws, so the app works as it does without it.
// "Could not read", "not saved" and "nothing saved" are three answers and stay three.

export const DB_NAME = "harbor-offline";
export const MAX_BYTES = 20 * 1024 * 1024;
export const WHO_KEY = "harbor-offline-who";
const ASKED_KEY = "harbor-offline-asked";
export const NOT_SAVED = "Not saved on this phone";
const STORE = "copies";

/** What a copy weighs: the bytes of what is stored, so the 20 MB limit counts real storage. */
export const sizeOf = (data) => { try { const s = JSON.stringify(data); return typeof s === "string" ? new TextEncoder().encode(s).length : null; } catch { return null; } };
/** A link with a key or a token in it, or a key in the words: never kept. */
export const holdsSecret = (text) => /[?&](?:key|token|access_token|secret)=|\/mcp\/k\/|\bBearer\s+\S|\bsk-[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY/i.test(String(text ?? ""));

const done = (tx) => new Promise((ok, no) => { tx.oncomplete = () => ok(); tx.onerror = () => no(tx.error ?? new Error("database")); tx.onabort = () => no(tx.error ?? new Error("database full or closed")); });

/** A handle on the database. Every method rejects when the database can't be used; callers in this file catch it. */
export function openDb(idb = globalThis.indexedDB) {
  if (!idb) return null;
  let opened = null;
  const db = () => (opened ??= new Promise((ok, no) => {
    let req; try { req = idb.open(DB_NAME, 1); } catch (e) { return no(e); }
    req.onupgradeneeded = () => { try { req.result.createObjectStore(STORE, { keyPath: "id" }); } catch { /* exists */ } };
    req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); opened = null; }; ok(req.result); };
    req.onerror = () => no(req.error ?? new Error("database"));
    req.onblocked = () => no(new Error("blocked"));
  }).catch((e) => { opened = null; throw e; }));
  const run = async (mode, f) => { const tx = (await db()).transaction(STORE, mode), out = f(tx.objectStore(STORE)); await done(tx); return out?.result; }; // a request has its answer once its transaction is complete
  return {
    all: async () => { const d = await db(), tx = d.transaction(STORE, "readonly"), r = tx.objectStore(STORE).getAll(); await done(tx); return r.result; },
    get: (id) => run("readonly", (s) => s.get(id)),
    put: (row) => run("readwrite", (s) => { s.put(row); }),
    del: async (ids) => { const d = await db(), tx = d.transaction(STORE, "readwrite"); for (const id of ids) tx.objectStore(STORE).delete(id); await done(tx); },
    clear: async () => { const d = await db(), tx = d.transaction(STORE, "readwrite"); tx.objectStore(STORE).clear(); await done(tx); },
    close: async () => { try { (await db()).close(); } catch { /* nothing open */ } opened = null; },
  };
}

/**
 * The keeper. `person` is who is signed in (the Bridge's youId). Call enter(person) after a good read; sign-out,
 * a changed person and an ended sign-in call leave(), which deletes before the caller shows anything else.
 */
export function createOffline({ idb = globalThis.indexedDB, storage = globalThis.localStorage, now = () => Date.now(), tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone, persist = () => globalThis.navigator?.storage?.persist?.() } = {}) {
  let db = null; try { db = openDb(idb); } catch { db = null; }
  let person = null, locked = false, waiting = new Map(), queue = Promise.resolve();
  const mem = (k) => { try { return storage?.getItem(k) ?? null; } catch { return null; } };
  const setMem = (k, v) => { try { if (v == null) storage?.removeItem(k); else storage?.setItem(k, v); } catch { /* storage off */ } };
  const serial = (f) => (queue = queue.then(f, f)); // two events at once run one after the other

  /** Delete every copy kept for `who`, and any copy that says for whom it was kept nowhere. True only when it is done. */
  async function purge(who) {
    if (!db) return true; // no database: nothing was kept
    try {
      let rows; try { rows = await db.all(); } catch { rows = null; }
      if (rows && rows.length === 0) return true; // nothing there: nothing to delete, and a full database can still say so
      const gone = rows ? onSignOut(rows, who ?? "") : null;
      if (gone === null || who == null) await db.clear();
      else if (gone.length) await db.del(gone.map((r) => r.id));
      return true;
    } catch { return false; }
  }

  const self = {
    get person() { return person; },
    get working() { return !!db; }, // a lock is waited for inside: everything here runs one after the other, so a read during sign-in isn't lost
    /** The person is known. A different person from last time: the last person's copies go first. False = not safe to use. */
    enter: (who) => serial(async () => {
      if (typeof who !== "string" || !who) return false;
      const before = mem(WHO_KEY);
      if (before !== who || (before == null && person == null)) {
        locked = true;
        // Someone else, or nobody on record: everything goes, so none of it can be shown to the wrong person.
        if (!(await purge(null))) return false;
      }
      setMem(WHO_KEY, who); person = who; locked = false;
      if (waiting.size) { const held = [...waiting.values()]; waiting = new Map(); self.keep(held); } // read before we knew who is signed in: theirs, so kept now
      return !!db;
    }),
    /** The app opened with no signal: the person is whoever the last good read was for, while a sign-in is still stored. */
    resume: () => serial(async () => {
      const who = mem(WHO_KEY); if (!who || !db) return false;
      person = who; locked = false; return true;
    }),
    /** Sign-out, an ended sign-in or a wipe by hand: all of this person's copies, and then no person. */
    leave: () => serial(async () => {
      locked = true; waiting = new Map();
      const ok = await purge(null); // every copy: nothing of the person, and nothing of unknown owner, stays
      setMem(WHO_KEY, null); person = null;
      return ok;
    }),
    /** "Delete what is saved here": all copies, and the person stays signed in. */
    wipe: () => serial(async () => purge(null)),
    /** After a good read: ask plan what to keep, write those, drop the rest. Returns { kept, dropped } or null when nothing could be done. */
    keep: (entries) => serial(async () => {
      // Opened straight on a thread or the map: the person is not known yet. Held in memory only, until enter() says who it is.
      if (db && !locked && !person) { for (const e of Array.isArray(entries) ? entries : []) if (e && typeof e.id === "string" && e.id && waiting.size < 20) waiting.set(e.id, e); return null; }
      if (!db || locked || !person) return null;
      try {
        const t = now(), have = new Map((await db.all()).map((r) => [r.id, r]));
        const incoming = new Map();
        for (const e of Array.isArray(entries) ? entries : []) {
          if (!e || typeof e.id !== "string" || !e.id) continue;
          const old = have.get(e.id), size = sizeOf(e.data);
          incoming.set(e.id, { ...e, owner: e.owner ?? person, size: size ?? -1, copiedAt: t, lastReadAt: t, keepOffline: e.keepOffline ?? old?.keepOffline === true, keptFor: person, secret: e.secret === true || holdsSecret(JSON.stringify(e.data ?? "")) });
        }
        const pool = new Map([...have].map(([id, r]) => [id, r])); for (const [id, r] of incoming) pool.set(id, r);
        const p = plan(person, [...pool.values()].map((r) => ({ id: r.id, kind: r.kind, owner: r.owner, private: r.private, size: r.size, lastReadAt: r.lastReadAt, copiedAt: r.copiedAt, secret: r.secret, keepOffline: r.keepOffline })), { maxBytes: MAX_BYTES }, t);
        const keepIds = new Set(p.keep.map((d) => d.id));
        // Only rows this person kept stay; a copy of someone else's is never written back under them.
        const drops = p.drop.map((d) => d.id).filter((id) => id && pool.has(id) && have.has(id));
        let wrote = 0; for (const [id, r] of incoming) if (keepIds.has(id)) { await db.put(r); wrote++; }
        if (drops.length) await db.del(drops);
        return { kept: wrote, dropped: p.drop.length };
      } catch { return null; } // full, blocked or broken: the app goes on without it
    }),
    /** One copy: { state: "saved", data, age, copiedAt, keepOffline } | { state: "none" } | { state: "unreadable" }. */
    read: (id) => serial(async () => {
      if (!db || locked || !person) return { state: "unreadable" };
      try {
        const r = await db.get(id);
        if (!r) return { state: "none" };
        if (r.keptFor !== person) return { state: "none" }; // never shown to another person
        return { state: "saved", data: r.data, copiedAt: r.copiedAt, keepOffline: r.keepOffline === true, age: ageWords(r.copiedAt, now(), tz()) };
      } catch { return { state: "unreadable" }; }
    }),
    /** Copies of one kind, newest first, for a list: { state: "saved", rows } | { state: "unreadable" }. An empty list is "saved" with no rows. */
    list: (kind) => serial(async () => {
      if (!db || locked || !person) return { state: "unreadable" };
      try {
        const rows = (await db.all()).filter((r) => r.keptFor === person && (!kind || r.kind === kind)).sort((a, b) => b.copiedAt - a.copiedAt);
        return { state: "saved", rows: rows.map((r) => ({ id: r.id, kind: r.kind, data: r.data, copiedAt: r.copiedAt, keepOffline: r.keepOffline === true, age: ageWords(r.copiedAt, now(), tz()) })) };
      } catch { return { state: "unreadable" }; }
    }),
    /** "Keep on this phone": mark one copy (or unmark). False when there is no copy to mark or the database can't be used. */
    mark: (id, on = true) => serial(async () => {
      if (!db || locked || !person) return false;
      try {
        const r = await db.get(id); if (!r || r.keptFor !== person) return false;
        await db.put({ ...r, keepOffline: !!on });
        if (on && !mem(ASKED_KEY)) { setMem(ASKED_KEY, "1"); try { await persist(); } catch { /* refused is fine */ } } // once, after the person marks something
        return true;
      } catch { return false; }
    }),
    /** How much is kept: { state: "saved", bytes, count } | { state: "unreadable" }. */
    usage: () => serial(async () => {
      if (!db) return { state: "unreadable" };
      try { const rows = await db.all(); return { state: "saved", count: rows.length, bytes: rows.reduce((t, r) => t + (isNum(r.size) && r.size > 0 ? r.size : 0), 0) }; } catch { return { state: "unreadable" }; }
    }),
  };
  return self;
}

/** "3.4 MB", "120 KB": what the Settings line says. */
export const bytesWords = (n) => !isNum(n) || n < 0 ? "not known" : n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** With no signal: grey what mayAct refuses and give it its one line. An element says what it does with data-act="merge". */
export function greyOut(root, offline) {
  for (const b of root.querySelectorAll("[data-act]")) {
    const a = mayAct(b.dataset.act);
    const off = offline && !a.allowed;
    if (off) { if (b.dataset.was == null) b.dataset.was = b.disabled ? "1" : "0"; b.disabled = true; b.setAttribute("aria-disabled", "true"); b.classList.add("offline-grey"); b.title = a.line; b.dataset.line = a.line; }
    else if (b.dataset.was != null) { b.disabled = b.dataset.was === "1"; b.removeAttribute("aria-disabled"); b.classList.remove("offline-grey"); b.removeAttribute("title"); delete b.dataset.line; delete b.dataset.was; }
  }
}
