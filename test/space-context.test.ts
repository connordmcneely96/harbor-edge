// Each Space has its own context (runway 20, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addNote, addSpace, contextFor, forget, leakCheck, looksLikeKey, newBook, type Book, type Who } from "../src/space-context.ts";

const ann: Who = { id: "ann", kind: "person" };
const bob: Who = { id: "bob", kind: "person" };
const bot: Who = { id: "bot", kind: "agent" };
const T = 1_700_000_000_000;

function world(): Book {
  let b = newBook();
  for (const s of [
    { id: "team", private: false },
    { id: "Team", private: false },
    { id: "team​", private: false, bad: true },
    { id: "secret", private: true, members: ["ann", "bot"] },
  ]) {
    const r = addSpace(b, s);
    if (r.ok) b = r.book;
    else assert.ok((s as { bad?: boolean }).bad, "only the unseen-character id is refused");
  }
  return b;
}
const add = (b: Book, spaceId: string, who: Who, text: string, at: number, priv = false) => {
  const r = addNote(b, { spaceId, who, text, at, private: priv });
  assert.ok(r.ok, JSON.stringify(r));
  return r.book;
};
const texts = (r: ReturnType<typeof contextFor>) => (r.status === "ok" ? r.notes.map((n) => n.text) : [r.status]);

describe("addNote", () => {
  test("refuses empty text, unseen-only text, no Space, unknown Space, bad time, keys", () => {
    const b = world();
    const bad = (o: object) => addNote(b, { spaceId: "team", who: ann, text: "hi", at: T, private: false, ...o });
    for (const o of [{ text: "" }, { text: "  \n\t" }, { text: "​ㅤ  " }, { spaceId: "" }, { at: NaN }, { at: -1 }, { private: undefined }, { who: null }]) {
      const r = bad(o);
      assert.equal(r.ok, false, JSON.stringify(o));
      assert.equal((r as { status: string }).status, "unreadable");
    }
    assert.equal((bad({ spaceId: "nowhere" }) as { status: string }).status, "not_on_record");
    assert.equal((bad({ spaceId: "secret", who: bob }) as { status: string }).status, "not_yours");
  });
  test("refuses anything that looks like a key, also with hidden characters inside", () => {
    const b = world();
    for (const t of ["token: abcdef123456", "ghp_abcdefghijklmnop1234", "gh​p_abcdefghijklmnop1234", "sk-abcdefghijkl", "Bearer abcdefghijklmnopqrstuv", "-----BEGIN PRIVATE KEY-----", "x".repeat(10) + " " + "A1b2".repeat(12)]) {
      assert.equal(addNote(b, { spaceId: "team", who: ann, text: t, at: T, private: false }).ok, false, t);
    }
    assert.equal(looksLikeKey("we met at the harbor on Tuesday"), false);
  });
  test("two notes at the same instant both stay, with their own ids; the old book is untouched", () => {
    const b0 = world();
    let b = add(b0, "team", ann, "one", T);
    b = add(b, "team", bob, "two", T);
    assert.equal(b0.notes.length, 0);
    assert.deepEqual(new Set(b.notes.map((n) => n.id)).size, 2);
    assert.deepEqual(texts(contextFor(b, "team", ann, 100)), ["two", "one"]);
  });
  test("a restart in the middle: the book survives JSON and keeps counting", () => {
    let b = add(world(), "team", ann, "before", T);
    b = JSON.parse(JSON.stringify(b)) as Book;
    b = add(b, "team", ann, "after", T);
    assert.equal(new Set(b.notes.map((n) => n.id)).size, 2);
  });
});

describe("contextFor", () => {
  test("a note from another Space is never in it, also for look-alike ids", () => {
    let b = world();
    b = add(b, "team", ann, "lower", T);
    b = add(b, "Team", ann, "upper", T + 1);
    assert.deepEqual(texts(contextFor(b, "team", ann, 1000)), ["lower"]);
    assert.deepEqual(texts(contextFor(b, "Team", ann, 1000)), ["upper"]);
    for (const id of ["team​", " team", "team ", "tеam"]) assert.equal(contextFor(b, id, ann, 1000).status, "not_on_record", JSON.stringify(id));
  });
  test("a private Space goes only to its members; not yours is not no notes", () => {
    let b = add(world(), "secret", ann, "plan", T);
    assert.deepEqual(texts(contextFor(b, "secret", bot, 100)), ["plan"]);
    assert.equal(contextFor(b, "secret", bob, 100).status, "not_yours");
    assert.equal(contextFor(b, "secret", { id: "bob", kind: "agent" }, 100).status, "not_yours");
    const empty = contextFor(world(), "team", ann, 100);
    assert.equal(empty.status, "ok");
    assert.equal(contextFor(world(), "nowhere", ann, 100).status, "not_on_record");
    assert.equal(contextFor(b, "secret", ann, 1.5).status, "unreadable");
    assert.equal(contextFor(b, "secret", ann, -1).status, "unreadable");
    assert.equal(contextFor(b, "secret", ann, NaN).status, "unreadable");
    b = add(b, "team", ann, "mine only", T, true);
    assert.deepEqual(texts(contextFor(b, "team", bob, 100)), []);
    assert.deepEqual(texts(contextFor(b, "team", ann, 100)), ["mine only"]);
  });
  test("newest first; the cut never splits a note; the edge of the limit is exact", () => {
    let b = world();
    b = add(b, "team", ann, "aaaa", T);
    b = add(b, "team", ann, "bbbbbb", T + 1);
    b = add(b, "team", ann, "cc", T + 2);
    const at = (n: number) => contextFor(b, "team", ann, n);
    const r8 = at(8);
    assert.deepEqual(texts(r8), ["cc", "bbbbbb"]);
    assert.equal(r8.status === "ok" && r8.leftOut, 1);
    assert.deepEqual(texts(at(7)), ["cc"]); // 1 short of fitting bbbbbb
    assert.deepEqual(texts(at(12)), ["cc", "bbbbbb", "aaaa"]);
    assert.deepEqual(texts(at(11)), ["cc", "bbbbbb"]);
    const r0 = at(0);
    assert.deepEqual([texts(r0), r0.status === "ok" && r0.leftOut], [[], 3]);
  });
  test("a long note newest does not let an older short one jump the queue", () => {
    let b = add(world(), "team", ann, "x", T);
    b = add(b, "team", ann, "yyyyyyyyyy", T + 1);
    assert.deepEqual(texts(contextFor(b, "team", ann, 5)), []);
  });
  test("emoji count as one character", () => {
    const b = add(world(), "team", ann, "😀😀😀", T);
    assert.deepEqual(texts(contextFor(b, "team", ann, 3)), ["😀😀😀"]);
  });
  test("odd names do not touch other fields (proto-like ids)", () => {
    let b = newBook();
    for (const id of ["__proto__", "constructor", "a/b", "名前"]) {
      const s = addSpace(b, { id, private: false });
      assert.ok(s.ok);
      if (s.ok) b = s.book;
      b = add(b, id, ann, "note in " + id, T);
    }
    assert.deepEqual(texts(contextFor(b, "__proto__", ann, 100)), ["note in __proto__"]);
    assert.deepEqual(texts(contextFor(b, "名前", ann, 100)), ["note in 名前"]);
  });
  test("a book that cannot be read is unreadable, never empty", () => {
    for (const bad of [null, undefined, {}, { spaces: [], notes: [], next: 0 }] as unknown as Book[]) assert.equal(contextFor(bad, "team", ann, 10).status, "unreadable");
  });
});

describe("forget", () => {
  test("the writer or a person may; an agent may not remove a person's note", () => {
    let b = add(world(), "team", ann, "mine", T);
    b = add(b, "team", bot, "botnote", T + 1);
    const id = (t: string) => b.notes.find((n) => n.text === t)!.id;
    assert.equal(forget(b, "team", id("mine"), bot).status, "not_yours");
    assert.equal(forget(b, "team", id("mine"), { id: "ann", kind: "agent" }).status, "not_yours");
    assert.equal(forget(b, "team", id("botnote"), bot).status, "removed");
    assert.equal(forget(b, "team", id("botnote"), bob).status, "removed");
    const r = forget(b, "team", id("mine"), ann);
    assert.equal(r.status, "removed");
    assert.equal(r.status === "removed" && r.book.notes.length, 1);
    assert.equal(b.notes.length, 2);
  });
  test("a note id from another Space is not on record; a stranger to a private Space is not yours", () => {
    const b = add(add(world(), "team", ann, "t", T), "Team", ann, "u", T);
    assert.equal(forget(b, "Team", b.notes[0].id, ann).status, "not_on_record");
    assert.equal(forget(b, "team", "n99", ann).status, "not_on_record");
    const c = add(world(), "secret", ann, "s", T);
    assert.equal(forget(c, "secret", c.notes[0].id, bob).status, "not_yours");
  });
});

describe("leakCheck", () => {
  const PRIV = "the launch moves to march because the supplier missed two deliveries";
  test("a planted leak is named without printing the private words", () => {
    const b = add(add(world(), "secret", ann, PRIV, T), "team", ann, "hello", T);
    const r = leakCheck("Sure! As I recall, The launch moves to MARCH, because the supplier missed two deliveries. Anyway.", b, "team");
    assert.equal(r.status, "ok");
    const leaks = r.status === "ok" ? r.leaks : [];
    assert.equal(leaks.length, 1);
    assert.equal(leaks[0].spaceId, "secret");
    assert.ok(leaks[0].words >= 11);
    assert.ok(!JSON.stringify(r).includes("supplier"));
  });
  test("seven words is not a leak; eight is; the same Space is not another Space", () => {
    const b = add(world(), "secret", ann, "one two three four five six seven eight nine", T);
    const n = (s: string, id = "team") => { const r = leakCheck(s, b, id); return r.status === "ok" ? r.leaks.length : -1; };
    assert.equal(n("one two three four five six seven"), 0);
    assert.equal(n("one two three four five six seven eight"), 1);
    assert.equal(n("one two three four five six seven eight", "secret"), 0);
    assert.equal(n("one two three four five six seven eight", "nowhere"), -1);
  });
  test("a public note of another Space is not private; a private note in a public Space is", () => {
    let b = add(world(), "Team", ann, "alpha beta gamma delta epsilon zeta eta theta", T);
    assert.equal((leakCheck("alpha beta gamma delta epsilon zeta eta theta", b, "team") as { leaks: unknown[] }).leaks.length, 0);
    b = add(b, "Team", ann, "iota kappa lambda mu nu xi omicron pi", T, true);
    assert.equal((leakCheck("iota kappa lambda mu nu xi omicron pi", b, "team") as { leaks: unknown[] }).leaks.length, 1);
  });
  test("empty and unreadable input", () => {
    const b = world();
    assert.deepEqual(leakCheck("", b, "team"), { status: "ok", leaks: [] });
    assert.equal(leakCheck(undefined as unknown as string, b, "team").status, "unreadable");
  });
});
