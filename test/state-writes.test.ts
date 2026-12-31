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
