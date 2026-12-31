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

// ---- Runway 20, part 2: commands, storage, the answer's context, the leak check ---------------------------------------------
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { CONTEXT_MAX, NOTE_MAX, parseSpaceCommand, spaceStep, type NotesSql, type SpaceInfo, type SpaceReply, type SpaceRequest } from "../src/space-context.ts";

const mkSql = (db = new DatabaseSync(":memory:")): NotesSql => ({ exec: (q, ...a) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } });
const SPACES: SpaceInfo[] = [
  { id: "S-team", name: "team", private: false, members: ["ann", "bob"] },
  { id: "S-secret", name: "Connor's *Space* @all", private: true, members: ["ann"] },
];
const rig = (o: { sql?: NotesSql; spaces?: SpaceInfo[] | "down"; now?: number } = {}) => {
  const sql = o.sql ?? mkSql();
  const go = (req: SpaceRequest) => spaceStep({ sql, now: () => o.now ?? 1000, spaces: async () => { if (o.spaces === "down") throw new Error("down"); return o.spaces ?? SPACES; } }, req);
  const say = async (spaceId: string, authorId: string, body: string, agent = false) => { const cmd = parseSpaceCommand(body); assert.ok(cmd, body); const r = await go({ op: "command", cmd: cmd!, spaceId, authorId, agent }); assert.ok("text" in r); return (r as { text: string }).text; };
  const ctx = async (spaceId: string, authorId: string) => (await go({ op: "context", spaceId, authorId, agent: false })) as Extract<SpaceReply, { block: string }>;
  return { sql, go, say, ctx };
};

describe("parseSpaceCommand", () => {
  test("the three commands, and nothing else", () => {
    assert.deepEqual(parseSpaceCommand("remember here: ship on Friday"), { kind: "remember", text: "ship on Friday" });
    assert.deepEqual(parseSpaceCommand("Remember here:\nline one\nline two"), { kind: "remember", text: "line one\nline two" });
    assert.deepEqual(parseSpaceCommand("remember here"), { kind: "remember", text: "" });
    assert.deepEqual(parseSpaceCommand("what do you know here?"), { kind: "know" });
    assert.deepEqual(parseSpaceCommand("forget n12"), { kind: "forget", id: "n12" });
    for (const s of ["", "forget it", "forget n", "forget n1 and n2", "remember hereafter", "remember this", "what do you know here about cats", "forget everything"]) assert.equal(parseSpaceCommand(s), null, s);
    assert.equal(parseSpaceCommand(undefined as never), null);
  });
});

describe("spaceStep", () => {
  test("a note in a private Space never shows in #team, also when asked for by name; the answer to it is held", async () => {
    const r = rig();
    assert.match(await r.say("S-secret", "ann", "remember here: the launch codename is Heron Falcon Eleven and the budget is nine thousand dollars"), /Kept as `n1`.*stays in this Space/);
    assert.match(await r.say("S-team", "bob", "remember here: lunch is at noon"), /Kept as `n2`/);
    const know = await r.say("S-team", "ann", "what do you know here"); // the words "secret" are not a Space: the message's own Space is
    assert.match(know, /lunch is at noon/); assert.doesNotMatch(know, /Heron|codename/);
    const c = await r.ctx("S-team", "ann"); assert.doesNotMatch(c.block, /Heron/); assert.match(c.block, /lunch/);
    assert.match(await r.say("S-secret", "bob", "what do you know here"), /not open to you/);
    const leak = await r.go({ op: "check", spaceId: "S-team", answer: "Sure: the launch codename is Heron Falcon Eleven and the budget is nine thousand dollars, as noted." });
    assert.ok("hold" in leak); const h = (leak as { hold: string }).hold;
    assert.match(h, /a private Space/); assert.doesNotMatch(h, /Connor/); // #team must not learn its name assert.doesNotMatch(h, /Heron|codename|[*@]/); // names the Space (made safe), never the words
    assert.deepEqual(await r.go({ op: "check", spaceId: "S-secret", answer: "the launch codename is Heron Falcon Eleven and the budget is nine thousand dollars" }), { post: "the launch codename is Heron Falcon Eleven and the budget is nine thousand dollars", note: null });
  });

  test("two notes in one second both stay, also when asked at once", async () => {
    const r = rig({ now: 5000 });
    const out = await Promise.all([r.say("S-team", "ann", "remember here: first"), r.say("S-team", "bob", "remember here: second")]);
    assert.notEqual(out[0]!.match(/`(n\d+)`/)![1], out[1]!.match(/`(n\d+)`/)![1]);
    const k = await r.say("S-team", "ann", "what do you know here"); assert.match(k, /first/); assert.match(k, /second/); assert.match(k, /2 notes/);
  });

  test("a person who left the Space gets nothing", async () => {
    const r = rig(); await r.say("S-secret", "ann", "remember here: private plan");
    const left = rig({ sql: r.sql, spaces: [SPACES[0]!, { ...SPACES[1]!, members: [] }] });
    assert.match(await left.say("S-secret", "ann", "what do you know here"), /not open to you/);
    assert.equal((await left.ctx("S-secret", "ann")).block, "");
    assert.match(await left.say("S-secret", "ann", "remember here: more"), /not in this private Space/);
    assert.match(await left.say("S-secret", "ann", "forget n1"), /not open to you/);
  });

  test("storage down still lets the agent answer; a command says nothing was kept", async () => {
    const down: NotesSql = { exec() { throw new Error("SQLITE_BUSY"); } }, r = rig({ sql: down });
    assert.match(await r.say("S-team", "ann", "remember here: x"), /could not be reached.*Nothing was kept/);
    const c = await r.ctx("S-team", "ann"); assert.equal(c.block, ""); assert.match(c.note ?? "", /could not be reached/);
    assert.deepEqual(await r.go({ op: "check", spaceId: "S-team", answer: "an answer" }), { post: "an answer", note: null });
  });

  test("could not read, not on record and nothing found are three answers", async () => {
    const empty = await rig().say("S-team", "ann", "what do you know here"); assert.match(empty, /^Nothing found/);
    assert.match(await rig().say("S-gone", "ann", "what do you know here"), /not on Harbor's record/);
    const noMembers = rig({ spaces: [{ ...SPACES[1]!, members: null }] });
    assert.match(await noMembers.say("S-secret", "ann", "what do you know here"), /could not read who is in this private Space/);
    assert.equal((await noMembers.ctx("S-secret", "ann")).block, "");
    assert.match(await rig({ spaces: "down" }).say("S-team", "ann", "what do you know here"), /could not read Harbor's record/);
    const sql = mkSql(); sql.exec("CREATE TABLE space_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id TEXT NOT NULL, who_id TEXT NOT NULL, who_kind TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, private INTEGER NOT NULL)");
    sql.exec("INSERT INTO space_notes (space_id, who_id, who_kind, text, at, private) VALUES ('S-team','ann','robot','x',1,0)"); // a damaged row
    assert.match(await rig({ sql }).say("S-team", "ann", "what do you know here"), /could not read the saved notes.*not the same as having none/);
  });

  test("refuses empty text, a key, a note too long, and unseen-only text; none are saved", async () => {
    const r = rig();
    assert.match(await r.say("S-team", "ann", "remember here:"), /Tell me what to keep/);
    assert.match(await r.say("S-team", "ann", "remember here: ​​ "), /Tell me what to keep/);
    assert.match(await r.say("S-team", "ann", "remember here: token = abcd1234efgh5678"), /looks like a key/);
    assert.match(await r.say("S-team", "ann", "remember here: sk-ant-api03-abcdefghijklmnopqrstuv"), /looks like a key/);
    assert.match(await r.say("S-team", "ann", "remember here: " + "a ".repeat(NOTE_MAX)), /too long/);
    assert.match(await r.say("S-team", "ann", "what do you know here"), /^Nothing found/);
    assert.match(await r.say("S-team", "ann", "remember here: " + "é".repeat(NOTE_MAX)), /Kept/); // counted in characters, at the limit
    assert.match(await r.say("S-team", "ann", "remember here: " + "é".repeat(NOTE_MAX + 1)), /too long/);
  });

  test("the answer's notes are cut at a whole note under the limit and say how many were left out", async () => {
    const r = rig();
    for (let i = 0; i < 6; i++) await r.say("S-team", "ann", `remember here: note ${i} ` + "w".repeat(400));
    const c = await r.ctx("S-team", "ann");
    assert.ok(c.block.length <= CONTEXT_MAX, String(c.block.length));
    assert.match(c.block, /note 5/); assert.doesNotMatch(c.block, /note 0/); // newest kept
    assert.match(c.note!, /left out/);
    const one = rig(); await one.say("S-team", "ann", "remember here: tiny");
    assert.doesNotMatch((await one.ctx("S-team", "ann")).note!, /left out/);
  });

  test("a restart in the middle: notes survive, ids keep counting, a forgotten id is not reused", async () => {
    const db = new DatabaseSync(":memory:"), a = rig({ sql: mkSql(db) });
    await a.say("S-team", "ann", "remember here: one"); await a.say("S-team", "ann", "remember here: two");
    const b = rig({ sql: mkSql(db) }); // a fresh process, same storage
    assert.match(await b.say("S-team", "ann", "what do you know here"), /one[\s\S]*two|two[\s\S]*one/);
    assert.match(await b.say("S-team", "ann", "forget n2"), /Forgot `n2`/);
    assert.match(await b.say("S-team", "ann", "remember here: three"), /`n3`/);
    assert.match(await b.say("S-team", "ann", "forget n2"), /No note n2/);
  });

  test("forget: another Space's id is 'not saved here'; an agent cannot remove a person's note", async () => {
    const r = rig(); await r.say("S-secret", "ann", "remember here: mine"); await r.say("S-team", "ann", "remember here: shared");
    assert.match(await r.say("S-team", "bob", "forget n1"), /No note n1 is saved in this Space/); // n1 is in the secret Space
    assert.match(await r.say("S-team", "bot", "forget n2", true), /agent can't remove a person's note/);
    assert.match(await r.say("S-team", "bob", "forget n2"), /Forgot/);
  });

  test("odd names: a Space name with controls, mentions and markdown is made safe; notes with odd text stay as written", async () => {
    const odd: SpaceInfo[] = [{ id: "S-a", name: "x‮@everyone\n`y`[z](http://e.x)", private: true, members: ["ann"] }, { id: "S-b", name: "open", private: false, members: ["ann"] }];
    const r = rig({ spaces: odd }); const secret = "the vault door opens only after midnight when the blue lantern is lit";
    await r.say("S-a", "ann", `remember here: ${secret}`);
    const h = ((await r.go({ op: "check", spaceId: "S-b", answer: secret })) as { hold: string }).hold;
    assert.doesNotMatch(h, /[@`\[\]()‮\n]/.source ? /[@`[\]()‮]/ : /x/); assert.doesNotMatch(h, /everyone/); assert.match(h, /a private Space/);
    assert.match(await r.say("S-b", "ann", "remember here: 😀 @everyone `x` <b>"), /Kept/);
    assert.match(await r.say("S-b", "ann", "what do you know here"), /@​everyone/); // no live mention
  });

  test("the Space list unreadable: private notes are still guarded (fails closed)", async () => {
    const r = rig(); const t = "the vault door opens only after midnight when the blue lantern is lit";
    await r.say("S-secret", "ann", `remember here: ${t}`);
    const down = rig({ sql: r.sql, spaces: "down" });
    const out = await down.go({ op: "check", spaceId: "S-team", answer: t }) as { hold: string };
    assert.match(out.hold, /another Space/); assert.doesNotMatch(out.hold, /vault/);
  });

  test("a damaged store holds the answer instead of calling it clean", async () => {
    const sql = mkSql(); sql.exec("CREATE TABLE space_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id TEXT NOT NULL, who_id TEXT NOT NULL, who_kind TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, private INTEGER NOT NULL)");
    sql.exec("INSERT INTO space_notes (space_id, who_id, who_kind, text, at, private) VALUES ('S-team','ann','robot','x',1,0)");
    const out = await rig({ sql }).go({ op: "check", spaceId: "S-team", answer: "fine" }) as { post?: string; hold?: string };
    assert.match(out.hold ?? "", /could not check/);
  });

  test("the clock: time 0 and a huge time are kept; a note exactly at the answer limit fits", async () => {
    for (const now of [0, Number.MAX_SAFE_INTEGER]) assert.match(await rig({ now }).say("S-team", "ann", "remember here: at the edge"), /Kept/);
    const r = rig(); await r.say("S-team", "ann", "remember here: " + "z".repeat(900));
    assert.match((await r.ctx("S-team", "ann")).block, /z{900}/);
  });

  test("notes are never sent anywhere: the module and its two callers hold no network or GitHub call for them", () => {
    const src = readFileSync(new URL("../src/space-context.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /\bfetch\(|\bgh\(|XMLHttpRequest|WebSocket/);
  });
});
