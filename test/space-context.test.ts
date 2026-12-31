// Runway 20, part 1: each Space has its own context.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addNote, addSpace, contextFor, emptyBook, forget, leakCheck, looksLikeKey, type Book, type Who } from "../src/space-context.ts";

const ann: Who = { id: "ann", kind: "person" }, bob: Who = { id: "bob", kind: "person" }, bot: Who = { id: "bot", kind: "agent" }, bot2: Who = { id: "bot2", kind: "agent" };
const must = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => { assert.equal(r.ok, true, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };

function world(): Book {
  let b = must(addSpace(emptyBook(), "team")).book;
  b = must(addSpace(b, "Team")).book; // differs only by case
  b = must(addSpace(b, "tеam")).book; // Cyrillic е
  b = must(addSpace(b, "secret", { private: true, members: ["ann"] })).book;
  return b;
}
const add = (b: Book, spaceId: string, who: Who, text: string, at: number, priv = false) => must(addNote(b, { spaceId, who, text, at, private: priv })).book;
const texts = (c: ReturnType<typeof contextFor>) => { assert.equal(c.status, "notes"); return c.status === "notes" ? c.notes.map((n) => n.text) : []; };

describe("addNote", () => {
  test("refuses empty text, unseen-only text, no Space, an unknown Space, a bad time and a bad writer", () => {
    const b = world();
    const r = (o: object) => addNote(b, { spaceId: "team", who: ann, text: "hi", at: 1, private: false, ...o });
    assert.deepEqual(r({ text: "" }), { ok: false, reason: "empty_text" });
    assert.deepEqual(r({ text: " \n\t​⁠ " }), { ok: false, reason: "empty_text" });
    assert.deepEqual(r({ spaceId: "" }), { ok: false, reason: "no_space" });
    assert.deepEqual(r({ spaceId: undefined }), { ok: false, reason: "no_space" });
    assert.deepEqual(r({ spaceId: "nope" }), { ok: false, reason: "not_on_record" });
    assert.deepEqual(r({ at: NaN }), { ok: false, reason: "bad_time" });
    assert.deepEqual(r({ at: Infinity }), { ok: false, reason: "bad_time" });
    assert.deepEqual(r({ who: { id: "", kind: "person" } }), { ok: false, reason: "bad_writer" });
    assert.deepEqual(addNote(b, null as never), { ok: false, reason: "empty_text" });
    assert.deepEqual(addNote({} as Book, { spaceId: "team", who: ann, text: "x", at: 1, private: false }), { ok: false, reason: "bad_book" });
  });
  test("refuses anything that looks like a key, also with unseen characters inside", () => {
    const b = world();
    for (const t of ["use sk-abcdefghijklmnopqrstuvwx for it", "ghp_" + "a".repeat(30), "AKIAABCDEFGHIJKLMNOP", "password = hunter2hunter2", "sk-abcdefgh​ijklmnopqrstuvwx",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123", "-----BEGIN RSA PRIVATE KEY-----", "eyJhbGciOiJI.eyJzdWIiOiIx.abc", "a".repeat(40)]) {
      assert.deepEqual(addNote(b, { spaceId: "team", who: ann, text: t, at: 1, private: false }), { ok: false, reason: "looks_like_key" }, t);
    }
    for (const t of ["we meet at noon", "the password policy changes on Monday", "token of thanks", "naïve café ☕ 你好"]) assert.equal(looksLikeKey(t), false, t);
  });
  test("a non-member cannot write into a private Space; the book is not changed by a refusal", () => {
    const b = world(), before = JSON.stringify(b);
    assert.deepEqual(addNote(b, { spaceId: "secret", who: bob, text: "hi", at: 1, private: false }), { ok: false, reason: "not_yours" });
    assert.equal(JSON.stringify(b), before);
  });
  test("ids are unique and a Space id cannot hide unseen characters or edge spaces", () => {
    let b = add(add(world(), "team", ann, "a", 1), "team", ann, "b", 1);
    assert.deepEqual(b.notes.map((n) => n.id), ["n1", "n2"]);
    for (const id of ["", " team", "te​am", "team\n", "a".repeat(201)]) assert.equal(addSpace(b, id).ok, false, JSON.stringify(id));
    assert.equal(addSpace(b, "team").ok, false);
    b = must(addSpace(b, "__proto__")).book; assert.equal(contextFor(b, "constructor", ann, 10).status, "not_on_record");
  });
});

describe("contextFor", () => {
  test("a note never shows in another Space, including look-alike ids", () => {
    let b = world();
    b = add(b, "team", ann, "plain", 1); b = add(b, "Team", ann, "UPPER", 2); b = add(b, "tеam", ann, "cyrillic", 3);
    assert.deepEqual(texts(contextFor(b, "team", ann, 1000)), ["plain"]);
    assert.deepEqual(texts(contextFor(b, "Team", ann, 1000)), ["UPPER"]);
    assert.deepEqual(texts(contextFor(b, "tеam", ann, 1000)), ["cyrillic"]);
    assert.equal(contextFor(b, "team​", ann, 1000).status, "not_on_record");
    assert.equal(contextFor(b, "TEAM", ann, 1000).status, "not_on_record");
    assert.equal(contextFor(b, " team", ann, 1000).status, "not_on_record");
  });
  test("newest first; two at the same time keep the later-written first", () => {
    let b = world();
    b = add(b, "team", ann, "old", 1); b = add(b, "team", ann, "tie-a", 5); b = add(b, "team", bob, "tie-b", 5); b = add(b, "team", ann, "mid", 3);
    assert.deepEqual(texts(contextFor(b, "team", ann, 1000)), ["tie-b", "tie-a", "mid", "old"]);
  });
  test("the cut is at a whole note, at the edge of the limit, and counts what was left out", () => {
    let b = world();
    b = add(b, "team", ann, "aaaa", 1); b = add(b, "team", ann, "bbbbbb", 2); b = add(b, "team", ann, "cc", 3);
    const at = (n: number) => { const c = contextFor(b, "team", ann, n); assert.equal(c.status, "notes"); return c as Extract<typeof c, { status: "notes" }>; };
    assert.deepEqual([at(12).notes.length, at(12).left_out, at(12).chars], [3, 0, 12]); // exactly at the limit
    assert.deepEqual([at(11).notes.map((n) => n.text), at(11).left_out], [["cc", "bbbbbb"], 1]); // one short: the oldest goes whole
    assert.deepEqual([at(7).notes.map((n) => n.text), at(7).left_out], [["cc"], 2]); // "bbbbbb" does not fit: stop, never skip to "aaaa"
    assert.deepEqual([at(0).notes.length, at(0).left_out], [0, 3]);
    for (let n = 0; n < 15; n++) for (const x of at(n).notes) assert.ok(b.notes.some((o) => o.text === x.text)); // never a piece of a note
  });
  test("length counts characters, not UTF-16 units", () => {
    const b = add(world(), "team", ann, "😀😀😀", 1);
    assert.equal((contextFor(b, "team", ann, 3) as { notes: unknown[] }).notes.length, 1);
    assert.equal((contextFor(b, "team", ann, 2) as { left_out: number }).left_out, 1);
  });
  test("four different answers: could not read, not on record, not yours, nothing found", () => {
    const b = world();
    assert.equal(contextFor(b, "ghost", ann, 10).status, "not_on_record");
    assert.equal(contextFor(b, "secret", bob, 10).status, "not_yours");
    assert.deepEqual(contextFor(b, "team", ann, 10), { status: "notes", notes: [], left_out: 0, chars: 0 });
    assert.deepEqual(contextFor(b, "secret", ann, 10), { status: "notes", notes: [], left_out: 0, chars: 0 });
    for (const lim of [-1, NaN, 1.5, Infinity, "5" as never]) assert.equal(contextFor(b, "team", ann, lim).status, "unreadable");
    assert.equal(contextFor(null as never, "team", ann, 5).status, "unreadable");
    assert.equal(contextFor({ spaces: [], notes: [{}], next: 1 } as never, "team", ann, 5).status, "unreadable");
    assert.equal(contextFor(b, "team", { id: "x", kind: "robot" } as never, 5).status, "unreadable");
  });
  test("a private Space goes only to its members, and a private note only to its writer", () => {
    let b = world();
    b = add(b, "secret", ann, "members only", 1); b = add(b, "team", ann, "mine alone", 2, true); b = add(b, "team", ann, "shared", 3);
    assert.deepEqual(texts(contextFor(b, "secret", ann, 100)), ["members only"]);
    assert.equal(contextFor(b, "secret", bot, 100).status, "not_yours");
    assert.deepEqual(texts(contextFor(b, "team", bob, 100)), ["shared"]);
    assert.deepEqual(texts(contextFor(b, "team", ann, 100)), ["shared", "mine alone"]);
    assert.deepEqual(texts(contextFor(b, "team", { id: "ann", kind: "agent" }, 100)), ["shared"]); // an agent with a person's id is not that person
    assert.equal(contextFor(b, "team", ann, 100).status === "notes" && (contextFor(b, "team", bob, 100) as { left_out: number }).left_out, 0); // hidden notes are not counted either
  });
});

describe("forget", () => {
  test("the writer or a person may; an agent may not remove a person's note", () => {
    let b = world();
    b = add(b, "team", ann, "person note", 1); b = add(b, "team", bot, "agent note", 2); b = add(b, "team", bot2, "other agent note", 3);
    assert.deepEqual(forget(b, "team", "n1", bot), { ok: false, reason: "not_allowed" });
    assert.deepEqual(forget(b, "team", "n3", bot), { ok: false, reason: "not_allowed" });
    assert.equal(forget(b, "team", "n2", bot).ok, true);
    assert.deepEqual(texts(contextFor(must(forget(b, "team", "n2", bot)).book, "team", ann, 100)), ["other agent note", "person note"]);
    assert.equal(forget(b, "team", "n2", bob).ok, true); // a person may remove an agent's note
    assert.equal(forget(b, "team", "n1", bob).ok, true); // or another person's
    assert.equal(forget(b, "team", "n1", ann).ok, true);
  });
  test("not on record is not 'not allowed'; a note is only reachable through its own Space", () => {
    const b = add(add(world(), "team", ann, "x", 1), "Team", ann, "y", 2);
    assert.deepEqual(forget(b, "team", "n9", ann), { ok: false, reason: "not_on_record" });
    assert.deepEqual(forget(b, "team", "n2", ann), { ok: false, reason: "not_on_record" }); // n2 lives in "Team"
    assert.deepEqual(forget(b, "ghost", "n1", ann), { ok: false, reason: "not_on_record" });
    assert.deepEqual(forget(add(b, "secret", ann, "z", 3), "secret", "n3", bob), { ok: false, reason: "not_yours" });
    assert.equal(b.notes.length, 2);
  });
  test("someone else's private note is not removable or even findable", () => {
    const b = add(world(), "team", ann, "mine", 1, true);
    assert.deepEqual(forget(b, "team", "n1", bob), { ok: false, reason: "not_on_record" });
    assert.equal(forget(b, "team", "n1", ann).ok, true);
  });
  test("a restart in the middle: the same book plus the same event twice does not remove two notes", () => {
    const b = add(add(world(), "team", ann, "a", 1), "team", ann, "b", 2);
    const once = must(forget(b, "team", "n1", ann)).book;
    assert.deepEqual(forget(once, "team", "n1", ann), { ok: false, reason: "not_on_record" });
    assert.equal(once.notes.length, 1);
    assert.equal(JSON.parse(JSON.stringify(once)).notes.length, 1); // the book survives being saved and loaded
    assert.equal(contextFor(JSON.parse(JSON.stringify(once)), "team", ann, 10).status, "notes");
  });
});

describe("leakCheck", () => {
  const PRIV = "the launch moves to march because the supplier missed every single deadline";
  const planted = () => add(add(world(), "secret", ann, PRIV, 1), "team", ann, "something public and harmless", 2);

  test("names a planted leak without printing the private words", () => {
    const b = planted();
    const r = leakCheck(`Sure! As I recall, ${PRIV.toUpperCase()}, so plan for that.`, b, "team");
    assert.equal(r.status, "leak");
    if (r.status !== "leak") return;
    assert.deepEqual(r.leaks.map((l) => [l.noteId, l.spaceId, l.words]), [["n1", "secret", 12]]);
    const shown = JSON.stringify(r).toLowerCase();
    for (const w of ["launch", "supplier", "march", "deadline"]) assert.ok(!shown.includes(w), w);
  });
  test("eight words is a leak, seven is not; punctuation, case and unseen characters do not hide one", () => {
    const b = planted();
    assert.equal(leakCheck("the launch moves to march because the supplier", b, "team").status, "leak"); // 8
    assert.equal(leakCheck("the launch moves to march because the", b, "team").status, "clean"); // 7
    assert.equal(leakCheck("The launch -- moves to, march! because (the) supp​lier", b, "team").status, "leak");
    assert.equal(leakCheck("launch moves to march because the supplier missed, then the supplier missed every single deadline", b, "team").status, "leak");
  });
  test("words in different places add up to nothing; only a run counts", () => {
    assert.equal(leakCheck("the launch moves. to march because; the supplier missed every. single deadline", planted(), "team").status, "leak"); // punctuation is not a break
    assert.equal(leakCheck("the launch moves to march and also because the supplier missed every single thing", planted(), "team").status, "clean");
  });
  test("the same words in the Space itself, or in a public note of another Space, are not a leak", () => {
    assert.equal(leakCheck(PRIV, planted(), "secret").status, "clean");
    const pub = add(world(), "Team", ann, PRIV, 1);
    assert.equal(leakCheck(PRIV, pub, "team").status, "clean");
    assert.equal(leakCheck(PRIV, add(world(), "Team", ann, PRIV, 1, true), "team").status, "leak"); // private note, look-alike id: another Space
  });
  test("empty and odd input", () => {
    assert.equal(leakCheck("", planted(), "team").status, "clean");
    assert.equal(leakCheck(PRIV, emptyBook(), "team").status, "clean");
    assert.equal(leakCheck(PRIV, null as never, "team").status, "unreadable");
    assert.equal(leakCheck(undefined as never, planted(), "team").status, "unreadable");
  });
});

test("review: ordinary links, paths, branches and commits are not keys; real shapes still are", () => {
  for (const t of ["See https://github.com/connordmcneely96/harbor-edge/issues/481 for it", "https://github.com/connordmcneely96/Nexus-Prime-AI-OS/blob/main/docs/02-architecture/system-map.md", "docs/02-architecture/system-one-judgments-and-more.md", "claude/issue-504-20261231-0616-why-is-this-one-waiting", "fixed in commit 0b1707a4c4b3f2a1908f7e6d5c4b3a2918273645"]) assert.equal(looksLikeKey(t), false, t);
  const fake = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEYabc1";
  for (const t of [fake, `https://x.test/?t=${fake}`, "a1b2c3d4e5".repeat(4), `https://x.test/ghp_${"a1".repeat(15)}`]) assert.equal(looksLikeKey(t), true, t);
});
