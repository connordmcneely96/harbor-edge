// The app's copy of Harbor's phone outbox rules (runway 311, part 2), plus the list kept on this phone and the screens for it.
// The block below is src/phone-outbox.ts with its types taken out. Do not edit it here: change the .ts file, then copy it here with its types removed
// (test/harbor-app.test.mjs fails when the two differ, ignoring spaces.) The app is served as plain files, so it can't import from src/.
// What waits: an idea, a message or a vote, each under one key made here. Merge, deploy, spending, sign-in and settings are never kept.

import { el } from "./progress.js";
import { rowboatFetch } from "./session.js";

// ---- copy of src/phone-outbox.ts ----
// Phone outbox (runway 311): ideas, messages and votes written with no signal are sent once, in order, when it returns.
// Pure code: no network, no model, no clock. The caller passes the time in. Nothing in Harbor calls this yet.
//
// One list is an array of Items. Fields read, and only these names:
//   every item: key (send key), kind ("idea" | "message" | "vote"), thread, at (when put)
//   idea/message: text (the person's words, kept exactly)
//   vote: card, cardVersion (the version the person saw)
// A key is never changed except when an item that was refused is edited; a lost answer keeps its key.
// Items are never dropped by age. "waiting" means waiting to send; "no_answer" waits for its retry time;
// "sending" is in flight; "refused" waits for the person to edit or remove it.
// "Could not read" (bad list or text), "not on record" (no such key) and "nothing" (next has no item) stay apart.

                                               
                                                             
                                          

                          
              
             
                 
                
                
                            
 
                       
              
             
                 
             
               
                   
                
                
                
                            
                     
                  
                   
                 
 
                                                                                                         
                    
                       
                                          
                            
                                

                                                                                                   
                                                                                        
                          
                                 
                                                                               
                                 
                                                                                 
                                                                       
                                                                                   

const UNREADABLE = "Could not read the list.";
const NOT_ON_RECORD = "That item is not on record.";
const BAD_TIME = "The time is not a usable number.";
const SENDING = "It is being sent. Wait for the answer before changing it.";
const MAYBE_SENT = "It may already have been sent. Wait for the answer, or remove it and write a new one.";
/** A send with no word for this long is a lost answer: the thread may not wait for it forever. */
export const LOST_MS = 2 * 60_000;
const RETRY_MS = [5_000, 30_000, 300_000, 1_800_000]         ;
const CHANGED_CARD = "This card changed. Look again";
const KINDS = new Set(["idea", "message", "vote"]);
const STATES = new Set(["waiting", "sending", "no_answer", "refused"]);

const isObj = (v         )                               => !!v && typeof v === "object" && !Array.isArray(v);
const isName = (v         )              => typeof v === "string" && v.length > 0 && v.trim().length > 0;
const isTime = (v         )              => typeof v === "number" && Number.isFinite(v);
const isVersion = (v         )                   => isName(v) || (typeof v === "number" && Number.isFinite(v));
const waitFor = (failures        )         => RETRY_MS[Math.min(Math.max(failures - 1, 0), RETRY_MS.length - 1)] ;

function validItem(v         )            {
  if (!isObj(v)) return false;
  if (!isName(v.key) || typeof v.kind !== "string" || !KINDS.has(v.kind) || !isName(v.thread)) return false;
  if (!isTime(v.at) || typeof v.state !== "string" || !STATES.has(v.state)) return false;
  if (!Number.isInteger(v.failures) || (v.failures          ) < 0 || !isTime(v.dueAt)) return false;
  if (v.kind === "vote") { if (!isName(v.card) || !isVersion(v.cardVersion)) return false; }
  else if (!isName(v.text)) return false;
  if (v.sendingAt !== undefined && !isTime(v.sendingAt)) return false;
  if (v.reason !== undefined && typeof v.reason !== "string") return false;
  if (v.state === "refused" && !isName(v.reason)) return false;
  if (v.state === "sending" && !isTime(v.sendingAt)) return false;
  if (v.baseKey !== undefined && !isName(v.baseKey)) return false;
  if (v.edits !== undefined && (!Number.isInteger(v.edits) || (v.edits          ) < 0)) return false;
  return true;
}
function validList(v         )              {
  if (!Array.isArray(v)) return false;
  const keys = new Set        ();
  for (const it of v) {
    if (!validItem(it) || keys.has(it.key)) return false;
    keys.add(it.key);
  }
  return true;
}
const snapshot = (x      )       => ({ ...x });
const timeOk = (now         )                => isTime(now);

/** Add one item. The same key is one item; anything but an idea, a message or a vote is refused in one line. */
export function put(list        , item         , now        )            {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const raw          = item;
  if (!isObj(raw)) return { ok: false, error: "Only an idea, a message or a vote can be put." };
  if (typeof raw.kind !== "string" || !KINDS.has(raw.kind)) return { ok: false, error: "Only an idea, a message or a vote can be put." };
  if (!isName(raw.key)) return { ok: false, error: "An item needs its key." };
  if (!isName(raw.thread)) return { ok: false, error: "An item needs its thread." };
  const kind = raw.kind        ;
  if (kind === "vote") {
    if (!isName(raw.card)) return { ok: false, error: "A vote needs its card." };
    if (!isVersion(raw.cardVersion)) return { ok: false, error: "A vote needs the card version you saw." };
  } else if (!isName(raw.text)) return { ok: false, error: "An idea or message needs its words." };
  const had = list.find((x) => x.key === raw.key);
  if (had) return { ok: true, repeated: true, item: snapshot(had) };
  const made       = { key: raw.key, kind, thread: raw.thread, at: now, state: "waiting", failures: 0, dueAt: now };
  if (kind === "vote") { made.card = raw.card          ; made.cardVersion = raw.cardVersion               ; }
  else made.text = raw.text          ;
  list.push(made);
  return { ok: true, repeated: false, item: snapshot(made) };
}

/** The one to send now, or null. Oldest first; a thread's oldest item must go first and only one is in flight per thread. */
export function next(list        , now        )             {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const busy = new Set        ();
  const head = new Map              ();
  for (const [i, raw] of list.entries()) {
    let it = raw;
    if (it.state === "sending" && Math.abs(now - it.sendingAt ) >= LOST_MS) { it = noAnswer(it, now); list[i] = it; }
    if (it.state === "refused") continue; // it waits for the person; what was written after it goes on
    if (it.state === "sending") busy.add(it.thread);
    const old = head.get(it.thread);
    if (!old || it.at < old.at) head.set(it.thread, it);
  }
  let pick              = null;
  let pickAt = 0;
  for (const it of list) {
    if (head.get(it.thread) !== it || busy.has(it.thread)) continue;
    if (it.state !== "waiting" && it.state !== "no_answer") continue;
    if (it.dueAt > now) continue;
    if (!pick || it.at < pickAt) { pick = it; pickAt = it.at; }
  }
  if (!pick) return { ok: true, item: null };
  const at = list.indexOf(pick);
  const sending       = { ...pick, state: "sending", sendingAt: now };
  list[at] = sending;
  return { ok: true, item: snapshot(sending) };
}

/** The same item and the same key, to be tried again later. */
function noAnswer(it      , now        )       {
  const failures = it.failures + 1;
  const kept       = { ...it, state: "no_answer", failures, dueAt: now + waitFor(failures) };
  delete kept.sendingAt; delete kept.reason;
  return kept;
}
function find(list        , key        )         { return list.findIndex((x) => x.key === key); }

/** Take an answer for an item. sent removes it; refused and a changed card wait for the person; no answer keeps the key. */
export function settle(list        , key        , answer        , now        )               {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const i = find(list, key);
  if (i < 0) return { ok: false, error: NOT_ON_RECORD };
  const a          = answer;
  if (!isObj(a) || typeof a.outcome !== "string") return { ok: false, error: "That answer cannot be read." };
  const it = list[i] ;
  if (a.outcome === "sent") { list.splice(i, 1); return { ok: true, outcome: "sent" }; }
  if (a.outcome === "no answer") {
    const kept = noAnswer(it, now);
    list[i] = kept;
    return { ok: true, outcome: "no answer", item: snapshot(kept) };
  }
  if (a.outcome === "refused") {
    if (!isName(a.reason)) return { ok: false, error: "A refusal needs its reason." };
    const kept       = { ...it, state: "refused", reason: a.reason, dueAt: now };
    delete kept.sendingAt;
    list[i] = kept;
    return { ok: true, outcome: "refused", item: snapshot(kept) };
  }
  if (a.outcome === "card changed") {
    if (it.kind !== "vote") return { ok: false, error: "Only a vote can come back as a changed card." };
    const kept       = { ...it, state: "refused", reason: CHANGED_CARD, dueAt: now };
    delete kept.sendingAt;
    list[i] = kept;
    return { ok: true, outcome: "card changed", item: snapshot(kept) };
  }
  return { ok: false, error: "That answer cannot be read." };
}

/** Change an item that was not sent yet, or was refused. A refused item gets a new key. */
export function edit(list        , key        , changes             , now        )             {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  const i = find(list, key);
  if (i < 0) return { ok: false, error: NOT_ON_RECORD };
  const it = list[i] ;
  if (it.state === "sending") return { ok: false, error: SENDING };
  // The server may hold the first words under this key and would take the new ones for a repeat.
  if (it.state === "no_answer") return { ok: false, error: MAYBE_SENT };
  const raw          = changes;
  if (!isObj(raw)) return { ok: false, error: "There is nothing to change." };
  const allowed = new Set(it.kind === "vote" ? ["thread", "card", "cardVersion"] : ["thread", "text"]);
  const keys = Object.keys(raw);
  if (keys.length === 0) return { ok: false, error: "There is nothing to change." };
  for (const k of keys) if (!allowed.has(k)) return { ok: false, error: "That field can not be edited." };
  const changed       = { ...it };
  if (raw.thread !== undefined) { if (!isName(raw.thread)) return { ok: false, error: "A thread needs a name." }; changed.thread = raw.thread; }
  if (raw.text !== undefined) { if (!isName(raw.text)) return { ok: false, error: "An idea or message needs its words." }; changed.text = raw.text; }
  if (raw.card !== undefined) { if (!isName(raw.card)) return { ok: false, error: "A vote needs its card." }; changed.card = raw.card; }
  if (raw.cardVersion !== undefined) { if (!isVersion(raw.cardVersion)) return { ok: false, error: "A vote needs the card version you saw." }; changed.cardVersion = raw.cardVersion; }
  if (it.state === "refused") {
    const base = it.baseKey ?? it.key;
    let n = (it.edits ?? 0) + 1;
    let fresh = `${base}~${n}`;
    const used = new Set(list.map((x) => x.key));
    while (used.has(fresh)) { n++; fresh = `${base}~${n}`; }
    changed.key = fresh; changed.baseKey = base; changed.edits = n;
  }
  changed.state = "waiting"; changed.failures = 0; changed.dueAt = now;
  delete changed.sendingAt; delete changed.reason;
  list[i] = changed;
  return { ok: true, item: snapshot(changed) };
}

/** Remove an item that is not being sent. */
export function remove(list        , key        )               {
  if (!validList(list)) return { ok: false, error: UNREADABLE };
  const i = find(list, key);
  if (i < 0) return { ok: false, error: NOT_ON_RECORD };
  if (list[i] .state === "sending") return { ok: false, error: SENDING };
  list.splice(i, 1);
  return { ok: true };
}

/** "3 waiting to send", "1 needs you", both, or "Nothing waiting". A bad list says it could not be read. */
export function summary(list         )         {
  if (!validList(list)) return UNREADABLE;
  let waiting = 0, needs = 0;
  for (const it of list) { if (it.state === "refused") needs++; else waiting++; }
  if (!waiting && !needs) return "Nothing waiting";
  const parts           = [];
  if (waiting) parts.push(`${waiting} waiting to send`);
  if (needs) parts.push(needs === 1 ? "1 needs you" : `${needs} need you`);
  return parts.join(", ");
}

/** Save the list as text, including in the middle of a send. */
export function save(list        )         { return JSON.stringify(list); }

/** Read saved text back. A send that was in flight counts as no answer: same key, one failure, next retry after 5 seconds. */
export function read(text         , now        )             {
  if (!timeOk(now)) return { ok: false, error: BAD_TIME };
  if (typeof text !== "string") return { ok: false, error: UNREADABLE };
  let parsed         ;
  try { parsed = JSON.parse(text); } catch { return { ok: false, error: UNREADABLE }; }
  if (!validList(parsed)) return { ok: false, error: UNREADABLE };
  const list = parsed.map((it) => (it.state === "sending" ? noAnswer(it, now) : { ...it }));
  return { ok: true, list };
}
// ---- end of the copy of src/phone-outbox.ts ----

export const STORE_KEY = "harbor-waiting";
export const PLACES_KEY = "harbor-waiting-places";
export const SEND_PATH = "/api/v1/phone/send";
export const LOCK = "harbor-waiting-send";
const TIMEOUT_MS = 20_000;

/** A send key made on this phone. Never reused for different words: an edited refusal gets a new one from the rules. */
export function newKey(c = globalThis.crypto) {
  if (c?.randomUUID) return c.randomUUID();
  const b = c?.getRandomValues ? c.getRandomValues(new Uint8Array(16)) : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
/** On iPhone and iPad nothing is sent while the app is closed. */
export const onIphone = (nav = globalThis.navigator) => !!nav && (/iPhone|iPad|iPod/.test(nav.userAgent ?? "") || (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1));
export const BACKGROUND_LINE = "Waiting items are sent while Harbor is open and there is a signal.";
export const IPHONE_LINE = "On iPhone nothing is sent in the background. Keep Harbor open to send.";
/** What an item says in the list. Words are shown as text, never as markup. */
export const kindWord = (it) => (it.kind === "idea" ? "Idea" : it.kind === "message" ? "Message" : "Vote");
export const preview = (it) => (it.kind === "vote" ? `Vote on ${String(it.card).split(":")[0]}` : String(it.text).replace(/\s+/g, " ").trim().slice(0, 140));
/** The card a vote is for, from its item. */
export const trackerOf = (it) => String(it?.card ?? "").split(":")[0];
/** What the person saw of a card: its kind and its newest buttons, as the server works it out. The same words, or the card changed. */
export const versionOf = (item, pollId) => `${item?.kind === "spec" ? "spec" : "card"}:${[...new Set([...(item?.polls ?? []), pollId].filter(Boolean))].sort().at(-1) ?? ""}`;

function readStore(storage) {
  let raw; try { raw = storage.getItem(STORE_KEY); } catch { return { ok: false, error: "Could not read the list." }; }
  if (raw == null) return { ok: true, who: null, list: [] };
  let o; try { o = JSON.parse(raw); } catch { return { ok: false, error: "Could not read the list." }; }
  if (!o || typeof o !== "object" || (o.who !== null && typeof o.who !== "string")) return { ok: false, error: "Could not read the list." };
  return { ok: true, who: o.who, saved: o.list };
}

/**
 * The list on this phone. Everything that changes it reads, changes and saves in one go with no wait in between, so two
 * windows never overwrite each other. One window sends at a time (a lock), and the server keeps each key 30 days, so a send is once.
 * `send(item)` gives the raw answer; tests pass their own. `changed()` is called after every change.
 */
export function createWaiting({ api, apex, storage = globalThis.localStorage, now = () => Date.now(), locks = globalThis.navigator?.locks, online = () => globalThis.navigator?.onLine !== false, f = undefined, changed = () => {}, send = null } = {}) {
  const listeners = new Set(), results = new Map();
  const fail = (error) => ({ ok: false, error });
  // A send in flight stays "sending" when read back here: another window may be sending it. Only the window that holds the send
  // lock turns a left-over one into "no answer" (recover), which is what a closed app leaves behind. Else next() does it after 2 minutes.
  const load = (recovering = false) => {
    const s = readStore(storage); if (!s.ok) return s;
    if (s.saved === undefined) return { ok: true, who: s.who, list: [] };
    if (recovering) { const r = read(s.saved, now()); return r.ok ? { ok: true, who: s.who, list: r.list } : r; }
    let list; try { list = JSON.parse(s.saved); } catch { return fail("Could not read the list."); }
    return summary(list) === "Could not read the list." ? fail("Could not read the list.") : { ok: true, who: s.who, list };
  };
  const write = (who, list) => { try { storage.setItem(STORE_KEY, JSON.stringify({ who, list: save(list) })); return true; } catch { return false; } };
  /** Read, change, save: no wait between. Gives what `fn` gives, or the reason it could not be read or kept. */
  function mutate(fn, recovering = false) {
    const s = load(recovering); if (!s.ok) return s;
    const out = fn(s.list, s.who); if (!out?.ok) return out;
    if (!write(s.who, s.list)) return fail("Could not keep it on this phone.");
    changed(); return out;
  }
  const tell = (evt) => { for (const l of listeners) { try { l(evt); } catch { /* a listener must not stop the rest */ } } };

  async function post(item) {
    if (send) return send(item);
    const body = { key: item.key, kind: item.kind, thread: item.thread, ...(item.kind === "vote" ? { card: item.card, cardVersion: item.cardVersion } : { text: item.text }) };
    let r; try { r = await rowboatFetch({ api, apex }, SEND_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: JSON.stringify(body).length < 16_000, signal: globalThis.AbortSignal?.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined }, { f }); } catch { return { outcome: "no answer" }; }
    if (!r) return { outcome: "no answer" }; // signed out: nothing was sent
    const j = await r.json().catch(() => null);
    if (j && (j.outcome === "sent" || j.outcome === "card changed")) return j;
    if (j && j.outcome === "refused" && typeof j.reason === "string" && j.reason.trim()) return j;
    if (r.status === 400 && typeof j?.error === "string" && j.error.trim()) return { outcome: "refused", reason: j.error };
    return { outcome: "no answer" };
  }

  const self = {
    /** Who the list belongs to. A different person: what was waiting for the last person is deleted first. Returns how many were deleted. */
    enter(who) {
      if (typeof who !== "string" || !who) return 0;
      const s = readStore(storage); let gone = 0;
      if (!s.ok) return 0; // a list that can't be read is left as it is and said so; it is never replaced by an empty one
      if (s.who !== who) { const l = s.saved === undefined ? { ok: true, list: [] } : read(s.saved, now()); gone = l.ok ? l.list.length : 0; try { storage.removeItem(PLACES_KEY); } catch { /* fine */ } }
      if (s.who !== who) { write(who, []); changed(); }
      return gone;
    },
    get person() { const s = readStore(storage); return s.ok ? s.who : null; },
    /** Put one item. An idea or message needs words; a vote needs its card and version. The same key is the same item. */
    add(item) { const s = load(); if (s.ok && !s.who) return fail("Nobody is signed in on this phone yet."); return mutate((list) => put(list, item, now())); },
    edit: (key, changes) => mutate((list) => edit(list, key, changes, now())),
    remove: (key) => mutate((list) => remove(list, key)),
    /** "Send now": its retry time is now. A refused item needs an edit first, and one in flight is left alone. */
    sendNow: (key) => mutate((list) => {
      const i = list.findIndex((x) => x.key === key); if (i < 0) return fail("That item is not on record.");
      if (list[i].state === "refused") return fail("It was refused. Edit it first.");
      if (list[i].state === "sending") return fail("It is being sent.");
      list[i] = { ...list[i], dueAt: now() }; return { ok: true };
    }),
    /** Everything, or why it could not be read. An empty list is `[]`: "nothing waiting" and "could not read" stay apart. */
    list() { const s = load(); return s.ok ? { ok: true, list: s.list } : s; },
    summary() { const s = load(); return s.ok ? summary(s.list) : s.error; },
    count() { const s = load(); return s.ok ? s.list.length : null; }, // null = could not read, never 0
    has(key) { const s = load(); return s.ok ? s.list.some((x) => x.key === key) : null; },
    /** What the last send of this key answered: { outcome, messageId? } or undefined. */
    result: (key) => results.get(key),
    listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Delete everything waiting (after the person said so), and the places kept for it. */
    clear() { const s = readStore(storage); try { storage.removeItem(STORE_KEY); storage.removeItem(PLACES_KEY); } catch { return false; } if (s.ok && s.who) write(s.who, []); changed(); return true; },
    /**
     * Send what is due, oldest first, while there is a signal. Only one window does it at once; another one that asks meanwhile
     * does nothing. A lost answer keeps its key and is asked again later: the server says what it did the first time.
     */
    async flush() {
      if (!online()) return "offline";
      const run = async () => {
        if (locks?.request && !mutate(() => ({ ok: true }), true).ok) return "unreadable"; // we hold the lock: nothing else is sending, so a "sending" left over was lost
        for (let n = 0; n < 100; n++) {
          let picked = null;
          const got = mutate((list) => { const r = next(list, now()); if (!r.ok) return r; picked = r.item; return { ok: true }; });
          if (!got.ok) return "unreadable";
          if (!picked) return "done";
          changed();
          const a = await post(picked);
          const key = picked.key, outcome = a?.outcome === "sent" || a?.outcome === "card changed" || a?.outcome === "refused" ? a.outcome : "no answer";
          const answer = outcome === "refused" ? { outcome, reason: a.reason } : { outcome };
          const kept = mutate((list) => { const r = settle(list, key, answer, now()); return r.ok ? { ok: true, r } : r; });
          results.set(key, { ...answer, ...(typeof a?.messageId === "string" ? { messageId: a.messageId } : {}), ...(a?.repeated ? { repeated: true } : {}) });
          if (results.size > 200) results.delete(results.keys().next().value);
          if (!kept.ok) return "unreadable";
          tell({ key, item: picked, outcome });
          if (outcome === "no answer") return "waiting"; // its retry time is set; the rest of that thread waits behind it
        }
        return "more";
      };
      if (!locks?.request) return run(); // no lock in this browser: the server still keeps a key once
      return locks.request(LOCK, { ifAvailable: true }, (lock) => (lock ? run() : "busy"));
    },
  };
  return self;
}

/**
 * Put one idea, message or vote in the list and try to send it now. Everything that is written goes this way, so it has one key
 * whether or not there is a signal. Answers: sent (with the message id when Rowboat gave one), waiting (no signal or no answer:
 * it is kept and will arrive once), refused (taken back out of the list: the caller shows the reason and keeps the words),
 * error (could not be kept: nothing was queued).
 */
export async function sendOnce(waiting, item) {
  const key = item.key ?? newKey(), made = waiting.add({ ...item, key });
  if (!made.ok) return { state: "error", error: made.error };
  // "busy": another send (here or in another window) holds the lock. It is not "no signal", so wait for it a moment.
  for (let i = 0; (await waiting.flush()) === "busy" && i < 40; i++) await new Promise((r) => setTimeout(r, 250));
  const l = waiting.list();
  if (!l.ok) return { state: "error", error: l.error };
  const it = l.list.find((x) => x.key === key), got = waiting.result(key);
  if (!it) return { state: "sent", messageId: got?.messageId };
  if (it.state === "refused") { waiting.remove(key); return { state: "refused", reason: it.reason, changed: it.reason === CHANGED_CARD }; }
  return { state: "waiting" };
}

/** The line at the top and the list behind it. `waiting` is createWaiting(); `sheet` is the app's sheet. */
export function createWaitingScreen({ waiting, sheet, line, look = () => {}, iphone = onIphone() }) {
  let open = false, confirmKey = null, editing = null;
  const nowWords = (it) => (it.state === "refused" ? (/[.!?]$/.test(it.reason) ? it.reason : `${it.reason}.`) : it.state === "sending" ? "Sending…" : it.state === "no_answer" ? "No answer yet. It will try again." : "Waiting to send");
  function draw() {
    const l = waiting.list();
    line.hidden = l.ok && l.list.length === 0;
    line.textContent = l.ok ? summary(l.list) : l.error;
    if (open && sheet.isOpen) sheet.fill(body());
    else open = false;
  }
  function row(it) {
    const box = el("li", `wait-row ${it.state}`), head = el("p", "wait-head"), acts = el("div", "wait-acts");
    head.append(el("b", "", kindWord(it)), el("span", "hint", ` ${nowWords(it)}`));
    if (editing === it.key) {
      const area = el("textarea"), say = el("p", "hint"); area.rows = 4; area.maxLength = 60_000; area.value = it.text ?? ""; area.setAttribute("aria-label", "Your words"); say.setAttribute("role", "status");
      const ok = el("button", "btn-signal", "Save"), no = el("button", "btn-ghost", "Cancel"); ok.type = no.type = "button";
      ok.addEventListener("click", () => { const r = waiting.edit(it.key, { text: area.value }); if (!r.ok) { say.textContent = r.error; return; } editing = null; draw(); });
      no.addEventListener("click", () => { editing = null; draw(); });
      acts.append(ok, no); box.append(head, area, say, acts); return box;
    }
    box.append(head, el("p", "wait-text", preview(it)));
    const send = el("button", "btn-signal", "Send now"), change = el("button", "btn-ghost", "Edit"), del = el("button", "btn-ghost", confirmKey === it.key ? "Tap again to delete" : "Delete");
    send.type = change.type = del.type = "button";
    send.addEventListener("click", async () => { const r = waiting.sendNow(it.key); if (!r.ok) return look(r.error); const s = await waiting.flush(); look(s === "offline" ? "No signal yet. It goes when the signal is back." : ""); draw(); });
    change.addEventListener("click", () => { editing = it.key; draw(); });
    del.addEventListener("click", () => { if (confirmKey !== it.key) { confirmKey = it.key; draw(); return; } confirmKey = null; const r = waiting.remove(it.key); if (!r.ok) look(r.error); draw(); });
    if (it.state !== "refused" && it.state !== "sending") acts.append(send);
    if (it.kind !== "vote" && it.state !== "sending") acts.append(change);
    if (it.state !== "sending") acts.append(del); // one in flight waits for its answer
    box.append(acts); return box;
  }
  function body() {
    const box = el("div", "wait"), l = waiting.list();
    const note = el("p", "hint", `${BACKGROUND_LINE}${iphone ? ` ${IPHONE_LINE}` : ""}`); box.append(note);
    if (!l.ok) { box.append(el("p", "", l.error)); return box; }
    if (!l.list.length) { box.append(el("p", "", "Nothing waiting")); return box; }
    const ul = el("ul", "wait-list"); for (const it of l.list) ul.append(row(it)); box.append(ul); return box;
  }
  line.addEventListener("click", () => { open = true; confirmKey = editing = null; sheet.open("Waiting to send", body(), { closed: () => { open = false; } }); });
  return { draw };
}

/** Sign-out with things waiting: say how many and ask. `then` runs when the person is free to sign out. */
export function askBeforeSignOut({ waiting, sheet, signOut }) {
  const n = waiting.count();
  if (n === 0) { // one stray tap at the foot of the page must not sign a person out
    const ask = el("div", "wait"), yes = el("button", "btn-signal", "Sign out"), no = el("button", "btn-ghost", "Stay signed in"); yes.type = no.type = "button";
    yes.addEventListener("click", () => { sheet.close(); signOut(); }); no.addEventListener("click", () => sheet.close());
    const acts = el("div", "wait-acts"); acts.append(yes, no); ask.append(el("p", "", "Sign out of Harbor on this phone?"), acts); return sheet.open("Sign out", ask);
  }
  const box = el("div", "wait"), say = el("p", "", n === null ? "Could not read what is waiting to send on this phone." : `${n} ${n === 1 ? "item is" : "items are"} waiting to send.`), hint = el("p", "hint", "Send them first, or delete them. They are never left for the next person.");
  const go = el("button", "btn-signal", "Send first"), del = el("button", "btn-ghost", "Delete and sign out"), stay = el("button", "btn-ghost", "Stay signed in"), status = el("p", "hint"); status.setAttribute("role", "status");
  go.type = del.type = stay.type = "button";
  go.addEventListener("click", async () => {
    go.disabled = true; status.textContent = "Sending…";
    const s = await waiting.flush(), left = waiting.count();
    if (left === 0) { sheet.close(); return signOut(); }
    go.disabled = false;
    status.textContent = s === "offline" ? `No signal. ${left} still waiting. Try again when the signal is back, or delete.` : `${left} still waiting. Some need you or have no answer yet. Look at them, or delete.`;
  });
  del.addEventListener("click", () => { if (waiting.clear()) { sheet.close(); signOut(); } else status.textContent = "Could not delete them. Nothing was changed."; });
  stay.addEventListener("click", () => sheet.close());
  const acts = el("div", "wait-acts"); acts.append(go, del, stay); box.append(say, hint, acts, status);
  sheet.open("Sign out", box);
}

/** A copy of where things go, kept so a send can be written with no signal: the inbox, the team, and the agents by name. */
export function keepPlaces(info, who, storage = globalThis.localStorage) {
  try {
    const inbox = (info.spaces ?? []).find((s) => s.kind !== "direct" && String(s.name).toLowerCase().replace(/^#/, "") === "inbox"), team = (info.spaces ?? []).find((s) => s.kind !== "direct" && String(s.name).toLowerCase().replace(/^#/, "") === "team");
    storage.setItem(PLACES_KEY, JSON.stringify({ who, inbox: inbox?.id ?? null, team: team?.id ?? null, agents: (info.agents ?? []).map((a) => ({ id: a.id, displayName: a.displayName })) }));
  } catch { /* storage off */ }
}
/** The kept places for this person, or null (never a guess). */
export function readPlaces(who, storage = globalThis.localStorage) {
  try { const p = JSON.parse(storage.getItem(PLACES_KEY) || "null"); return p && p.who === who && Array.isArray(p.agents) ? p : null; } catch { return null; }
}
