// Runway 134, part 1.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { problems, readBlockedBy, ready, triage, whyWaiting, type Ticket } from "../src/ticket-graph.ts";

const T = (number: number, blockedBy: number[] = [], extra: Partial<Ticket> = {}): Ticket =>
  ({ number, state: "open", blockedBy, title: "t", body: "b", ...extra });

describe("ready", () => {
  test("empty input is empty, not an error", () => assert.deepEqual(ready([]), []));
  test("not a list is refused, not treated as empty", () => assert.throws(() => ready(null as never), TypeError));
  test("only tickets whose blockers are done; order is priority, age, number", () => {
    const r = ready([
      T(1, [], { state: "done" }), T(5, [1], { priority: 2, createdAt: 10 }), T(4, [1], { priority: 1, createdAt: 50 }),
      T(3, [1], { priority: 1, createdAt: 50 }), T(2, [9]), T(6, [], { priority: 1, createdAt: 5 }), T(7, [], {}),
    ]);
    assert.deepEqual(r.map((t) => t.number), [6, 3, 4, 5, 7]);
  });
  test("a dropped or missing blocker never starts", () => {
    assert.deepEqual(ready([T(1, [], { state: "dropped" }), T(2, [1]), T(3, [99])]), []);
  });
  test("a circle and a self-block never start", () => assert.deepEqual(ready([T(1, [2]), T(2, [1]), T(3, [3])]), []));
  test("5,000 tickets in one chain finish quickly", () => {
    const chain = Array.from({ length: 5000 }, (_, i) => T(i + 1, i ? [i] : [], { state: i < 4999 ? "done" : "open" }));
    const t0 = Date.now();
    assert.deepEqual(ready(chain).map((t) => t.number), [5000]);
    assert.deepEqual(problems(chain), []);
    assert.ok(Date.now() - t0 < 2000);
  });
});

describe("problems", () => {
  test("empty", () => assert.deepEqual(problems([]), []));
  test("a circle of three is named, once", () => {
    assert.deepEqual(problems([T(3, [1]), T(1, [2]), T(2, [3]), T(4, [1])]), [{ kind: "circle", tickets: [1, 2, 3] }]);
  });
  test("a long circle does not overflow", () => {
    const c = Array.from({ length: 5000 }, (_, i) => T(i + 1, [i ? i : 5000]));
    const p = problems(c);
    assert.equal(p.length, 1);
    assert.equal(p[0].kind === "circle" && p[0].tickets.length, 5000);
  });
  test("self, missing, dropped, and a number used twice", () => {
    const p = problems([T(1, [1]), T(2, [77]), T(3, [4]), T(4, [], { state: "dropped" }), T(2)]);
    assert.deepEqual(p.map((x) => x.kind).sort(), ["dropped", "missing", "self", "twice"]);
  });
  test("a self-block is not also a circle", () => assert.deepEqual(problems([T(1, [1])]), [{ kind: "self", ticket: 1 }]));
});

describe("readBlockedBy", () => {
  test("Depends on and blocked by", () => {
    assert.deepEqual(readBlockedBy("Goal\n\nDepends on: #12, #15\n"), [12, 15]);
    assert.deepEqual(readBlockedBy("This is blocked by #12 and #3."), [3, 12]);
  });
  test("none is nothing found, and not text is could not read", () => {
    assert.deepEqual(readBlockedBy("Depends on: none"), []);
    assert.deepEqual(readBlockedBy(""), []);
    assert.equal(readBlockedBy(undefined), null);
    assert.equal(readBlockedBy(12), null);
  });
  test("code blocks, inline code and quotes do not count", () => {
    assert.deepEqual(readBlockedBy("```\nDepends on: #1\n```\n> Depends on: #2\n`blocked by #3`\n~~~\nblocked by #4\n~~~\nDepends on: #5"), [5]);
    assert.deepEqual(readBlockedBy("```\nDepends on: #1\nnever closed"), []);
  });
  test("odd text and huge numbers", () => {
    assert.deepEqual(readBlockedBy("Depends on: #99999999999999999999, #7 ‮\u0000"), [7]);
    assert.deepEqual(readBlockedBy("Depends on: #0"), []);
  });
});

describe("triage", () => {
  test("a person's sorting wins, even over a dropped blocker", () => {
    const t = T(1, [2], { sorted: { by: "person", state: "ready", reason: "go" } });
    assert.deepEqual(triage(t, [t, T(2, [], { state: "dropped" })]), { state: "ready", reason: "go", by: "person" });
  });
  test("a person's unreadable sorting needs a person", () => {
    assert.equal(triage(T(1, [], { sorted: { by: "person", state: "bogus" } })).state, "needs-person");
  });
  test("a code sorting does not beat the code", () => {
    assert.equal(triage(T(1, [], { sorted: { by: "auto", state: "wont-do" } })).state, "ready");
  });
  test("each answer", () => {
    assert.equal(triage(T(1, [], { body: " " })).state, "needs-info");
    assert.equal(triage(T(1, [], { duplicateOf: 9 })).state, "duplicate");
    assert.equal(triage(T(1, [], { state: "dropped" })).state, "wont-do");
    assert.equal(triage(T(1)).state, "ready");
  });
  test("a dropped blocker needs a person and does not start", () => {
    const all = [T(1, [2]), T(2, [], { state: "dropped" })];
    assert.equal(triage(all[0], all).state, "needs-person");
    assert.deepEqual(ready(all), []);
  });
  test("blockers that were not checked are not 'ready'", () => assert.equal(triage(T(1, [2])).state, "needs-person"));
  test("missing and self", () => {
    assert.match(triage(T(1, [8]), [T(1, [8])]).reason, /does not exist/);
    assert.match(triage(T(1, [1]), [T(1, [1])]).reason, /itself/);
  });
});

describe("whyWaiting", () => {
  test("plain lines", () => {
    const all = [T(1, [], { state: "done" }), T(2, [1]), T(3, [2, 4, 5, 6, 7]), T(4), T(5), T(6), T(7), T(8, [9]), T(9, [8]), T(10, [], { state: "dropped" }), T(11, [10]), T(12, [50]), T(13, [13])];
    const w = (n: number) => whyWaiting(all.find((t) => t.number === n)!, all);
    assert.equal(w(1), "Done.");
    assert.equal(w(2), "Ready: nothing is blocking it.");
    assert.equal(w(3), "Waiting for #2, #4, #5 and 2 more.");
    assert.equal(w(8), "Needs a person: it is in a circle with #9.");
    assert.equal(w(11), "Needs a person: blocker #10 was dropped.");
    assert.equal(w(12), "Needs a person: blocker #50 does not exist.");
    assert.equal(w(13), "Needs a person: it is blocked by itself.");
  });
  test("a title with odd characters never reaches the line", () => {
    const t = T(1, [2], { title: "x\n‮`<b>" });
    assert.equal(whyWaiting(t, [t, T(2)]), "Waiting for #2.");
  });
});

// ── Runway 134, part 2 ──
import { plainTitle, readOtherRepoBlockers, readWaiting, ringOnce, waitingLines, waitingReply, type RawIssue } from "../src/ticket-graph.ts";
import { waitingCommand } from "../src/agent.ts";
import { waitingLines as screenLines } from "../harbor-app/agents.js";

const R = "o/harbor-edge";
const I = (number: number, body: string, extra: Partial<RawIssue> = {}): RawIssue => ({ number, state: "open", title: `t${number}`, body, labels: [{ name: "train" }, { name: "ready" }], ...extra });
/** A fake GitHub: path → answer, or a thrown error. */
const fake = (routes: Record<string, unknown>, log: string[] = []) => async (path: string) => {
  log.push(path);
  const hit = routes[path.replace(/&page=\d+/, "")] ?? routes[path];
  if (hit instanceof Error) throw hit;
  if (hit === undefined && path.includes("/pulls?")) return [];
  if (hit === undefined) throw new Error(`GitHub GET ${path} → 404 Not Found`);
  return hit;
};
const LIST = `/repos/${R}/issues?state=open&labels=train&per_page=100`;

describe("part 2: reading", () => {
  test("'Depends on: none' waits for nothing, and looks nothing up", async () => {
    const log: string[] = [];
    const r = await readWaiting(fake({ [LIST]: [I(1, "Depends on: none")] }, log), [R]);
    assert.equal(r.rows[0].line, "Ready: it starts when a slot is free.");
    assert.equal(log.length, 2); // the list and the pull requests
  });
  test("a blocker is looked up: open waits, completed is done, not planned is dropped, 404 is missing, outage is unread", async () => {
    const r = await readWaiting(fake({
      [LIST]: [I(1, "Depends on: #10"), I(2, "Depends on: #11"), I(3, "Depends on: #12"), I(4, "Depends on: #13"), I(5, "Depends on: #14")],
      [`/repos/${R}/issues/10`]: { number: 10, state: "open" }, [`/repos/${R}/issues/11`]: { number: 11, state: "closed", state_reason: "completed" },
      [`/repos/${R}/issues/12`]: { number: 12, state: "closed", state_reason: "not_planned" }, [`/repos/${R}/issues/14`]: new Error("GitHub GET → 502"),
    }), [R]);
    assert.deepEqual(r.rows.map((x) => x.line), ["Waiting for #10.", "Ready: it starts when a slot is free.", "Needs a person: blocker #12 was dropped.", "Needs a person: blocker #13 does not exist.", "Could not read #14, so it is not known what it waits for."]);
    assert.equal(r.alerts.length, 2);
  });
  test("a blocker in the other repo is looked up there, or said to be unread", async () => {
    const r = await readWaiting(fake({
      [LIST]: [I(1, "Depends on: o/other#7"), I(2, "Depends on: elsewhere/x#7"), I(3, "Depends on: #7")],
      [`/repos/o/other/issues/7`]: { number: 7, state: "open" }, [`/repos/${R}/issues/7`]: { number: 7, state: "closed", state_reason: "completed" },
      [`/repos/o/other/issues?state=open&labels=train&per_page=100`]: [],
    }), [R, "o/other"]);
    const mine = r.rows.filter((x) => x.repo === R);
    assert.deepEqual(mine.map((x) => x.line), ["Waiting for o/other#7.", "Could not read elsewhere/x#7, so it is not known what it waits for.", "Ready: it starts when a slot is free."]);
  });
  test("part 1 fault: owner/repo#12 is not #12 here", () => {
    assert.deepEqual(readBlockedBy("Depends on: o/other#12, #3"), [3]);
    assert.deepEqual(readOtherRepoBlockers("Depends on: o/other#12, #3"), [{ repo: "o/other", number: 12 }]);
    assert.deepEqual(readOtherRepoBlockers(undefined), []);
  });
  test("a private task has no title; a title with odd characters is one plain line", async () => {
    const r = await readWaiting(fake({ [LIST]: [I(1, "", { title: "a\n@bob `x` <b>‮" }), I(2, "")] }), [R], (_r, n) => n === 2);
    assert.equal(r.rows[0].title, "a @​bob x b"); assert.equal(r.rows[1].title, null);
    assert.equal(Array.from(plainTitle("😀".repeat(80))!).length, 50);
    assert.equal(plainTitle("   "), null); assert.equal(plainTitle(5), null);
  });
  test("a started issue is not listed, but still blocks its dependants", async () => {
    const r = await readWaiting(fake({ [LIST]: [I(1, "", { labels: [{ name: "train" }, { name: "building" }] }), I(2, "Depends on: #1")] }), [R]);
    assert.deepEqual(r.rows.map((x) => [x.number, x.line]), [[2, "Waiting for #1."]]);
  });
  test("a circle and a self-block are told, with numbers only", async () => {
    const r = await readWaiting(fake({ [LIST]: [I(1, "Depends on: #2", { title: "SECRET" }), I(2, "Depends on: #1"), I(3, "Depends on: #3")] }), [R]);
    assert.equal(r.alerts.length, 2);
    assert.ok(r.alerts.every((a) => !/SECRET/.test(a)));
  });
});

describe("part 2: could not read is not nothing", () => {
  test("GitHub down: blind, and the reply says could not read", async () => {
    const r = await readWaiting(fake({ [LIST]: new Error("GitHub GET → 503") }), [R]);
    assert.deepEqual(r.blind, [R]); assert.deepEqual(r.rows, []);
    assert.match(waitingReply(r), /^Could not read harbor-edge on GitHub\. So it is not known/);
    assert.doesNotMatch(waitingReply(r), /Nothing is waiting/);
  });
  test("a reply that is not a list is blind, not empty", async () => assert.deepEqual((await readWaiting(fake({ [LIST]: { message: "rate limited" } }), [R])).blind, [R]));
  test("read and empty is its own answer; empty input too", async () => {
    assert.match(waitingReply(await readWaiting(fake({ [LIST]: [] }), [R])), /^Nothing is waiting/);
    assert.deepEqual((await readWaiting(fake({}), [])), { rows: [], blind: [], alerts: [] });
  });
  test("one repo blind, one read: both said, at most 14 lines", async () => {
    const many = Array.from({ length: 30 }, (_, i) => I(i + 1, ""));
    const text = waitingReply(await readWaiting(fake({ [LIST]: many, [`/repos/o/b/issues?state=open&labels=train&per_page=100`]: new Error("x") }), [R, "o/b"]));
    assert.equal(text.split("\n").length, 14); assert.match(text, /and 18 more\.\nCould not read b on GitHub\./);
  });
  test("a body that is not text is unread, not ready", () => {
    const r = waitingLines(R, [I(1, 5 as never)], new Map());
    assert.match(r.rows[0].line, /^Could not read its description/);
  });
  test("100 on a page keeps reading; five full pages is too many to read, said so", async () => {
    const page = Array.from({ length: 100 }, (_, i) => I(i + 1, ""));
    assert.equal((await readWaiting(fake({ [LIST]: page }), [R])).blind.length, 1);
  });
});

describe("part 2: ringing once", () => {
  const store = () => { const m = new Map<string, string>(); return { m, get: async (k: string) => m.get(k), put: async (k: string, v: string) => { m.set(k, v); } }; };
  test("two events at once ring once; a restart does not ring again; a new problem rings", async () => {
    const s = store(), memo = {}, rung: string[] = [];
    const ring = async (b: string) => { await Promise.resolve(); rung.push(b); };
    await Promise.all([ringOnce(memo, s, ["a: #1"], ring), ringOnce(memo, s, ["a: #1"], ring)]);
    assert.equal(rung.length, 1);
    await ringOnce({}, s, ["a: #1"], ring); assert.equal(rung.length, 1); // restart: fresh memory, same store
    await ringOnce(memo, s, ["a: #1", "a: #2"], ring); assert.equal(rung.length, 2);
    await ringOnce(memo, s, [], ring); await ringOnce(memo, s, ["a: #1", "a: #2"], ring); assert.equal(rung.length, 3); // cleared, then back
  });
  test("a failed ring is tried again, and nothing is stored as rung", async () => {
    const s = store(), memo = {}; let n = 0;
    await assert.rejects(ringOnce(memo, s, ["x"], async () => { n++; throw new Error("down"); }));
    assert.equal(s.m.get("waiting:rung"), undefined);
    assert.equal(await ringOnce(memo, s, ["x"], async () => { n++; }), true); assert.equal(n, 2);
  });
  test("empty input rings nothing", async () => assert.equal(await ringOnce({}, store(), [], async () => { throw new Error("no"); }), false));
});

describe("part 2: the command and the screen", () => {
  test("waiting is a command by itself, from anyone, and talk is not", () => {
    assert.equal(waitingCommand("@LLD Agent waiting", "LLD Agent"), true); assert.equal(waitingCommand("[@LLD Agent](#member:x) Agent waiting"), true); assert.equal(waitingCommand("Why waiting?"), true);
    assert.equal(waitingCommand("we are waiting for the build"), false); assert.equal(waitingCommand(""), false);
  });
  test("the screen: not sent = nothing; null = could not read; empty = nothing waits; private = no title", () => {
    assert.equal(screenLines(undefined), null);
    assert.match(screenLines(null)![0].name, /could not read/);
    assert.match(screenLines({ rows: [], blind: [] })![0].name, /Nothing is waiting/);
    const l = screenLines({ rows: [{ repo: R, number: 4, title: null, line: "Waiting for #2." }], blind: ["o/b"] })!;
    assert.deepEqual([l[0].name, l[0].meta[1], l[1].tag], ["A private task", "Waiting for #2.", "Unread"]);
  });
});

describe("review: what has already started is not waiting", () => {
  test("an issue whose pull request is open is left out; one with no ready label is not called ready; needs-human is said", async () => {
    const t = { labels: [{ name: "train" }] };
    const r = await readWaiting(fake({ [LIST]: [I(1, ""), I(2, ""), I(3, "", t), I(4, "", { labels: [{ name: "train" }, { name: "needs-human" }] }), I(11, "")],
      [`/repos/${R}/pulls?state=open&per_page=100`]: [{ number: 90, body: "Closes #1", head: { ref: "x" } }, { number: 91, body: "", head: { ref: "claude/issue-2-a" } }] }), [R]);
    assert.deepEqual(r.rows.map((x) => [x.number, x.line.split(":")[0]]), [[3, "Not queued"], [4, "Needs a person"], [11, "Ready"]]);
    assert.deepEqual(r.blind, []);
  });
  test("unread pull requests are said beside the list, never hidden", async () => {
    const r = await readWaiting(fake({ [LIST]: [I(1, "")], [`/repos/${R}/pulls?state=open&per_page=100`]: new Error("502") }), [R]);
    assert.equal(r.rows.length, 1); assert.deepEqual(r.blind, [R]);
    assert.match(waitingReply(r), /Could not read harbor-edge/);
  });
});
