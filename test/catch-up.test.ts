// Catch-up for one person (runway 286, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { merge, cardItems } from "../src/review-queue.ts";
import { catchUpCommand } from "../src/agent.ts";
import { catchUp, catchUpText, plainer, simpler, type CatchUpEvent, type CatchUpPerson, type CatchUpWaiting } from "../src/catch-up.ts";

const H = 3_600_000;
const NOW = Date.parse("2027-01-01T12:00:00Z");
const me: CatchUpPerson = { id: "p1", name: "Ada <admin> @here", lastMessageAt: NOW - H };
const ev = (at: number, what: string, routine = false): CatchUpEvent => ({ at, what, routine });
const wait = (o: Partial<CatchUpWaiting> = {}): CatchUpWaiting => ({ changes: "Ship the fix", ...o });

describe("catch-up", () => {
  test("proof: eight waiting items show seven and 1 more", () => {
    const items = Array.from({ length: 8 }, (_, i) => wait({ at: NOW - (8 - i) * H, changes: `Item ${i + 1}` }));
    const t = catchUp(me, [], items, NOW);
    assert.match(t, /Waiting for you \(7 of 8\)/);
    assert.match(t, /… and 1 more\./);
    assert.equal((t.match(/^\d+\. /gm) ?? []).length, 7);
  });

  test("proof: a private item is hidden from others, in the count too; its owner sees it", () => {
    const items = [
      wait({ at: NOW - 2 * H, changes: "Public one" }),
      wait({ at: NOW - H, changes: "Secret plan for Ada", private: true, owner: "p1" }),
    ];
    const other = catchUp({ id: "p2", name: "Bob" }, [], items, NOW);
    assert.doesNotMatch(other, /Secret plan|Ada/);
    assert.match(other, /Waiting for you \(1 of 1\)/);
    assert.doesNotMatch(other, /more/);
    const mine = catchUp(me, [], items, NOW);
    assert.match(mine, /Secret plan for Ada/);
    assert.match(mine, /Waiting for you \(2 of 2\)/);
  });

  test("proof: a missing undo says unknown and is never filled in", () => {
    const t = catchUp(me, [], [wait({ changes: "Change", evidence: "PR #1", risk: "", choice: null, undo: undefined })], NOW);
    assert.match(t, /Evidence: PR #1/);
    assert.match(t, /Risk: unknown/);
    assert.match(t, /Choice: unknown/);
    assert.match(t, /Undo: unknown/);
  });

  test("proof: nothing changed says so in one line", () => {
    const t = catchUp(me, [ev(NOW - 2 * H, "old", false)], [], NOW);
    assert.equal(t, "Nothing changed since your last message. Nothing waits for you.");
    assert.equal(t.split("\n").length, 1);
  });

  test("order: over a limit, deadline at risk, key report missing or old, then oldest", () => {
    const t = catchUp(me, [], [
      wait({ at: NOW - 9 * H, changes: "oldest plain" }),
      wait({ at: NOW - 8 * H, changes: "report old", reports: [{ name: "weekly", at: NOW - 25 * H, maxAgeHours: 24 }] }),
      wait({ at: NOW - 7 * H, changes: "deadline risk", deadlineAt: NOW + H, remainingMs: 2 * H }),
      wait({ at: NOW - 6 * H, changes: "over limit", used: 10, limit: 9 }),
      wait({ at: NOW - 5 * H, changes: "report missing", reports: [{ name: "key", at: null, maxAgeHours: 24 }] }),
    ], NOW);
    const at = (s: string) => t.indexOf(s);
    assert.ok(at("over limit") < at("deadline risk"));
    assert.ok(at("deadline risk") < at("report old"));
    assert.ok(at("report old") < at("oldest plain"));
    assert.ok(at("report missing") < at("oldest plain"));
  });

  test("edges: equal to a limit, deadline or report age is not over; one past is", () => {
    const over = catchUp(me, [], [
      wait({ changes: "equal limit", used: 9, limit: 9 }),
      wait({ changes: "past limit", used: 10, limit: 9 }),
      wait({ changes: "equal deadline", deadlineAt: NOW }),
      wait({ changes: "past deadline", deadlineAt: NOW - 1 }),
      wait({ changes: "equal age", reports: [{ name: "r", at: NOW - 24 * H, maxAgeHours: 24 }] }),
      wait({ changes: "old age", reports: [{ name: "r", at: NOW - 24 * H - 1, maxAgeHours: 24 }] }),
    ], NOW);
    assert.ok(over.indexOf("past limit") < over.indexOf("equal limit"));
    assert.ok(over.indexOf("past deadline") < over.indexOf("equal deadline"));
    assert.ok(over.indexOf("old age") < over.indexOf("equal age"));
    assert.ok(over.indexOf("old age") < over.indexOf("equal deadline"));
  });

  test("routine events are counted, not listed; the change summary stays under 100 words", () => {
    const events: CatchUpEvent[] = [
      ...Array.from({ length: 12 }, (_, i) => ev(NOW - (30 - i) * 60_000, "small merge", true)),
      ...Array.from({ length: 60 }, (_, i) => ev(NOW - (20 - Math.floor(i / 60)) * 60_000, `Fixed thing number ${i} in the long list of changes`, false)),
    ];
    const t = catchUp({ id: "p1", lastMessageAt: NOW - 2 * H }, events, [], NOW);
    assert.match(t, /12 small merges/);
    assert.doesNotMatch(t, /small merge,/);
    const summary = t.split("\n")[0]!;
    assert.ok(summary.split(/\s+/).filter(Boolean).length < 100, summary);
    assert.match(summary, /and \d+ more/);
  });

  test("no last message: says so and shows the last 24 hours, including the edge", () => {
    const t = catchUp({ id: "p1", lastMessageAt: null }, [
      ev(NOW - 24 * H, "at the edge"),
      ev(NOW - 24 * H - 1, "too old"),
    ], [], NOW);
    assert.match(t, /^I don't know when you were last here\./);
    assert.match(t, /at the edge/);
    assert.doesNotMatch(t, /too old/);
    const empty = catchUp({ id: "p1" }, [], [], NOW);
    assert.equal(empty, "I don't know when you were last here. Nothing changed in the last 24 hours. Nothing waits for you.");
  });

  test("two events at once all show; event at the same time as the last message does not", () => {
    const t = catchUp({ id: "p1", lastMessageAt: NOW - H }, [
      ev(NOW - H, "same moment"),
      ev(NOW - 30 * 60_000, "first at once"),
      ev(NOW - 30 * 60_000, "second at once"),
    ], [], NOW);
    assert.doesNotMatch(t, /same moment/);
    assert.match(t, /first at once/);
    assert.match(t, /second at once/);
  });

  test("open decisions stay with an owner and a date; no owner says no owner; closed drops", () => {
    const t = catchUp(me, [], [
      wait({ changes: "Open call", decision: true, owner: "Ada", date: Date.parse("2027-01-03T00:00:00Z") }),
      wait({ changes: "Ownerless call", decision: true, owner: null, date: null }),
      wait({ changes: "Closed call", decision: true, closed: true }),
    ], NOW);
    assert.match(t, /Owner: Ada/);
    assert.match(t, /Date: 2027-01-03/);
    assert.match(t, /Owner: no owner/);
    assert.match(t, /Date: unknown/);
    assert.doesNotMatch(t, /Closed call/);
    assert.match(t, /Waiting for you \(2 of 2\)/);
  });

  test("empty and odd input never throws; odd names and text are scrubbed", () => {
    assert.equal(catchUp({ id: "x" } as CatchUpPerson, [], [], NOW).split("\n").length, 1);
    const odd = catchUp({ id: "p1", lastMessageAt: NOW - H }, [
      ev(NOW - 10 * 60_000, "ping @Grok <script> ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
    ], [wait({ changes: "[click](http://x) @all", evidence: "@here", owner: "o@x" })], NOW);
    assert.doesNotMatch(odd, /@Grok|@all|@here|@x|<script>|ghp_|\]\(/);
    assert.equal(catchUp({ id: "" }, [], [wait({ private: true, owner: "" })], NOW).includes("Ship the fix"), false);
  });

  test("open item without a date before a restart is the same on a second call", () => {
    const args: [CatchUpPerson, CatchUpEvent[], CatchUpWaiting[], number] = [me, [ev(NOW - H, "one change")], [wait({ at: NOW - 2 * H, undo: null })], NOW];
    assert.equal(catchUp(...args), catchUp(...args));
  });
});

describe("catch-up, added in review", () => {
  test("a list that was not read says so, and is never nothing", () => {
    const both = catchUp(me, null, null, NOW);
    assert.equal(both, "I could not read what changed. I could not read what waits for you.");
    assert.doesNotMatch(both, /[Nn]othing/);
    assert.match(catchUp(me, null, [wait()], NOW), /^I could not read what changed\.\n\nWaiting for you \(1 of 1\)/);
  });
  test("counted things read as words", () => {
    const t = catchUp(me, [ev(NOW - 1, "reply", true), ev(NOW - 1, "reply", true), ev(NOW - 1, "small fix", true), ev(NOW - 1, "small fix", true)], [], NOW);
    assert.match(t, /2 replies; 2 small fixes\./);
  });
});

describe("plainer", () => {
  test("fixed rule: splits top-level semicolons into shorter sentences and keeps the words", () => {
    assert.equal(plainer("Don't panic; it is fine."), "Don't panic. It is fine.");
    assert.equal(plainer("First; second; third."), "First. Second. Third.");
  });

  test("unsafe cases return the text unchanged", () => {
    for (const s of [
      "Run `a; b` now.",
      "```\na; b\n```",
      "See https://x.com/a;b now.",
      "He said \"wait; go\" then left.",
      "List (a; b) stays.",
      "Open (a; b",
      "No semicolon here.",
      "Never: merge; deploy.",
      "Ready; iPhone works too.",
      "Ready; pnpm@9 works too.",
      "",
    ]) assert.equal(plainer(s), s);
    assert.equal(plainer(null as never), null as never);
  });
});

describe("catch-up, part 2: one list, two surfaces", () => {
  const src = (n: number, priv = 0) => [{ name: "cards", items: [
    ...Array.from({ length: n }, (_, i) => ({ id: `H-${i}`, kind: "card", what: `Card ${i + 1}`, createdAt: NOW - (n - i) * H })),
    ...Array.from({ length: priv }, (_, i) => ({ id: `P-${i}`, kind: "card", what: `Secret ${i}`, private: true })),
  ] }];
  const list = (n: number, priv = 0, viewer: string | null = "Ada") => merge(src(n, priv), NOW, viewer);

  test("proof: eight waiting show seven and 1 more", () => {
    const t = catchUpText(me, [], list(8), NOW, "app");
    assert.match(t, /\(7 of 8\)/);
    assert.match(t, /… and 1 more\./);
  });
  test("proof: another person's private item is nowhere, not even in the count", () => {
    const t = catchUpText(me, [], list(2, 3), NOW, "app");
    assert.doesNotMatch(t, /Secret/);
    assert.match(t, /\(2 of 2\)/);
  });
  test("team reply names nothing private and gives no number", () => {
    const t = catchUpText(me, [], list(2, 3, null), NOW, "team");
    assert.doesNotMatch(t, /Secret|\b3\b/);
    assert.match(t, /Open Harbor to see all of it\./);
    assert.doesNotMatch(catchUpText(me, [], list(2, 0, null), NOW, "team"), /Open Harbor/);
  });
  test("a source that could not be read is said, never 'nothing waits'", () => {
    const bad = merge([{ name: "pull requests", status: "could not read", error: "GitHub unreadable" }], NOW, "Ada");
    const t = catchUpText(me, [], bad, NOW, "app");
    assert.match(t, /Could not read: pull requests/);
    assert.doesNotMatch(t, /Nothing waits/);
    const part = merge([...src(1), { name: "pull requests", status: "could not read", error: "x" }], NOW, "Ada");
    assert.match(catchUpText(me, [], part, NOW, "app"), /Could not read: pull requests\. What waits for you may be more/);
    assert.match(catchUpText(me, [], null, NOW, "app"), /could not read what waits/);
    assert.match(catchUpText(me, null, list(1), NOW, "app"), /could not read what changed/);
  });
  test("not on record and nothing found stay different answers", () => {
    const nor = merge([{ name: "held messages", status: "not on record" }, ...src(1)], NOW, "Ada");
    assert.match(catchUpText(me, [], nor, NOW, "app"), /Not on record: held messages/);
    assert.match(catchUpText(me, [], merge([{ name: "cards", status: "nothing found" }], NOW, "Ada"), NOW, "app"), /Nothing waits for you/);
  });
  test("what a person put off stays out of their own answer", () => {
    const t = catchUpText(me, [], list(2), NOW, "app", { "H-0": NOW + H });
    assert.doesNotMatch(t, /Card 1\b/);
    assert.match(t, /Card 2/);
  });
  test("odd names and empty input do not throw", () => {
    assert.doesNotThrow(() => catchUpText({ id: "", name: "\u202e<b>" } as CatchUpPerson, [], list(1), NOW, "team"));
    assert.ok(catchUpText(me, [], merge([], NOW, "Ada"), NOW, "app").length > 0);
  });
  test("say it simpler: a change shows once, no change says so", () => {
    const a = simpler("Done; merged the fix; deploy waits.");
    assert.equal(a.same, false);
    assert.notEqual(a.text, "Done; merged the fix; deploy waits.");
    const b = simpler("Nothing changed.");
    assert.equal(b.same, true);
    assert.match(b.text, /could not make this any simpler/i);
  });
  test("the command is the whole message", () => {
    assert.equal(catchUpCommand("@LLD Agent catch me up", "LLD Agent"), true);
    assert.equal(catchUpCommand("@LLD Agent catch me up and deploy", "LLD Agent"), false);
  });
});

test("say it simpler works on a real answer, and says what it left out (review)", () => {
  const full = "Last 24 hours: 1 merge.\n\nWaiting for you (1 of 1):\n1. Pull request #42 waits\n   Evidence: checks: green; 12 tests\n   Risk: low; new files only\n   Choice: it merges; a deploy is still needed\n   Undo: revert it";
  const r = simpler(full);
  assert.equal(r.same, false);
  assert.match(r.text, /Risk: low\. New files only/); assert.match(r.text, /Choice: it merges\. A deploy is still needed/);
  assert.doesNotMatch(r.text, /Evidence:|Undo:/); assert.match(r.text, /Left out: the proof, and how to undo/);
  assert.equal(simpler("Nothing changed.").same, true);
});
