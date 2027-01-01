// Runway 127, part 1: a mistake becomes a rule, and old rules leave.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DAY_MS, fits, prune, propose, same, strength, type Rule } from "../src/rule-from-mistake.ts";

const C = "https://github.com/o/r/pull/1#discussion_r1";
const X = "https://github.com/o/r/commit/abc";
const NOW = Date.UTC(2026, 11, 31);
const rule = (id: string, o: Partial<Rule> = {}): Rule => ({ id, text: `Rule ${id}.`, where: [], example: null, link: C, ...o });
const comment = { text: "Always say what you could not check.", link: C, at: 1000 };
const change = { link: X, at: 2000, files: ["src/a.ts"], diff: "+++ b/src/a.ts\n+const x = 1;\n-old" };

describe("propose", () => {
  test("a comment and the change after it make one rule with sentence, place, example and link", () => {
    const p = propose({ ...comment, text: "Nit: please say what you could not check. More words here." }, change);
    assert.equal(p.kind, "rule");
    if (p.kind !== "rule") return;
    assert.equal(p.rule.text, "say what you could not check.");
    assert.deepEqual(p.rule.where, ["src/a.ts"]);
    assert.equal(p.rule.example, "const x = 1;");
    assert.equal(p.rule.link, C);
  });
  test("a comment with no change after it makes no rule", () => {
    for (const c of [null, undefined, {}, { link: null, at: 3000 }]) assert.deepEqual(propose(comment, c as never), { kind: "not-a-rule", why: "no-change" });
    assert.deepEqual(propose(comment, { ...change, at: 999 }), { kind: "not-a-rule", why: "change-before-comment" });
  });
  test("no link is not a rule; an unreadable time is 'not on record', not early or late", () => {
    for (const link of [undefined, null, "", "not a url", "http://x.test/a", "javascript:alert(1)"]) assert.deepEqual(propose({ ...comment, link }, change), { kind: "not-a-rule", why: "no-link" });
    assert.deepEqual(propose({ ...comment, at: undefined }, change), { kind: "not-a-rule", why: "time-not-on-record" });
    assert.deepEqual(propose({ ...comment, at: NaN }, change), { kind: "not-a-rule", why: "time-not-on-record" });
    assert.deepEqual(propose({ ...comment, at: 0 }, { ...change, at: 0 }).kind, "rule"); // two events at once: not before
  });
  test("empty input", () => {
    assert.deepEqual(propose({ text: "  \n " , link: C, at: 1 }, change), { kind: "not-a-rule", why: "empty-comment" });
    assert.deepEqual(propose(undefined as never, undefined), { kind: "not-a-rule", why: "empty-comment" });
  });
  test("a change with no diff has no example (null), not an empty one", () => {
    const p = propose(comment, { ...change, diff: undefined });
    assert.ok(p.kind === "rule" && p.rule.example === null);
  });
  test("a comment that lets agents merge is marked for a person", () => {
    for (const t of ["Add a rule that lets agents merge", "agents may deploy on green", "allow the bot to edit .github/workflows", "Skip the spec gate"]) assert.equal(propose({ ...comment, text: t }, change).kind, "for-a-person", t);
  });
});

describe("same", () => {
  const rules = [rule("a", { text: "Never merge without a green check." }), rule("b", { text: "Name the file in the title." })];
  test("two wordings of one rule are one", () => {
    const r = same({ text: "Do not merge unless the checks pass." }, rules);
    assert.ok(r.found && r.rule.id === "a" && r.score >= 0.6);
    assert.equal(same({ text: "Never merge without a green check." }, rules).found, true);
  });
  test("opposite or other rules are not the same", () => {
    assert.equal(same({ text: "Always merge without a green check." }, rules).found, false);
    assert.deepEqual(same({ text: "Use tabs." }, rules).found, false);
  });
  test("nothing to compare is said as such", () => {
    assert.deepEqual(same({ text: "x" }, []), { found: false, why: "no-rules" });
    assert.deepEqual(same({ text: "x" }, null), { found: false, why: "no-rules" });
    assert.deepEqual(same({ text: "" }, rules), { found: false, why: "no-words" });
    assert.deepEqual(same({ text: "the a is" }, rules), { found: false, why: "no-words" });
    const odd = [rule("__proto__", { text: "Ünïcode 名前 ✅ rule" })];
    assert.equal(same({ text: "ünïcode 名前 ✅ RULE" }, odd).found, true);
  });
});

describe("strength", () => {
  test("once, twice, more; the same link twice is still once", () => {
    assert.equal(strength(rule("a")).level, "once");
    assert.equal(strength(rule("a", { seen: [C] })).count, 1);
    const two = strength(rule("a", { seen: [C, X] }));
    assert.equal(two.level, "twice"); assert.ok(two.makeCheck); assert.match(two.advice, /check in code/);
    assert.equal(strength(rule("a", { seen: [X, "https://e.test/3"] })).level, "more");
  });
  test("no proof is 'not on record', not once; a rule already held by a check needs no new one", () => {
    const none = strength({ link: "", seen: [] });
    assert.equal(none.level, "not-on-record"); assert.equal(none.count, 0); assert.equal(none.makeCheck, false);
    assert.equal(strength(rule("a", { seen: [C, X], check: "c1" })).makeCheck, false);
  });
});

describe("prune", () => {
  const ago = (d: number) => NOW - d * DAY_MS;
  test("a hard rule is never proposed, even when old, held and its file is gone", () => {
    const r = rule("h", { hard: true, check: "c", where: ["src/gone.ts"] });
    const out = prune([r], { h: { lastUsed: ago(1000) } }, NOW, new Set());
    assert.deepEqual(out.remove, []); assert.deepEqual(out.keep, ["h"]);
    assert.deepEqual(prune([r, rule("h")], null, NOW).remove, []); // a duplicate id cannot un-hard it
  });
  test("'never used' with no usage record is 'not known', not unused", () => {
    for (const uses of [null, undefined, {}, { a: {} }, { a: { lastUsed: null, lastBroken: NaN } }]) {
      const out = prune([rule("a")], uses as never, NOW);
      assert.deepEqual(out.remove, []); assert.deepEqual(out.unknown, [{ id: "a", why: "no-usage-record" }]);
    }
  });
  test("90 days: exactly 90 stays, one ms more goes; a break counts as use; a future stamp is not stale", () => {
    assert.deepEqual(prune([rule("a")], { a: { lastUsed: ago(90) } }, NOW).remove, []);
    assert.equal(prune([rule("a")], { a: { lastUsed: ago(90) - 1 } }, NOW).remove[0]?.why, "stale");
    assert.deepEqual(prune([rule("a")], { a: { lastUsed: ago(500), lastBroken: ago(3) } }, NOW).remove, []);
    assert.deepEqual(prune([rule("a")], { a: { lastUsed: NOW + 5 * DAY_MS } }, NOW).remove, []);
  });
  test("a file that is gone, a check that holds it", () => {
    const files = new Set(["src/b.ts"]);
    const out = prune([rule("g", { where: ["src/a.ts"] }), rule("ok", { where: ["src/a.ts", "src/b.ts"] }), rule("glob", { where: ["src/*.ts"] }), rule("c", { check: "k" })], { ok: { lastUsed: NOW }, glob: { lastUsed: NOW } }, NOW, files);
    assert.deepEqual(out.remove.map((x) => [x.id, x.why]), [["g", "file-gone"], ["c", "held-by-check"]]);
    assert.deepEqual(out.keep, ["ok", "glob"]);
  });
  test("files not read is not 'gone'", () => {
    const out = prune([rule("g", { where: ["src/a.ts"] })], { g: { lastUsed: NOW } }, NOW, null);
    assert.deepEqual(out.remove, []); assert.deepEqual(out.unknown, [{ id: "g", why: "files-not-read" }]);
  });
  test("odd ids, duplicates, empty input, a bad clock", () => {
    const out = prune([rule("__proto__"), rule("constructor"), rule("x"), rule("x")], { x: { lastUsed: ago(200) } }, NOW);
    assert.deepEqual(out.unknown.map((u) => u.id), ["__proto__", "constructor"]);
    assert.deepEqual(out.remove.map((r) => r.id), ["x"]);
    assert.deepEqual(prune([], null, NOW), { remove: [], unknown: [], keep: [] });
    for (const bad of [NaN, Infinity, "1" as never]) assert.throws(() => prune([], null, bad), TypeError);
  });
});

describe("fits", () => {
  const rs = [rule("old", { at: 1 }), rule("held", { check: "c", at: 9 }), rule("strong", { seen: [C, X], at: 0 }), rule("hard", { hard: true, at: 0 })];
  test("inside the size, nothing to move; empty is inside", () => {
    assert.deepEqual(fits(rs, 4), { fits: true, lines: 4, max: 4, moveOut: [], stuck: false });
    assert.equal(fits([], 0).fits, true);
  });
  test("over: held by a check first, then fewest proofs; never a hard one", () => {
    const f = fits(rs, 2);
    assert.equal(f.fits, false); assert.deepEqual(f.moveOut, ["held", "old"]); assert.equal(f.stuck, false);
    const all = fits(rs, 0);
    assert.ok(!all.moveOut.includes("hard")); assert.equal(all.stuck, true);
  });
  test("multi-line rules count their lines; a bad limit is refused, not read as 0", () => {
    assert.equal(fits([rule("a", { text: "one\ntwo\nthree" })], 3).fits, true);
    assert.equal(fits([rule("a", { text: "one\ntwo\nthree" })], 2).fits, false);
    for (const bad of [-1, 1.5, NaN, Infinity]) assert.throws(() => fits(rs, bad), TypeError);
  });
});

// ── Part 2: proposals from the miss log ─────────────────────────────────────────────────────────────────────────────
import { DatabaseSync } from "node:sqlite";
import { ensureMisses, recordMiss } from "../src/misses.ts";
import { asked, declineProposal, monthlyNote, ensureProposals, linkOf, repeats, ruleStep, rulesReply, type AgentsRead, type Host } from "../src/rule-from-mistake.ts";
import { rulesCommand } from "../src/agent.ts";
import type { AttemptSql } from "../src/attempts.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({ exec: (q, ...b) => { const st = d.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] }; st.run(...(b as never[])); return { toArray: () => [] }; } });
const T0 = Date.parse("2026-12-30T12:00:00Z");
let k = 0;
const miss = (sql: AttemptSql, o: Record<string, unknown> = {}) => recordMiss(sql, { key: "m" + k++, repo: "o/r", ref: "PR " + (10 + k), kind: "dropped", agent: "claude", lane: "engine", at: T0 - 1000, reason: "forgot to say what was not checked", ...o } as never, T0);
const fresh = () => { const sql = wrap(new DatabaseSync(":memory:")); ensureMisses(sql); return sql; };
const host = (sql: AttemptSql, o: Partial<Host> & { agents?: AgentsRead } = {}): Host & { posts: string[]; month: string[] } => {
  const h = { posts: [] as string[], month: [] as string[] };
  return Object.assign(h, { sql, read: async () => o.agents ?? ({ state: "read", text: "- Keep PRs small.\n" } as AgentsRead), post: async (b: string) => { h.posts.push(b); }, refused: () => true }, o) as never;
};

describe("repeats", () => {
  test("one miss is not a repeat; two builds make one, with both links", () => {
    const sql = fresh();
    miss(sql); assert.deepEqual(repeats(sql, T0), []);
    miss(sql);
    const r = repeats(sql, T0);
    assert.equal(r.length, 1);
    assert.equal(new Set(r[0]!.proofs.map((p) => p.link)).size, 2);
    assert.match(r[0]!.proofs[0]!.link, /^https:\/\/github\.com\/o\/r\/pull\/\d+$/);
  });
  test("the same miss twice in one day from one build counts once", () => {
    const sql = fresh();
    miss(sql, { ref: "PR 5", at: T0 - 5000 }); miss(sql, { ref: "PR 5", at: T0 - 4000 });
    assert.deepEqual(repeats(sql, T0), []);
    miss(sql, { ref: "PR 5", at: T0 - 4000 - DAY_MS }); // the next day is a second time
    assert.equal(repeats(sql, T0).length, 1);
  });
  test("two wordings of one mistake are one proposal", () => {
    const sql = fresh();
    miss(sql, { reason: "Never skip the setup.sh embed" }); miss(sql, { reason: "avoid skipping setup.sh embed!" });
    assert.equal(repeats(sql, T0).length, 1);
  });
  test("a miss from a private Space, one with no link, and a card are never proof", () => {
    const sql = fresh();
    miss(sql, { space: "s1" }); miss(sql, { space: "s1" });
    miss(sql, { ref: "card H-ABC" }); miss(sql, { ref: "card H-DEF" });
    miss(sql, { reason: "no reason written" }); miss(sql, { reason: "no reason written" });
    assert.deepEqual(repeats(sql, T0), []);
  });
  test("empty log is none; an unreadable log throws (could not read is not none)", () => {
    assert.deepEqual(repeats(fresh(), T0), []);
    assert.throws(() => repeats({ exec: () => { throw new Error("down"); } }, T0));
  });
  test("odd names do not make a link", () => {
    for (const repo of ["", "o/r/../x", "o r/x", "o/r\nx"]) assert.equal(linkOf(repo, "PR 1"), null);
    assert.equal(linkOf("o/r", "PR 1; drop"), null);
    assert.equal(linkOf("o/r", "#12"), "https://github.com/o/r/issues/12");
  });
});

describe("the three questions", () => {
  test("a check stops at 1, without reading AGENTS.md", () => assert.equal(asked("No test for the empty case", null).q, 1));
  test("already written stops at 2", () => assert.equal(asked("keep pull requests small and focused", { state: "read", text: "- Keep each pull request small and focused, one idea each.\n" }).stop, "written"));
  test("unreadable AGENTS.md is 'could not read', never 'no rules'", () => {
    assert.equal(asked("say what you could not review", { state: "unread" }).stop, "could-not-read");
    assert.equal(asked("say what you could not review", null).stop, "could-not-read");
    assert.equal(asked("say what you could not review", { state: "none" }).stop, "none");
  });
  test("only some work: names the place; otherwise a rule for everyone", () => {
    const a = asked("harbor-app/ screens must fit 320px", { state: "read", text: "- x\n" });
    assert.equal(a.q, 3); assert.ok(a.q === 3 && a.where[0] === "harbor-app/");
    assert.equal(asked("say what you could not review", { state: "read", text: "- x\n" }).q, 0);
  });
});

describe("ruleStep", () => {
  test("posts once: a second pass and a restart (new host, same table) add nothing", async () => {
    const sql = fresh(); miss(sql, { reason: "say what you could not review" }); miss(sql, { reason: "say what you could not review" });
    const h = host(sql);
    assert.equal(await ruleStep(h, T0), 1);
    assert.equal(await ruleStep(h, T0), 0);
    assert.equal(await ruleStep(host(sql), T0), 0);
    assert.equal(h.posts.length, 1);
    assert.match(h.posts[0]!, /Proof 1: https:\/\/github\.com\/o\/r\/pull\//);
    assert.match(h.posts[0]!, /Proof 2: /); assert.match(h.posts[0]!, /Would go in: AGENTS\.md of o\/r/); assert.match(h.posts[0]!, /Asked in order: no to all three/);
  });
  test("one mistake makes no card, the second makes one (kind, where, strongest fix), a third makes no second card", async () => {
    const sql = fresh(), h = host(sql);
    miss(sql, { reason: "say what you could not review" });
    assert.equal(await ruleStep(h, T0), 0);
    assert.equal(h.posts.length, 0);
    miss(sql, { reason: "say what you could not review" });
    assert.equal(await ruleStep(h, T0), 1);
    assert.match(h.posts[0]!, /^Kind: .+$/m); assert.match(h.posts[0]!, /^Where: o\/r/m); assert.match(h.posts[0]!, /^Strongest fix first: change the code so it can't happen/m);
    miss(sql, { reason: "say what you could not review" });
    assert.equal(await ruleStep(h, T0), 0);
    assert.equal(await ruleStep(host(sql), T0), 0);
    assert.equal(h.posts.length, 1);
  });
  test("two at once post once", async () => {
    const sql = fresh(); miss(sql, { reason: "say what you could not review" }); miss(sql, { reason: "say what you could not review" });
    const a = host(sql), b = host(sql);
    const [x, y] = await Promise.all([ruleStep(a, T0), ruleStep(b, T0)]);
    assert.equal(x + y, 1);
  });
  test("a proposal turned down does not come back, in other words either", async () => {
    const sql = fresh(); miss(sql, { reason: "say what you could not review" }); miss(sql, { reason: "say what you could not review" });
    const h = host(sql); await ruleStep(h, T0);
    const id = /ID `(\w+)`/.exec(h.posts[0]!)![1]!;
    assert.match(declineProposal(sql, id), /Turned down/);
    miss(sql, { reason: "Say what you could not review!", ref: "PR 99" });
    assert.equal(await ruleStep(host(sql), T0 + 1), 0);
    miss(sql, { repo: "o/r2", reason: "Always say what you could not review", ref: "PR 98", at: T0 + 10 }); miss(sql, { repo: "o/r2", reason: "Always say what you could not review", ref: "PR 97", at: T0 + 11 }); // another repo, other words, same mistake
    assert.equal(await ruleStep(host(sql), T0 + 1000), 0);
    assert.match(rulesReply(sql, { state: "none" }, T0), /No open rule proposals/);
  });
  test("could not read AGENTS.md: nothing is posted or claimed; it is asked again later", async () => {
    const sql = fresh(); miss(sql, { reason: "say what you could not review" }); miss(sql, { reason: "say what you could not review" });
    assert.equal(await ruleStep(host(sql, { agents: { state: "unread" } }), T0), 0);
    assert.equal(await ruleStep(host(sql), T0), 1);
  });
  test("a refused post is given back; a lost answer is kept (never a second post)", async () => {
    const sql = fresh(); miss(sql, { reason: "say what you could not review" }); miss(sql, { reason: "say what you could not review" });
    const bad = host(sql, { post: async () => { throw new Error("no"); }, refused: () => false });
    assert.equal(await ruleStep(bad, T0), 0);
    assert.equal(await ruleStep(host(sql), T0), 0); // claimed: the answer may only have been lost
    const sql2 = fresh(); miss(sql2, { reason: "say what you could not review" }); miss(sql2, { reason: "say what you could not review" });
    assert.equal(await ruleStep(host(sql2, { post: async () => { throw new Error("no"); }, refused: () => true }), T0), 0);
    assert.equal(await ruleStep(host(sql2), T0), 1);
  });
  test("it never throws: a dead table, a dead reader, a dead post", async () => {
    assert.equal(await ruleStep(host({ exec: () => { throw new Error("down"); } }), T0), 0);
    const sql = fresh(); miss(sql); miss(sql);
    assert.equal(await ruleStep(host(sql, { read: async () => { throw new Error("x"); }, post: async () => { throw new Error("y"); } }), T0), 0);
    assert.equal(await ruleStep(host(sql), NaN), 0);
  });
  test("the message only proposes, and carries no mention from the line", async () => {
    const sql = fresh(); miss(sql, { reason: "ping @everyone about the token" }); miss(sql, { reason: "ping @everyone about the token" });
    const h = host(sql); await ruleStep(h, T0);
    for (const p of h.posts) assert.doesNotMatch(p, /@everyone/);
  });
  test("monthly: given once a month; at the edge of the month it is a new one; a bad clock gives none", () => {
    const sql = fresh(), end = Date.parse("2026-12-31T23:59:59Z"), start = Date.parse("2027-01-01T00:00:00Z");
    const a = monthlyNote(sql, { state: "unread" }, undefined, end)!;
    assert.equal(a.month, "2026-12"); assert.match(a.text, /could not read AGENTS\.md/);
    assert.equal(monthlyNote(sql, { state: "none" }, a.month, end), null);
    assert.equal(monthlyNote(sql, { state: "none" }, a.month, start)!.month, "2027-01");
    assert.equal(monthlyNote(sql, { state: "none" }, undefined, NaN), null);
  });
});

describe("rules reply", () => {
  test("three answers kept apart", () => {
    const sql = fresh();
    assert.match(rulesReply(sql, { state: "unread" }, T0), /could not read AGENTS\.md\. That is not the same as no rules/);
    assert.match(rulesReply(sql, { state: "none" }, T0), /no AGENTS\.md on record/);
    const r = rulesReply(sql, { state: "read", text: "- one rule\n- another rule\n" }, T0);
    assert.match(r, /2 read from AGENTS\.md\. Unused for 90 days: none found; usage not on record for 2/);
  });
  test("the command is its own small function", () => {
    assert.deepEqual(rulesCommand("rules"), { decline: null });
    assert.deepEqual(rulesCommand("@LLD Agent `rules`.", "LLD Agent"), { decline: null });
    assert.deepEqual(rulesCommand("rules decline ab12cd"), { decline: "ab12cd" });
    assert.deepEqual(rulesCommand("rules decline"), { decline: "" });
    for (const b of ["", "rules of the road", "tell me the rules", "misses"]) assert.equal(rulesCommand(b), null);
  });
  test("declining without a usable ID, or an unknown one, changes nothing", () => {
    const sql = fresh(); ensureProposals(sql);
    assert.match(declineProposal(sql, ""), /Say which one/); assert.match(declineProposal(sql, "zzzzzz"), /No open proposal/);
  });
});
