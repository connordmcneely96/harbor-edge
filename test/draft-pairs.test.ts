// Draft pairs: what a person changes in a draft becomes a test case (runway 206, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

// ---- part 2: kept in Harbor's own table ---------------------------------------------------------------
import { DatabaseSync } from "node:sqlite";
import { keepApproved, lessonsText, noteFirstDraft, specText, MAX_PAIRS, type Sql } from "../src/draft-pairs.ts";

const handle = (db: DatabaseSync): Sql => ({
  exec: (q: string, ...b: unknown[]) => {
    const st = db.prepare(q);
    const rows = /^\s*(select|pragma)/i.test(q) ? (st.all(...(b as never[])) as Record<string, unknown>[]) : (st.run(...(b as never[])), []);
    return { toArray: () => rows };
  },
});
const broken: Sql = { exec: () => { throw new Error("disk full"); } };
const spec = (title: string, extra: Record<string, unknown> = {}) => ({ title, description: "Add a route.", acceptance: ["It answers 200"], evidence: ["npm test output"], out_of_scope: [], ...extra });
const who = (o: Record<string, unknown> = {}) => ({ approvedBy: "Connor", card: "H-AAAAAA", privateSpace: false, at: 1_700_000_000_000, ...o });
const count = (db: DatabaseSync, t: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);

describe("kept pairs", () => {
  test("approved with no revise, or revised back to the same text, makes no pair", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    assert.equal(keepApproved(sql, "i1", spec("A"), who()).result, "not-revised");
    assert.equal(noteFirstDraft(sql, "i1", spec("A"), false, 1), "kept");
    assert.equal(keepApproved(sql, "i1", spec("A"), who()).result, "unchanged");
    assert.equal(count(db, "draft_pairs"), 0);
  });
  test("a revised spec makes one pair; the same approval twice is still one", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    noteFirstDraft(sql, "i1", spec("A"), false, 1);
    assert.equal(noteFirstDraft(sql, "i1", spec("A second"), false, 2), "already"); // the first draft wins
    assert.equal(keepApproved(sql, "i1", spec("A", { description: "Add a route and a test." }), who()).result, "kept");
    noteFirstDraft(sql, "i1", spec("A"), false, 3); // revised again after the approval, back to the first text
    assert.equal(keepApproved(sql, "i1", spec("A", { description: "Add a route and a test." }), who()).result, "again");
    assert.equal(count(db, "draft_pairs"), 1);
    const row = db.prepare("SELECT drafter, approver, kind FROM draft_pairs").get() as Record<string, string>;
    assert.deepEqual({ ...row }, { drafter: "Spec writer", approver: "Connor", kind: "spec" });
  });
  test("the approver comes from the record, with the typed-approval note removed", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    noteFirstDraft(sql, "i1", spec("A"), false, 1);
    keepApproved(sql, "i1", spec("B"), who({ approvedBy: 'Kurt (typed "now")' }));
    assert.equal((db.prepare("SELECT approver FROM draft_pairs").get() as { approver: string }).approver, "Kurt");
  });
  test("a private card keeps nothing, at either step", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    assert.equal(noteFirstDraft(sql, "p1", spec("A"), true, 1), "private");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'draft_first'").get()!.n, 0); // not even a table was made
    noteFirstDraft(sql, "p1", spec("A"), false, 1); // even if a first draft were somehow on record
    const r = keepApproved(sql, "p1", spec("B"), who({ privateSpace: true }));
    assert.equal(r.result, "refused");
    assert.match(r.reason ?? "", /private Space/);
    assert.equal(count(db, "draft_pairs"), 0);
  });
  test("a key in the text is refused and nothing is kept", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    assert.equal(noteFirstDraft(sql, "k1", spec("A", { description: "use ghp_abcdefghijklmnop1234" }), false, 1), "unreadable");
    noteFirstDraft(sql, "k2", spec("A"), false, 1);
    assert.equal(keepApproved(sql, "k2", spec("A", { description: "token: abcdefgh12345678" }), who()).result, "refused");
    assert.equal(count(db, "draft_pairs"), 0);
  });
  test("a failure to save is an answer, never a throw", () => {
    assert.equal(noteFirstDraft(broken, "i", spec("A"), false, 1), "failed");
    assert.equal(keepApproved(broken, "i", spec("A"), who()).result, "failed");
    assert.match(lessonsText(broken), /Could not read/);
  });
  test("empty and odd input is not a pair, and not a throw", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    for (const bad of [null, undefined, "", 5, {}, { title: "" }, { title: "  " }, []]) assert.equal(specText(bad), null);
    for (const bad of [null, {}, { title: "" }]) assert.equal(noteFirstDraft(sql, "e", bad, false, 1), "unreadable");
    noteFirstDraft(sql, "e", spec("A"), false, 1);
    assert.equal(keepApproved(sql, "e", {}, who()).result, "refused");
    noteFirstDraft(sql, "e2", spec("A"), false, 1);
    assert.equal(keepApproved(sql, "e2", spec("B"), who({ approvedBy: "" })).result, "refused");
    assert.equal(keepApproved(sql, "e3", spec("B"), who({ at: Number.NaN })).result, "not-revised");
    noteFirstDraft(sql, "e3", spec("A"), false, 1);
    assert.equal(keepApproved(sql, "e3", spec("B"), who({ at: Number.NaN })).result, "refused");
    assert.equal(count(db, "draft_pairs"), 0);
  });
  test("a restart in the middle keeps the first draft; a clock of 0 is refused, not stored", () => {
    const db = new DatabaseSync(":memory:");
    noteFirstDraft(handle(db), "r1", spec("A"), false, 1);
    const after = handle(db); // a new handle on the same storage
    assert.equal(keepApproved(after, "r1", spec("B"), who()).result, "kept");
    noteFirstDraft(after, "r2", spec("A"), false, 1);
    assert.equal(keepApproved(after, "r2", spec("B"), who({ at: 0 })).result, "refused");
  });
  test("names with odd characters, quotes and emoji are stored and read back", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    noteFirstDraft(sql, "o1", spec("Zoë's \"route\" 🚢; DROP TABLE draft_pairs;--"), false, 1);
    assert.equal(keepApproved(sql, "o1", spec("Zoë's route 🚢"), who({ approvedBy: "Ñandú O'Neil 🚀", card: "H-ÄÄÄÄÄÄ" })).result, "kept");
    assert.equal(count(db, "draft_pairs"), 1);
    assert.match(lessonsText(sql), /No lesson yet: 1 pair kept/);
  });
  test("pair 201 pushes out the first", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    for (let n = 1; n <= MAX_PAIRS + 1; n++) {
      noteFirstDraft(sql, `c${n}`, spec(`Spec number ${n}`), false, n);
      assert.equal(keepApproved(sql, `c${n}`, spec(`Spec number ${n}`, { description: `Changed ${n}` }), who({ at: n })).result, "kept");
    }
    assert.equal(count(db, "draft_pairs"), MAX_PAIRS);
    const ids = (db.prepare("SELECT draft FROM draft_pairs ORDER BY seq").all() as { draft: string }[]).map((r) => r.draft);
    assert.ok(!ids.some((d) => d.startsWith("Spec number 1\n")), "the oldest is gone");
    assert.ok(ids.some((d) => d.startsWith("Spec number 2\n")) && ids.some((d) => d.startsWith("Spec number 201\n")));
  });
});

describe("lessons answer", () => {
  test("nothing kept, fewer than three, three or more, and could not read are four answers", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    assert.match(lessonsText(sql), /No lesson yet: no edited specs are kept so far \(0 pairs\)/);
    const edit = (n: number) => { noteFirstDraft(sql, `l${n}`, spec(`Thing ${n}`, { description: "Add a route." }), false, n); keepApproved(sql, `l${n}`, spec(`Thing ${n}`, { description: "Add a route with auth." }), who({ card: `H-00000${n}`, at: n })); };
    edit(1); edit(2);
    assert.match(lessonsText(sql), /No lesson yet: 2 pairs kept/);
    edit(3);
    const t = lessonsText(sql);
    assert.match(t, /1 lesson from 3 kept pairs/);
    assert.match(t, /"\(nothing\)" → "with auth"|→ "with auth": 3 times \(H-000001, H-000002, H-000003\)/);
    assert.match(t, /Nothing changes by itself/);
    assert.match(lessonsText(broken), /Could not read/);
  });
  test("a stored row that cannot be read is counted, not turned into a pair or a zero", () => {
    const db = new DatabaseSync(":memory:"), sql = handle(db);
    noteFirstDraft(sql, "x", spec("A"), false, 1);
    keepApproved(sql, "x", spec("B"), who());
    db.exec("UPDATE draft_pairs SET approver = drafter");
    assert.match(lessonsText(sql), /1 could not be read/);
  });
});

describe("the command", () => {
  test("`lessons` is a command, and agent.ts answers it with the module (not a promise of one)", async () => {
    const { repoCommand } = await import("../src/agent.ts");
    const { readFileSync } = await import("node:fs");
    assert.deepEqual(repoCommand("lessons", "LLD Agent"), { kind: "lessons" });
    assert.deepEqual(repoCommand("[@LLD Agent](#member:m_1) lessons!", "LLD Agent"), { kind: "lessons" });
    assert.equal(repoCommand("lessons learned from the trip", "LLD Agent"), null);
    assert.match(readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8"), /rc\.kind === "lessons" \? intake\.lessonsLine\(\)/);
    assert.match(readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8"), /lessonsText\(this\.ctx\.storage\.sql\)/);
  });
  test("a throw in the keeping step cannot stop an approval or a revise", () => {
    const src = readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("private draftPairNote"), src.indexOf("lessonsLine()"));
    assert.match(body, /try \{[\s\S]*\} catch/);
    assert.doesNotMatch(body, /await /); // nothing un-awaited or awaited that could hang the approval
  });
});
