import test from "node:test";
import assert from "node:assert/strict";
import { applySuggestion, asOf, empty, logLine, read, save, suggest, type Change, type Store } from "../src/state-writes.ts";

const ch = (id: string, version: number, set: Change["set"], more: Partial<Change> = {}): Change => ({ id, version, who: "a", at: 1, source: "test", set, ...more });
const ok = (r: ReturnType<typeof save>): Store => { assert.ok(r.ok, JSON.stringify(r)); return r.store; };

test("two writers on one version: one wins, the other hears what changed, even for another field", () => {
  const s = ok(save(empty(), ch("1", 0, { x: 1 })));
  const r = save(s, ch("2", 0, { y: 2 }, { who: "b" }));
  assert.ok(!r.ok && r.refused === "divergent_update" && r.now === 1 && r.since[0]?.fields[0]?.field === "x" && r.do === "read again and redo");
  assert.deepEqual(s.data, { x: 1 });
});
test("a crash after the log line is settled on the next read, and the same save sent again is one save", () => {
  const cut = ok(logLine(empty(), ch("1", 0, { x: 1, y: 2 })));
  assert.equal(cut.version, 0);
  const r = read(cut);
  assert.ok(r.ok && r.settled && r.store.version === 1);
  assert.deepEqual(r.store.data, { x: 1, y: 2 });
  const again = save(cut, ch("1", 0, { y: 2, x: 1 }));
  assert.ok(again.ok && again.repeated && again.store.log.length === 1);
  assert.equal(save(cut, ch("1", 0, { x: 9 })).ok, false);
});
test("a thousand random interleavings lose nothing", () => {
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let s = empty(); const seen = [0, 0, 0, 0], done: string[] = [];
  for (let i = 0; i < 1000; i++) {
    const w = rnd(4);
    if (rnd(2)) { const r = read(s); assert.ok(r.ok); s = r.store; seen[w] = s.version; continue; }
    const c = ch(`c${i}`, seen[w]!, { [`k${i}`]: i }, { who: `w${w}` }), r = rnd(5) ? save(s, c) : logLine(s, c);
    if (r.ok) { s = r.store; done.push(`k${i}`); } else assert.equal(r.refused, "divergent_update");
  }
  const end = read(s); assert.ok(end.ok && done.length > 50);
  assert.deepEqual(Object.keys(end.store.data).sort(), done.sort());
  assert.equal(end.store.log.length, done.length);
});
test("old versions stay readable, null is not the same as gone, and odd names are safe", () => {
  let s = ok(save(empty(), ch("1", 0, { a: null })));
  s = ok(save(s, ch("2", 1, JSON.parse('{"__proto__":{"x":1},"é \\n":2}'), { remove: ["a"] })));
  assert.deepEqual(Object.keys(s.data), ["__proto__", "é \n"]);
  const one = asOf(s, 1), none = asOf(s, 0);
  assert.ok(one.ok && none.ok);
  assert.deepEqual(one.data, { a: null });
  assert.deepEqual(none.data, {});
  assert.deepEqual(asOf(s, 9), { ok: false, why: "no such version" });
  assert.deepEqual(asOf(null, 0), { ok: false, why: "could not read" });
});
test("bad input is refused by name and never half lands", () => {
  const s = empty();
  for (const c of [ch("1", 0, {}), ch("", 0, { a: 1 }), ch("1", 5, { a: 1 }), ch("1", NaN, { a: 1 }), ch("1", 0, { a: 1, b: NaN }), ch("1", 0, { a: 1 }, { at: NaN }), ch("1", 0, { a: 1 }, { remove: ["a"] })]) {
    const r = save(s, c); assert.ok(!r.ok && r.refused === "bad_change", JSON.stringify(c));
  }
  assert.deepEqual(s, empty());
  const r = save({ version: 3, data: {}, log: [] }, ch("1", 3, { a: 1 })); assert.ok(!r.ok && r.refused === "bad_store");
});
test("anyone suggests, only the named writer applies, and the caller's later edits don't reach the store", () => {
  const list: number[] = [1], sug = suggest(ch("1", 0, { list }, { who: "bot" }));
  list.push(2);
  const no = applySuggestion(empty(), sug, "bot", "conn"); assert.ok(!no.ok && no.refused === "not_the_writer");
  const s = ok(applySuggestion(empty(), sug, "conn", "conn"));
  assert.deepEqual(s.data, { list: [1] });
  assert.match(s.log[0]!.source, /suggested by bot/);
});

// ---- the three sprint maps (runway 165, part 2) ----
import { KEEP_LINES, SPRINT_MAPS, changeMap, readMap, sprintHistory, trim, type Kv, type Json } from "../src/state-writes.ts";
import { historyCommand } from "../src/agent.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));
/** A Durable Object's storage as far as these functions use it: values are copied in and out, and a transaction is one step at a time. */
function fakeKv(init: Record<string, unknown> = {}, o: { txFails?: number; getThrows?: boolean } = {}) {
  const m = new Map<string, unknown>(Object.entries(init).map(([k, v]) => [k, v])), puts: string[] = []; let tail: Promise<unknown> = Promise.resolve(), fails = o.txFails ?? 0, txCalls = 0;
  const get = async (k: string) => { await tick(); if (o.getThrows) throw new Error("storage is down"); return m.has(k) ? structuredClone(m.get(k)) : undefined; };
  const put = async (k: string, v: unknown) => { await tick(); puts.push(k); m.set(k, structuredClone(v)); };
  const kv: Kv = { get, put, transaction: (fn) => { const run = tail.then(() => { txCalls++; if (fails > 0) { fails--; throw new Error("transaction refused"); } return fn({ get, put }); }); tail = run.catch(() => 0); return run; } };
  return { kv, m, puts, calls: () => txCalls };
}
const ap = (by: string) => ({ by, at: "2026-12-31T00:00:00.000Z", title: "T" });

test("fifty approvals at once all stay, each with its own log line", async () => {
  const { kv } = fakeKv();
  const all = await Promise.all(Array.from({ length: 50 }, (_, i) => changeMap(kv, "approved", () => ({ set: { [`s${i}`]: ap(`p${i}`) } }), `p${i}`, "approved", 1_000 + i)));
  assert.ok(all.every((r) => r.state === "saved"), JSON.stringify(all.find((r) => r.state !== "saved")));
  const r = await readMap(kv, "approved"); assert.ok(r.ok);
  assert.equal(Object.keys(r.data).length, 50); assert.equal(r.store.version, 50); assert.equal(r.store.log.length, 50);
});
test("two at once on the same field: both are logged, the later one wins, nothing is lost", async () => {
  const { kv } = fakeKv();
  await Promise.all([changeMap(kv, "confirmed", () => ({ set: { x: ap("a") } }), "a", "s"), changeMap(kv, "confirmed", () => ({ set: { x: ap("b") } }), "b", "s")]);
  const r = await readMap(kv, "confirmed"); assert.ok(r.ok && r.store.log.length === 2);
});
test("the old shape loads once as version 1, an odd entry is left out and counted, and the old key is never changed", async () => {
  const old = { a: ap("x"), b: { by: "y", at: new Date(0), gone: undefined, n: NaN, ok: 1 }, c: "junk", d: undefined, "": ap("z") };
  const { kv, m, puts } = fakeKv({ "sprints:approved": old });
  const r = await readMap(kv, "approved"); assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.data).sort(), ["a", "b"]); assert.equal((r.data.b as Record<string, Json>).at, "1970-01-01T00:00:00.000Z");
  assert.equal(r.store.version, 1); assert.match(r.store.log[0]!.source, /3 odd entries left out/);
  assert.deepEqual(puts, [], "reading writes nothing");
  assert.equal((await changeMap(kv, "approved", () => ({ set: { e: ap("q") } }), "q", "approved")).state, "saved");
  const s = m.get("sprints:approved:log") as { version: number; log: unknown[] }; assert.equal(s.version, 2); assert.equal(s.log.length, 2);
  assert.deepEqual(Object.keys(m.get("sprints:approved") as object), ["a", "b", "c", "d", ""]);
  (m.get("sprints:approved") as Record<string, unknown>).zzz = ap("late"); // a rolled-back Worker's later write is not read as a second move
  const again = await readMap(kv, "approved"); assert.ok(again.ok && !("zzz" in again.data) && again.store.version === 2);
});
test("a map that can't be read is never replaced by an empty one; empty, absent and unreadable are different answers", async () => {
  for (const bad of ["text", ["a"], 7, new Map([["a", ap("x")]]), { c: "junk", d: 5 }]) {
    const { kv, puts } = fakeKv({ "sprints:approved": bad });
    const r = await readMap(kv, "approved"); assert.ok(!r.ok && r.why === "could not read", String(bad));
    const w = await changeMap(kv, "approved", () => ({ set: { a: ap("q") } }), "q", "approved");
    assert.deepEqual([w.state, puts], ["not saved", []]);
  }
  const damaged = fakeKv({ "sprints:broken:log": { version: 3, data: {}, log: [] } });
  assert.equal((await readMap(damaged.kv, "broken")).ok, false);
  assert.equal((await changeMap(damaged.kv, "broken", () => ({ set: { a: ap("q") } }), "q", "x")).state, "not saved"); assert.deepEqual(damaged.puts, []);
  const down = fakeKv({}, { getThrows: true }); assert.equal((await readMap(down.kv, "approved")).ok, false);
  const none = await readMap(fakeKv().kv, "approved"); assert.ok(none.ok && Object.keys(none.data).length === 0 && none.store.version === 0);
  const blank = await readMap(fakeKv({ "sprints:approved": {} }).kv, "approved"); assert.ok(blank.ok && blank.store.version === 0);
});
test("a stop between the log line and the record is settled on the next read, and the next save builds on it", async () => {
  const cut = ok(logLine(empty(), ch("1", 0, { x: { by: "a" } })));
  const { kv, m } = fakeKv({ "sprints:approved:log": cut });
  const r = await readMap(kv, "approved"); assert.ok(r.ok && r.store.version === 1 && "x" in r.data);
  assert.equal((await changeMap(kv, "approved", () => ({ set: { y: ap("b") } }), "b", "s")).state, "saved");
  assert.deepEqual(Object.keys((m.get("sprints:approved:log") as Store).data).sort(), ["x", "y"]);
});
test("a refused try is redone on a fresh read, at most three times, then it says not saved and wrote nothing", async () => {
  const two = fakeKv({}, { txFails: 2 });
  assert.equal((await changeMap(two.kv, "approved", () => ({ set: { a: ap("p") } }), "p", "s")).state, "saved"); assert.equal(two.calls(), 3);
  const three = fakeKv({}, { txFails: 3 }), r = await changeMap(three.kv, "approved", () => ({ set: { a: ap("p") } }), "p", "s");
  assert.deepEqual([r.state, three.calls(), three.puts], ["not saved", 3, []]);
  const rr = await changeMap(fakeKv().kv, "approved", () => { throw new Error("plan broke"); }, "p", "s"); assert.equal(rr.state, "not saved");
});
test("a save whose answer was lost, sent again with the same id, is one save", async () => {
  const f = fakeKv(); let first = true; const kv: Kv = { ...f.kv, transaction: async (fn) => { const r = await f.kv.transaction(fn); if (first) { first = false; throw new Error("answer lost"); } return r; } };
  assert.equal((await changeMap(kv, "approved", () => ({ set: { a: ap("p") } }), "p", "s")).state, "saved");
  const r = await readMap(f.kv, "approved"); assert.ok(r.ok && r.store.log.length === 1);
});
test("nothing to change is a saved no-op: no log line, no write", async () => {
  const f = fakeKv(); const r = await changeMap(f.kv, "approved", (d) => (Object.hasOwn(d, "a") ? { remove: ["a"] } : null), "p", "s");
  assert.equal(r.state, "saved"); assert.deepEqual(f.puts, []);
});
test("only the last 500 lines are kept, the cut is counted and said, and the record keeps every field", async () => {
  const { kv } = fakeKv(); for (let i = 0; i < KEEP_LINES + 20; i++) assert.equal((await changeMap(kv, "broken", () => ({ set: { [`s${i}`]: ap("p") } }), "p", "s", i + 1)).state, "saved");
  const r = await readMap(kv, "broken"); assert.ok(r.ok);
  assert.deepEqual([r.store.log.length, r.store.dropped, r.store.version, Object.keys(r.data).length], [500, 20, 520, 520]);
  assert.deepEqual(asOf(r.store, 5), { ok: false, why: "no such version" }); assert.ok(asOf(r.store, 30).ok);
  const stale = save(r.store, ch("late", 3, { z: 1 })); assert.ok(!stale.ok && stale.refused === "divergent_update" && stale.since.length === 500);
  assert.equal(trim(r.store), r.store);
  assert.match(await sprintHistory(kv, "s519"), /20 older lines dropped, the last 500 are kept/);
  assert.match(await sprintHistory(kv, "s1"), /Older lines were dropped/);
});
test("history: newest first, ten lines at most, odd names made safe, and three different answers", async () => {
  const { kv } = fakeKv();
  assert.match(await sprintHistory(kv, "s1"), /No history is on record yet/);
  assert.equal(await sprintHistory(kv, "  "), "Say which sprint: history of <sprint>.");
  for (let i = 0; i < 12; i++) await changeMap(kv, "approved", () => ({ set: { s1: ap(`p${i}`) } }), i === 11 ? "@everyone `x`\nbad" : `p${i}`, "s", 1_800_000_000_000 + i * 60_000);
  await changeMap(kv, "confirmed", () => ({ set: { other: ap("q") } }), "q", "s", 1_800_000_000_000);
  const h = await sprintHistory(kv, "s1"), lines = h.split("\n").filter((l) => l.startsWith("•"));
  assert.equal(lines.length, 10); assert.match(h, /2 older not shown/);
  assert.match(lines[0]!, /@​everyone x bad: .*by p10.*→ by p11/); assert.doesNotMatch(h, /`|@everyone/);
  assert.ok(lines[0]!.indexOf("2027-") > -1 && lines[1]!.includes("p10"));
  assert.match(await sprintHistory(kv, "nope"), /^Nothing found for nope/);
  const half = fakeKv({ "sprints:approved:log": (await readMap(kv, "approved") as { store: Store }).store, "sprints:broken": "garbage" });
  const mixed = await sprintHistory(half.kv, "s1"); assert.match(mixed, /Could not read the broken history, so this may be incomplete/); assert.match(mixed, /History of s1/);
  assert.match(await sprintHistory(half.kv, "nope"), /Could not read the broken history\. That is not the same as nothing found/); assert.doesNotMatch(await sprintHistory(half.kv, "nope"), /Nothing found/);
  assert.match(await sprintHistory(fakeKv({}, { getThrows: true }).kv, "s1"), /Could not read the approved, confirmed, broken history/);
  const removed = fakeKv(); await changeMap(removed.kv, "approved", () => ({ set: { a: ap("p") } }), "p", "s", 5); await changeMap(removed.kv, "approved", () => ({ remove: ["a"] }), "p", "s", 6);
  assert.match(await sprintHistory(removed.kv, "a"), /by p on .* → not there/);
});
test("a clock at the edge of a limit never breaks the save or the history", async () => {
  const { kv } = fakeKv();
  assert.equal((await changeMap(kv, "approved", () => ({ set: { a: ap("p") } }), "p", "s", NaN)).state, "not saved");
  assert.equal((await changeMap(kv, "approved", () => ({ set: { a: ap("p") } }), "p", "s", 8.64e15 + 1)).state, "saved");
  assert.equal((await changeMap(kv, "approved", () => ({ set: { b: ap("p") } }), "p", "s", 8.64e15)).state, "saved");
  assert.equal((await changeMap(kv, "approved", () => ({ set: { c: ap("p") } }), "p", "s", 0)).state, "saved");
  assert.match(await sprintHistory(kv, "a"), /unknown time/); assert.match(await sprintHistory(kv, "c"), /before the log/); assert.match(await sprintHistory(kv, "b"), /275760/);
});
test("names with odd characters are kept as they are in the record", async () => {
  const { kv } = fakeKv(), odd = ["__proto__", "constructor", "é \n 🚀", "a:b/c"];
  for (const id of odd) assert.equal((await changeMap(kv, "approved", () => ({ set: { [id]: ap("p") } }), "p", "s")).state, "saved");
  const r = await readMap(kv, "approved"); assert.ok(r.ok); assert.deepEqual(Object.keys(r.data).sort(), [...odd].sort());
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});
test("history of <sprint> is read from the words, and nothing else is taken for it", () => {
  assert.equal(historyCommand("history of 165", ""), "165"); assert.equal(historyCommand("[@LLD Agent](#member:x) History of `runway 165`?", "LLD Agent"), "165"); assert.equal(historyCommand("history of sprint 29c", ""), "29c"); assert.equal(historyCommand("history of H-21", ""), "H-21");
  for (const t of ["history of pumps", "history of the project", "history", "history of", "the history of x", "approve history of x", ""]) assert.equal(historyCommand(t, ""), null, t);
});
test("every map name is covered", () => assert.deepEqual([...SPRINT_MAPS], ["approved", "confirmed", "broken"]));
