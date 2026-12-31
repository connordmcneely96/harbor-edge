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
