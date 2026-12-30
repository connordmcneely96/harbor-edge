// Runway 60 · the planning round asks the agents for real (src/planning-ask.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  askBody, askDue, askEnabled, askWindowMs, decide, firstAnswers, mergeAsked, parseAnswer, planningAskStep, plain, seatsFrom,
  type AskIO, type AskSeat, type AskState,
} from "../src/planning-ask.ts";
import { autopilotTick, type ReadySprint } from "../src/sprint-autopilot.ts";

const sprint: ReadySprint = { id: "sprint:1", title: "Idea", ready: true, stories: [{ id: "s1", title: "Do it", lane: "engine", moscow: "Must" }] };
const seats: AskSeat[] = [
  { engine: "gemini", memberId: "m-gem", name: "Gemini Agent" },
  { engine: "claude", memberId: "m-cla", name: "Claude" },
  { engine: "grok", memberId: "m-grk", name: "Grok Bot" },
];
const MIN = 60_000;

function fake(opts: { answers?: Record<string, string>; priv?: boolean; seats?: AskSeat[]; readFails?: boolean; postFails?: boolean } = {}) {
  const log = { questions: [] as string[], notes: [] as string[] };
  let state: AskState | null = null;
  const io: AskIO = {
    load: async () => (state ? structuredClone(state) : null),
    save: async (s) => { state = s ? structuredClone(s) : null; },
    postQuestion: async (b) => { log.questions.push(b); if (opts.postFails) throw new Error("lost"); return "root1"; },
    postNote: async (b) => { log.notes.push(b); },
    readAnswers: async () => { if (opts.readFails) throw new Error("down"); return { ...(opts.answers ?? {}) }; },
    seats: async () => opts.seats ?? seats,
    isPrivate: async () => !!opts.priv,
  };
  return { io, log, get state() { return state; }, set answers(a: Record<string, string>) { opts.answers = a; } };
}
const run = (io: AskIO, now: number, setting: string | null = "on") => planningAskStep(io, { setting, sprint, now });

describe("setting", () => {
  test("off by default, on only when set, never for a private Space", () => {
    assert.equal(askEnabled(undefined, false), false);
    assert.equal(askEnabled("", false), false);
    assert.equal(askEnabled("off", false), false);
    assert.equal(askEnabled("ON", false), true);
    assert.equal(askEnabled("on", true), false);
  });
  test("window: default 20 minutes, junk gives the default, capped", () => {
    assert.equal(askWindowMs(undefined), 20 * MIN);
    assert.equal(askWindowMs("abc"), 20 * MIN);
    assert.equal(askWindowMs("-5"), 20 * MIN);
    assert.equal(askWindowMs("0"), 20 * MIN);
    assert.equal(askWindowMs("5"), 5 * MIN);
    assert.equal(askWindowMs("99999"), 120 * MIN);
  });
});

describe("reading an answer", () => {
  test("fixed shape is read; prose and bold kinds too", () => {
    const r = parseAnswer("claude", "Here is my plan:\n1. code: add the thing\n2) **check** - test the thing\n- Spec | write it up");
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.plan.tasks.map((t) => t.kind), ["code", "check", "spec"]);
  });
  test("broken answers are named: empty, no shape, more than five, non-string", () => {
    for (const b of ["", "   ", "just words, no list", undefined, 42, null]) assert.equal(parseAnswer("grok", b).ok, false);
    const six = Array.from({ length: 6 }, (_, i) => `${i + 1}. code: task ${i}`).join("\n");
    const r = parseAnswer("grok", six);
    assert.ok(!r.ok && /more than 5/.test(r.reason));
  });
  test("odd characters: mentions, markup, control and bidi characters are stripped", () => {
    const r = parseAnswer("gemini", "1. code: @everyone ping ‮<b>x</b> `rm`\u0000 [a](b)\r\n");
    assert.ok(r.ok);
    if (r.ok) { const t = r.plan.tasks[0]!.text; assert.ok(!/[@<>`‮\u0000[\]]/.test(t), t); }
    assert.equal(plain("Gém​ini\n@Agent"), "Gém ini Agent");
  });
  test("a very long line is cut", () => {
    const r = parseAnswer("gemini", `1. code: ${"x".repeat(5000)}`);
    assert.ok(r.ok && r.plan.tasks[0]!.text.length <= 160);
  });
  test("a task of only punctuation is not a task", () => {
    assert.equal(parseAnswer("gemini", "1. code: !!!").ok, false);
  });
});

describe("merging", () => {
  test("two equal tasks become one; owner from the routing table", () => {
    const m = mergeAsked([
      { engine: "claude", tasks: [{ kind: "code", text: "Add the Widget!" }] },
      { engine: "grok", tasks: [{ kind: "code", text: "add the widget" }, { kind: "spec", text: "Write spec" }] },
    ]);
    assert.equal(m.length, 2);
    const w = m.find((t) => t.kind === "code")!;
    assert.equal(w.owner, "claude");
    assert.deepEqual(w.proposers, ["claude", "grok"]);
    assert.equal(m.find((t) => t.kind === "spec")!.owner, "grok");
  });
  test("unknown kind and a tie go to a person", () => {
    const m = mergeAsked([
      { engine: "claude", tasks: [{ kind: "wizardry", text: "Do magic" }, { kind: "code", text: "Same words" }] },
      { engine: "grok", tasks: [{ kind: "research", text: "same words" }] },
    ]);
    assert.equal(m[0]!.owner, "person");
    assert.match(m[0]!.reason, /unknown kind/);
    assert.equal(m[1]!.owner, "person");
    assert.match(m[1]!.reason, /tie/);
  });
  test("empty input", () => {
    assert.deepEqual(mergeAsked([]), []);
    const r = decide([], {});
    assert.equal(r.tasks.length, 0);
  });
});

describe("the round", () => {
  const answers = {
    "m-gem": "1. research: look at prior art\n2. code: build the widget",
    "m-cla": "1. code: Build the widget\n2. check: verify",
    "m-grk": "1. spec: write the spec\n2. code: wire it",
  };
  test("three answers give one merged plan with every task owned; nothing is posted twice", async () => {
    const f = fake({ answers });
    assert.deepEqual((await run(f.io, 0)).kind, "waiting");
    assert.equal(f.log.questions.length, 1);
    const q = f.log.questions[0]!;
    for (const s of seats) assert.ok(q.includes(`@${s.name}`));
    const out = await run(f.io, 1 * MIN); // all three answered: no need to wait
    assert.equal(out.kind, "round");
    if (out.kind !== "round") return;
    assert.equal(out.round.tasks.length, 5); // research, code(merged), check, spec, wire
    assert.ok(out.round.tasks.every((t) => !!t.owner));
    assert.equal(f.log.notes.length, 1);
    assert.equal(out.round.mergedPlan?.stop, "plan");
    // asked again later (same call, restart): still one question, one note, same round
    const again = await run(f.io, 2 * MIN);
    assert.equal(again.kind, "round");
    assert.equal(f.log.questions.length, 1);
    assert.equal(f.log.notes.length, 1);
  });
  test("a broken answer is named and left out; silence from one still gives a plan", async () => {
    const f = fake({ answers: { "m-gem": "I think we should vibe", "m-cla": "1. code: build it" } });
    await run(f.io, 0);
    assert.equal((await run(f.io, 19 * MIN)).kind, "waiting"); // before the limit
    const out = await run(f.io, 20 * MIN); // exactly at the limit counts as late
    assert.equal(out.kind, "round");
    const note = f.log.notes[0]!;
    assert.match(note, /Gemini Agent: couldn't read the answer/);
    assert.match(note, /Grok Bot: no answer/);
    if (out.kind === "round") assert.equal(out.round.tasks.length, 1);
  });
  test("no answers at all: the fixed plan, and it says so; two events at once ask once", async () => {
    const f = fake({ answers: {} });
    const [a, b] = await Promise.all([run(f.io, 0), run(f.io, 0)]);
    assert.ok(a.kind === "waiting" && b.kind === "waiting");
    assert.equal(f.log.questions.length, 1);
    const out = await run(f.io, 21 * MIN);
    assert.equal(out.kind, "fixed");
    assert.match(f.log.notes[0]!, /fixed plan/);
    assert.equal((await run(f.io, 22 * MIN)).kind, "fixed");
    assert.equal(f.log.notes.length, 1);
  });
  test("restart in the middle asks nobody twice, even when the post's answer was lost", async () => {
    const f = fake({ answers: {}, postFails: true });
    assert.equal((await run(f.io, 0)).kind, "waiting");
    assert.equal((await run(f.io, 1 * MIN)).kind, "waiting"); // new process, same stored state
    assert.equal(f.log.questions.length, 1);
    assert.equal((await run(f.io, 21 * MIN)).kind, "fixed");
  });
  test("answers that cannot be read at the limit give the fixed plan", async () => {
    const f = fake({ readFails: true });
    await run(f.io, 0);
    assert.equal((await run(f.io, 20 * MIN)).kind, "fixed");
  });
  test("off, private Space and no seated agent ask nobody", async () => {
    const off = fake();
    assert.equal((await run(off.io, 0, null)).kind, "off");
    const priv = fake({ priv: true });
    assert.equal((await run(priv.io, 0)).kind, "off");
    const none = fake({ seats: [] });
    assert.equal((await run(none.io, 0)).kind, "fixed");
    for (const f of [off, priv, none]) assert.equal(f.log.questions.length, 0);
  });
  test("answers that are only unknown kinds fall back to the fixed plan", async () => {
    const f = fake({ answers: { "m-cla": "1. wizardry: magic" } });
    await run(f.io, 0);
    assert.equal((await run(f.io, 20 * MIN)).kind, "fixed");
  });
  test("a seat's later or foreign messages are not its answer", () => {
    const got = firstAnswers([
      { authorId: "person", body: "1. code: x" },
      { authorId: "m-cla", body: "1. code: first" },
      { authorId: "m-cla", body: "1. code: second" },
      { authorId: "m-grk", body: "gone", deleted: true },
    ], ["m-cla", "m-grk"]);
    assert.deepEqual(got, { "m-cla": "1. code: first" });
  });
  test("nothing starts: the round only holds claims after a person-approved sprint, and merges nothing", async () => {
    const f = fake({ answers });
    await run(f.io, 0);
    const out = await run(f.io, 1);
    assert.equal(out.kind, "round");
    if (out.kind !== "round") return;
    assert.equal(out.round.prUrls.length, 0);
    assert.equal(out.round.claims.length, 0);
    const tick = autopilotTick({ paused: false, openByLane: { engine: 0, ui: 0 }, maxOpenPerLane: 2, readySprints: [sprint], round: out.round, now: 5 });
    assert.notEqual(tick.kind, "start_round");
  });
});

describe("helpers", () => {
  test("seats from members: agents only, odd names cleaned", () => {
    const s = seatsFrom([
      { id: "p", displayName: "Gemini Fan", kind: "person" },
      { id: "g", displayName: "Gemini @Agent\n", kind: "agent" },
      { id: "a", displayName: "Gemini Antigravity", kind: "agent" },
      { id: "c", displayName: "Claude", agentKind: "claude" },
    ]);
    assert.deepEqual(s.map((x) => [x.engine, x.memberId, x.name]), [["gemini", "g", "Gemini Agent"], ["claude", "c", "Claude"]]);
    assert.ok(!askBody("x\n@all", s).includes("@all"));
  });
  test("askDue: edge of the limit is late; everyone answered is early", () => {
    const st = { deadline: 100, seats };
    assert.equal(askDue(st, 0, 99), false);
    assert.equal(askDue(st, 0, 100), true);
    assert.equal(askDue(st, 3, 1), true);
    assert.equal(askDue({ deadline: 100, seats: [] }, 0, 1), false);
  });
});

test("the question mentions each agent by id, and wakes them: a plain @name reaches nobody", async () => {
  const seats = [{ engine: "grok" as const, memberId: "g1", name: "Chief of Staff - Grok" }];
  assert.ok(askBody("an idea", seats).includes("[@Chief of Staff - Grok](#member:g1)"));
  const { IntakeBrain } = await import("../src/intake.ts");
  const woke: unknown[] = [], self: any = { env: {}, digestSpace: async () => "team", harbor: async () => ({ message: { id: "m1" }, invocations: [{ id: "i1" }] }), wakeFor: async (x: unknown[]) => void woke.push(...x) };
  const io = (IntakeBrain.prototype as any).askIO.call(self);
  assert.equal(await io.postQuestion("q"), "m1"); assert.deepEqual(woke, [{ id: "i1" }]);
});
