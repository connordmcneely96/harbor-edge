// #494 (runway 45, part 1): when the notebook is down, use the plain document.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFeed, DAY_MS, feedEntry, missing, route, say, state, stateWithStatus } from "../src/notebook-fallback.ts";

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);

test("proof: one bad answer changes nothing", () => {
  const s = state(
    [
      { at: T0, ok: true },
      { at: T0 + 1000, ok: false },
    ],
    T0 + 2000,
  );
  assert.equal(s, "working");
  assert.equal(route(s), "notebook");
});

test("proof: 24 hours with only one try is shaky, not down", () => {
  const s = state(
    [
      { at: T0, ok: true },
      { at: T0 + DAY_MS, ok: false },
    ],
    T0 + DAY_MS + 1000,
  );
  assert.equal(s, "shaky");
  assert.equal(route(s), "notebook"); // shaky is not down: nothing moves yet
  const down = state(
    [
      { at: T0, ok: true },
      { at: T0 + 1000, ok: false },
      { at: T0 + 2000, ok: false },
      { at: T0 + DAY_MS, ok: false },
    ],
    T0 + DAY_MS + 1000,
  );
  assert.equal(down, "down");
});

test("proof: it says so once when changing and explains what still works", () => {
  assert.equal(say("working", "working"), null);
  const msg = say("working", "down");
  assert.ok(msg);
  assert.match(msg, /questions answered from the document/i);
  assert.match(msg, /no audio/i);
});

test("proof: coming back requires two good answers in a row and lists what was missed", () => {
  const base = [
    { at: T0, ok: true },
    { at: T0 + 1000, ok: false },
    { at: T0 + 2000, ok: false },
    { at: T0 + DAY_MS, ok: false },
  ];
  assert.equal(state([...base, { at: T0 + DAY_MS + 1000, ok: true }], T0 + DAY_MS + 2000), "shaky");
  assert.equal(
    state([...base, { at: T0 + DAY_MS + 1000, ok: true }, { at: T0 + DAY_MS + 2000, ok: true }], T0 + DAY_MS + 3000),
    "working",
  );
  const f1 = appendFeed([], { title: "One", link: "https://example.test/1", date: T0, lines: ["a", "b", "c"] }).feed;
  const f2 = appendFeed(f1, { title: "One dup", link: "https://example.test/1/", date: T0, lines: ["a", "b", "c"] }).feed;
  assert.equal(f2.length, 1);
  const f3 = appendFeed(f2, { title: "Two", link: "https://example.test/2", date: T0, lines: ["d", "e", "f"] }).feed;
  assert.deepEqual(missing([{ link: "https://example.test/1" }], f3).map((e) => e.title), ["Two"]);
});

test("proof: a private source never goes to the shared document", () => {
  assert.equal(feedEntry({ title: "Secret", link: "https://example.test/s", private: true }), null);
});

test("break cases: never set up, unreadable, empty", () => {
  assert.equal(state({ configured: false, events: [] }, T0), "never set up");
  assert.equal(stateWithStatus(null, T0).status, "not on record");
  assert.equal(stateWithStatus("bad", T0).status, "could not read");
  assert.equal(stateWithStatus([], T0).status, "nothing found");
});

test("review: two quick failures move nobody and say nothing; down says so once, and so does coming back", () => {
  assert.equal(route("shaky", "notebook"), "notebook"); assert.equal(route("shaky", "document feed"), "document feed");
  assert.equal(say("working", "shaky"), null); assert.equal(say("shaky", "working"), null);
  assert.match(say("shaky", "down")!, /is down/); assert.equal(say("down", "shaky"), null);
  assert.match(say("shaky", "working", "document feed")!, /working again/);
});
test("review: two links that differ by a capital in the path are two sources", () => {
  const f = appendFeed(appendFeed([], { title: "a", link: "https://youtu.be/AbC" }).feed, { title: "b", link: "https://YOUTU.be/abC" });
  assert.equal(f.added, true);
  assert.equal(appendFeed(f.feed, { title: "a", link: "https://YouTu.be/AbC/" }).added, false);
});

// ── #554 (runway 45, part 2): the desk ──
import { ASK_TIMEOUT_MS, HISTORY_KEEP, NotebookDesk, answerFromNotes, classifyFailure, judge, readSaved, statusFromError, type DeskIO, type Saved } from "../src/notebook-fallback.ts";

function world(over: Partial<DeskIO> = {}) {
  const w = {
    store: new Map<string, unknown>(), now: T0, team: [] as string[], told: [] as string[][], sends: [] as Array<[string, Record<string, unknown>]>,
    notes: [{ path: "knowledge/durable.md", text: "Durable agents keep state between runs.\nThey resume after a crash." }] as Array<{ path: string; text: string }> | Error,
    sendFails: null as Error | null, configured: true,
  };
  const io: DeskIO = {
    kv: { get: async (k) => (w.store.has(k) ? structuredClone(w.store.get(k)) : undefined), put: async (k, v) => void w.store.set(k, structuredClone(v)) },
    now: () => w.now, configured: () => w.configured, title: "Harbor",
    dispatch: async (op, p) => { if (w.sendFails) throw w.sendFails; w.sends.push([op, p]); return true; },
    readNotes: async () => { if (w.notes instanceof Error) throw w.notes; return w.notes; },
    tell: async (s, r, t) => void w.told.push([s, r, t]), team: async (t) => void w.team.push(t), ...over,
  };
  return { w, io, desk: new NotebookDesk(io) };
}
const R = { spaceId: "S", rootId: "R" };
const bad = (text = "boom") => ({ op: "ask", ok: false, text, reply: R });
async function goDown(w: ReturnType<typeof world>["w"], desk: NotebookDesk) {
  w.now = T0; await desk.result({ op: "ask", ok: true, text: "fine" });
  for (const dt of [1000, 2000, DAY_MS]) { w.now = T0 + dt; await desk.result({ op: "add", ok: false, text: "boom" }); }
}

test("sorting: only three kinds count toward down, the rest say themselves", () => {
  assert.equal(classifyFailure({ timedOut: true }), "no answer in time");
  assert.equal(classifyFailure({ text: "Traceback ..." }), "broken");
  assert.equal(classifyFailure({ status: 502 }), "server error");
  assert.equal(classifyFailure({ status: 422 }), "bad question");
  assert.equal(classifyFailure({ status: 404 }), "not found");
  assert.equal(classifyFailure({ status: 429 }), "rate limit");
  assert.equal(classifyFailure({ auth: true, text: "x" }), "sign-in needed");
  assert.equal(classifyFailure({ status: 403, text: "API rate limit exceeded" }), "rate limit");
  assert.equal(statusFromError(new Error("GitHub POST /repos/a/b/dispatches → 404 nope")), 404);
  assert.equal(statusFromError("nothing"), undefined);
});

test("proof: never switched on is not down; one bad question changes nothing; a rate limit starts no fallback", async () => {
  const { w, desk } = world();
  assert.equal(await desk.isDown(), false);
  assert.match(await desk.ask("what is durable?", "S", "R", "me"), /Asking the \*\*Harbor\*\*/);
  assert.equal(w.sends.length, 1);
  assert.equal(readSaved(w.store.get("notebook-bridge")).saved.events.length, 0); // sending is not an answer
  for (let i = 0; i < 5; i++) { w.now += 1000 * (i + 1); const d = await desk.result(bad("bad question: too long")); assert.match(d.text!, /bad question/); }
  for (let i = 0; i < 5; i++) { w.now += 1000; const d = await desk.result(bad("HTTP 429 rate limit")); assert.match(d.text!, /rate limit.*waits/); }
  w.now += DAY_MS * 3; await desk.result(bad("sign-in needed"));
  w.now += DAY_MS; await desk.result(bad("notebook not found"));
  assert.equal(await desk.isDown(), false);
  assert.deepEqual(w.team, []);
  assert.equal(w.told.length, 0);
});

test("proof: down and back again posts two lines, not ten; the answer comes from the notes", async () => {
  const { w, desk } = world();
  await goDown(w, desk);
  assert.equal(w.team.length, 1); assert.match(w.team[0]!, /is down/);
  for (let i = 0; i < 6; i++) { w.now += 1000; await desk.result({ op: "add", ok: false, text: "boom" }); }
  assert.equal(w.team.length, 1);
  const a = await desk.ask("How do durable agents resume?", "S", "R", "me");
  assert.match(a, /notebook is down/); assert.match(a, /knowledge\/durable\.md/); assert.match(a, /Durable agents keep state/);
  assert.equal(w.sends.length, 0);
  w.now += 1000; await desk.result({ op: "ping", ok: true }); assert.equal(w.team.length, 1); // one good answer is not back yet
  assert.equal(await desk.isDown(), true);
  w.now += 1000; await desk.result({ op: "ping", ok: true });
  assert.equal(w.team.length, 2); assert.match(w.team[1]!, /working again/);
  assert.equal(await desk.isDown(), false);
  for (let i = 0; i < 4; i++) { w.now += 1000; await desk.result({ op: "ping", ok: true }); }
  assert.equal(w.team.length, 2);
});

test("proof: nothing in the notes says nothing was found, and unreadable notes say so, never 'not set up'", async () => {
  const { w, desk } = world();
  await goDown(w, desk);
  assert.match(await desk.ask("quarterly kombucha budget", "S", "R", "me"), /Nothing in the notes matches/);
  w.notes = new Error("GitHub GET → 500 down");
  const t = await desk.ask("durable agents", "S", "R", "me");
  assert.match(t, /could not read the notes/); assert.doesNotMatch(t, /set up/i);
  assert.equal(answerFromNotes("", [{ path: "a.md", text: "x" }]).found, false);
  assert.equal(answerFromNotes("the and of", [{ path: "a.md", text: "the and of" }]).found, false);
  assert.equal(answerFromNotes("durable", null as never).found, false);
});

test("proof: a question asked before it went down and answered later is not answered twice", async () => {
  const { w, desk } = world();
  w.now = T0; await desk.result({ op: "ask", ok: true });
  await desk.ask("How do durable agents resume?", "S", "R", "me");
  w.now = T0 + 1000; await desk.result({ op: "add", ok: false, text: "boom" });
  w.now = T0 + 2000; await desk.result({ op: "add", ok: false, text: "boom" });
  w.now = T0 + DAY_MS; await desk.tick(); // times out the ask: third failure, a day since the last good answer
  assert.equal(w.told.length, 1); assert.match(w.told[0]![2], /knowledge\/durable\.md/);
  w.now += 1000;
  assert.deepEqual(await desk.result({ op: "ask", ok: true, text: "late answer", reply: R }), { post: false });
  assert.deepEqual(await desk.result({ op: "ask", ok: true, text: "again", reply: R }), { post: true }); // marker used once
});

test("a timeout with the notebook still up says so and keeps the late answer wanted", async () => {
  const { w, desk } = world();
  w.now = T0; await desk.result({ op: "ask", ok: true });
  await desk.ask("hello there friend", "S", "R", "me");
  w.now = T0 + ASK_TIMEOUT_MS - 1; await desk.tick(); assert.equal(w.told.length, 0); // edge of the limit: not yet
  w.now = T0 + ASK_TIMEOUT_MS; await desk.tick(); assert.equal(w.told.length, 1); assert.match(w.told[0]![2], /no answer in time/);
  assert.deepEqual(await desk.result({ op: "ask", ok: true, text: "late", reply: R }), { post: true });
});

test("history keeps the newest 50 and survives a restart", async () => {
  const a = world();
  for (let i = 0; i < 60; i++) { a.w.now = T0 + i * 1000; await a.desk.result({ op: "add", ok: i % 2 === 0 }); }
  const saved = readSaved(a.w.store.get("notebook-bridge")).saved;
  assert.equal(saved.events.length, HISTORY_KEEP); assert.equal(saved.events[0]!.at, T0 + 10_000);
  const b = new NotebookDesk(a.io); // a restart: a new desk over the same storage
  assert.equal(judge(readSaved(a.w.store.get("notebook-bridge")).saved, T0 + 60_000), "working");
  await b.result({ op: "add", ok: true }); assert.equal(readSaved(a.w.store.get("notebook-bridge")).saved.events.length, HISTORY_KEEP);
});

test("two events at once are both kept", async () => {
  const { w, desk } = world();
  await Promise.all([desk.result({ op: "add", ok: true }), desk.result({ op: "add", ok: false, text: "x" }), desk.ask("a question here", "S", "R", "me")]);
  const s = readSaved(w.store.get("notebook-bridge")).saved;
  assert.equal(s.events.length, 2); assert.equal(s.pending.length, 1);
});

test("unreadable history is kept aside, never read as empty by accident, and not read as 'down'; empty is not on record", async () => {
  const { w, desk } = world();
  w.store.set("notebook-bridge", "garbage");
  assert.equal(readSaved("garbage").status, "could not read"); assert.equal(readSaved(undefined).status, "not on record");
  assert.match(await desk.ask("a question here", "S", "R", "me"), /Asking/);
  await desk.result({ op: "add", ok: false, text: "x" });
  assert.equal(w.store.get("notebook-bridge:unreadable"), "garbage");
  assert.equal(await desk.isDown(), false);
});

test("sources wait in the feed list while down, private ones never, and the catch-up goes out once on return", async () => {
  const { w, desk } = world();
  assert.equal(await desk.hold([{ title: "x", link: "https://e.test/1" }]), false); // working: not held
  await goDown(w, desk);
  assert.equal(await desk.hold([{ title: "A", link: "https://e.test/a", summary: "One. Two. Three." }, { title: "Secret", link: "https://e.test/s", private: true }, { title: "A again", link: "https://E.test/a/" }, { title: "No link" }]), true);
  assert.deepEqual(readSaved(w.store.get("notebook-bridge")).saved.feed.map((e) => e.title), ["A"]);
  w.now += 1000; await desk.result({ op: "ping", ok: true }); assert.equal(w.sends.length, 0);
  w.now += 1000; await desk.result({ op: "ping", ok: true });
  assert.equal(w.sends.length, 1); assert.equal(w.sends[0]![0], "add");
  assert.deepEqual((w.sends[0]![1].items as Array<{ url?: string }>)[0], { url: "https://e.test/a" });
  assert.doesNotMatch(JSON.stringify(w.sends), /Secret|e\.test\/s/);
  assert.equal(readSaved(w.store.get("notebook-bridge")).saved.feed.length, 0);
  await desk.tick(); assert.equal(w.sends.length, 1);
});

test("while down, a probe asks the notebook now and then (30 minutes), one at a time", async () => {
  const { w, desk } = world();
  await goDown(w, desk);
  w.now += 31 * 60_000; await desk.tick(); await desk.tick();
  assert.deepEqual(w.sends.map((s) => s[0]), ["ping"]);
  assert.deepEqual(await desk.result({ op: "ping", ok: true }), { post: false }); // a probe's answer is not a message
});

test("a throw anywhere in the desk never stops the plain ask, and a failing dispatch names the real failure", async () => {
  const brokenStore = world({ kv: { get: async () => { throw new Error("no storage"); }, put: async () => { throw new Error("no storage"); } } });
  assert.match(await brokenStore.desk.ask("a question here", "S", "R", "me"), /Asking/);
  assert.equal(brokenStore.w.sends.length, 1);
  const f = world(); f.w.sendFails = new Error("GitHub POST /x → 401 bad credentials");
  assert.match(await f.desk.ask("a question here", "S", "R", "me"), /sign-in needed/);
  f.w.sendFails = new Error("GitHub POST /x → 429 slow down");
  assert.match(await f.desk.ask("a question here", "S", "R", "me"), /rate limit.*waits/);
  f.w.sendFails = new Error("GitHub POST /x → 503 x");
  await f.desk.ask("a question here", "S", "R", "me");
  assert.equal(readSaved(f.w.store.get("notebook-bridge")).saved.events.at(-1)!.kind, "server error");
});

test("odd characters: names with backticks, @ and unicode cannot break out of the reply", () => {
  const r = answerFromNotes("café `agents` @here", [{ path: "knowledge/we`ird @x.md", text: "café `agents` @here ping @channel" }]);
  assert.equal(r.found, true); assert.doesNotMatch(r.text, /@(?!​)/); assert.doesNotMatch(r.text.split("\n").slice(1).join(""), /`[^`]*`[^`]*`[^`]*`[^`]*`/);
});

test("review: a traceback that says logging is not a sign-in fault", async () => {
  const { classifyFailure } = await import("../src/notebook-fallback.ts");
  assert.equal(classifyFailure({ text: "File logging/__init__.py crashed" }), "broken");
  assert.equal(classifyFailure({ text: "please log in again" }), "sign-in needed");
});

test("review: notes left unread are said; notes named like the question are read first", async () => {
  const { answerFromNotes, pickNotes } = await import("../src/notebook-fallback.ts");
  assert.match(answerFromNotes("zebra stripes", [{ path: "knowledge/a.md", text: "x" }], 34).text, /34 more were left unread/);
  assert.doesNotMatch(answerFromNotes("zebra stripes", [{ path: "knowledge/a.md", text: "x" }]).text, /unread/);
  assert.deepEqual(pickNotes(["k/2026-11-01-old.md", "k/2026-11-09-new.md", "k/2026-10-01-zebra.md"], "zebra stripes", 2), ["k/2026-10-01-zebra.md", "k/2026-11-09-new.md"]);
});

test("review: a history that can't be read is kept aside and recording goes on", async () => {
  const { NotebookDesk, readSaved } = await import("../src/notebook-fallback.ts");
  const m = new Map<string, unknown>([["notebook-bridge", "garbage"]]);
  const desk = new NotebookDesk({ kv: { get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v) }, now: () => 1e12, configured: () => true, title: "H", dispatch: async () => true, readNotes: async () => [], tell: async () => {}, team: async () => {} });
  await desk.result({ op: "ask", ok: true });
  assert.equal(m.get("notebook-bridge:unreadable"), "garbage");
  assert.equal(readSaved(m.get("notebook-bridge")).saved.events.length, 1);
});
