// Draft pairs: what a person changes in a draft becomes a test case (runway 206, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { asCase, changes, lessons, pair, LESSON_MIN, type Pair } from "../src/draft-pairs.ts";

const meta = (o: Record<string, unknown> = {}) => ({ kind: "reply", drafter: "agent", approver: "connor", at: 1_700_000_000_000, origin: "team-space", ...o });
const mk = (draft: string, final: string, o: Record<string, unknown> = {}): Pair => {
  const r = pair(draft, final, meta(o));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.pair;
};
const refused = (draft: unknown, final: unknown, m: unknown, re: RegExp) => {
  const r = pair(draft, final, m);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, re);
};

describe("pair", () => {
  test("a self-approved draft is refused, even with odd spelling", () => {
    refused("a", "b", meta({ approver: "agent" }), /own draft/);
    refused("a", "b", meta({ drafter: "Zoë", approver: " @ZOË​ " }), /own draft/);
    refused("a", "b", meta({ drafter: "ＡＧＥＮＴ", approver: "agent" }), /own draft/);
  });
  test("no approver is refused", () => {
    for (const approver of ["", "  ", "none", "N/A", undefined, null, 5]) refused("a", "b", meta({ approver }), /approver/);
  });
  test("private Space, direct message, unknown or missing origin is refused", () => {
    refused("a", "b", meta({ origin: "private-space" }), /private/);
    refused("a", "b", meta({ origin: "dm" }), /private/);
    refused("a", "b", meta({ origin: undefined }), /not on record/);
  });
  test("anything that looks like a key is refused, in any field", () => {
    const k = "ghp_abcdefghijklmnop1234";
    refused(`token ${k}`, "b", meta(), /key/);
    refused("a", `use ${k}`, meta(), /key/);
    refused("a", "b", meta({ input: "password: hunter2hunter2" }), /key/);
    refused("a", "b", meta({ drafter: k }), /key/);
  });
  test("empty or unreadable input is refused, not turned into a pair", () => {
    refused("", "b", meta(), /empty/);
    refused("a", "   ​", meta(), /empty/);
    refused(undefined, "b", meta(), /could not read/);
    refused("a", "b", undefined, /not on record/);
    refused("a", "b", meta({ kind: "" }), /kind/);
  });
  test("the clock: 0, NaN, Infinity and negatives are refused; 1 is fine", () => {
    for (const at of [0, -1, NaN, Infinity, "1", 8.64e15 + 1]) refused("a", "b", meta({ at }), /when/);
    assert.ok(pair("a", "b", meta({ at: 1 })).ok);
  });
  test("a limit: exactly the word limit passes, one over is refused (not cut)", () => {
    const w = (n: number) => Array.from({ length: n }, () => "ab").join(" ");
    assert.ok(pair(w(3000), "x", meta()).ok);
    refused(w(3001), "x", meta(), /too long/);
  });
  test("same content gives the same id; a given id is kept", () => {
    assert.equal(mk("a b", "a c").id, mk("a b", "a c").id);
    assert.notEqual(mk("a b", "a c").id, mk("a b", "a d").id);
    assert.equal(mk("a b", "a c", { id: " x1 " }).id, "x1");
  });
});

describe("changes", () => {
  test("an unchanged draft has 100% kept and nothing changed", () => {
    const c = changes(mk("Send it to Maria at https://a.com by 5.", "Send it to Maria at https://a.com by 5."))!;
    assert.equal(c.keptPct, 100);
    assert.equal(c.unchanged, true);
    assert.deepEqual([c.wordsCut, c.wordsAdded, c.numbers, c.names, c.links], [[], [], [], [], []]);
  });
  test("a changed number is listed even when one digit moved", () => {
    const c = changes(mk("The fee is $1250 a month.", "The fee is $1251 a month."))!;
    assert.deepEqual(c.numbers, [{ from: "1250", to: "1251" }]);
    assert.ok(c.keptPct! < 100);
  });
  test("1,250 and 1250 are the same number; an added or removed number is one-sided", () => {
    assert.deepEqual(changes(mk("Pay 1,250 now", "Pay 1250 today"))!.numbers, []);
    assert.deepEqual(changes(mk("Pay 5 now", "Pay now"))!.numbers, [{ from: "5", to: null }]);
    assert.deepEqual(changes(mk("Pay now", "Pay 7 now"))!.numbers, [{ from: null, to: "7" }]);
  });
  test("names and links are listed one by one", () => {
    const c = changes(mk("Ask Maria Lopez, see https://Example.com/a.", "Ask María López, see https://example.com/b."))!;
    assert.deepEqual(c.names, [{ from: "Maria Lopez", to: "María López" }]);
    assert.deepEqual(c.links, [{ from: "https://example.com/a", to: "https://example.com/b" }]);
  });
  test("a sentence-starting word is not a name; a handle is", () => {
    assert.deepEqual(changes(mk("Thanks @sam", "Thanks @alex"))!.names, [{ from: "@sam", to: "@alex" }]);
    assert.deepEqual(changes(mk("Great news.", "Good news."))!.names, []);
  });
  test("words cut and added; kept is the share of draft words that survive", () => {
    const c = changes(mk("we are very happy to help", "we are happy to assist"))!;
    assert.deepEqual(c.wordsCut, ["very", "help"]);
    assert.deepEqual(c.wordsAdded, ["assist"]);
    assert.equal(c.keptPct, 66.6);
  });
  test("a total rewrite keeps 0, not null; a draft with no words is null, not 0", () => {
    assert.equal(changes(mk("alpha beta", "gamma delta"))!.keptPct, 0);
    assert.equal(changes(mk("!!!", "hello"))!.keptPct, null);
  });
  test("something that is not a pair is null (could not read), not an empty change", () => {
    assert.equal(changes({} as Pair), null);
    assert.equal(changes(null as unknown as Pair), null);
    assert.equal(changes({ ...mk("a", "b"), approver: "agent" }), null);
  });
});

describe("lessons", () => {
  const swapTo = (i: number, o: Record<string, unknown> = {}) => mk(`note ${i} we utilize it`, `note ${i} we use it`, o);
  test("the same edit in two pairs is not a lesson; in three it is", () => {
    assert.equal(LESSON_MIN, 3);
    const two = lessons([swapTo(1), swapTo(2)]);
    assert.equal(two.read, 2);
    assert.deepEqual(two.lessons.filter((l) => l.from === "utilize"), []);
    const three = lessons([swapTo(1), swapTo(2), swapTo(3)]);
    const l = three.lessons.find((x) => x.from === "utilize")!;
    assert.equal(l.to, "use");
    assert.equal(l.count, 3);
    assert.equal(l.pairs.length, 3);
  });
  test("the same pair three times is one pair; different kinds do not add up", () => {
    const p = swapTo(1);
    assert.equal(lessons([p, p, p]).lessons.length, 0);
    assert.equal(lessons([p, swapTo(2), swapTo(3, { kind: "summary" })]).lessons.length, 0);
  });
  test("nothing, not a list, and unreadable entries are told apart", () => {
    assert.deepEqual(lessons([]), { read: 0, skipped: 0, lessons: [] });
    assert.deepEqual(lessons("x"), { read: 0, skipped: 0, lessons: [] });
    const r = lessons([swapTo(1), { nope: true }, null]);
    assert.equal(r.read, 1);
    assert.equal(r.skipped, 2);
  });
  test("order is stable whatever order the pairs arrive in", () => {
    const ps = [swapTo(1), swapTo(2), swapTo(3)];
    assert.deepEqual(lessons(ps).lessons.map((l) => l.from), lessons([...ps].reverse()).lessons.map((l) => l.from));
  });
});

describe("asCase", () => {
  test("input, approved text and draft", () => {
    const c = asCase(mk("draft text", "final text", { input: "the question" }))!;
    assert.equal(c.input, "the question");
    assert.equal(c.expected, "final text");
    assert.equal(c.draft, "draft text");
  });
  test("no input is null, not an empty string; an unreadable pair is null", () => {
    assert.equal(asCase(mk("a", "b"))!.input, null);
    assert.equal(asCase({} as Pair), null);
  });
});
