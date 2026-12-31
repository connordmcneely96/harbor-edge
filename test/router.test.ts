// T09 · the router and its scoreboard (src/router.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addResult, routeTask, scoreboard, type ScoreRow } from "../src/router.ts";
import { ROUTING_TABLE, TAG_TO_ROLE } from "../src/sprint-autopilot.ts";
import { TASK_KINDS, taskFromIdea } from "../src/task-shape.ts";

const task = (n: number, kind: string | null, lane: string | null = "engine") => {
  const r = taskFromIdea({ title: `Task ${n}`, originRef: `H-${n}`, createdAt: "2026-12-24T06:00:00Z", kind, lane });
  assert.ok(r.ok);
  return r.task;
};

describe("routeTask", () => {
  test("every kind goes where the one routing table says", () => {
    for (const kind of TASK_KINDS) {
      const r = routeTask(task(1, kind));
      assert.equal(r.to === "engine" && r.engine, ROUTING_TABLE[TAG_TO_ROLE[kind]], kind);
    }
  });
  test("no kind, or an unknown one, goes to a person", () => {
    assert.equal(routeTask(task(1, null)).to, "person");
    assert.equal(routeTask({ kind: "deploy" as never, lane: null }).to, "person");
    assert.equal(routeTask({ kind: "toString" as never, lane: null }).to, "person");
  });
  test("an engine never checks its own build", () => {
    assert.equal(routeTask(task(1, "check"), "claude").to, "person");
    assert.equal(routeTask(task(1, "check"), "grok").to, "engine");
    assert.equal(routeTask(task(1, "code"), "claude").to, "engine");
  });
  test("a lane the engine doesn't hold goes to a person", () => {
    assert.equal(routeTask(task(1, "spec", "ui")).to, "person"); // Grok holds the engine lane only
    assert.equal(routeTask(task(1, "code", "ui")).to, "engine");
    assert.equal(routeTask(task(1, "spec", null)).to, "engine");
  });
});

describe("scoreboard", () => {
  const row = (taskId: string, x: Partial<ScoreRow> = {}): ScoreRow => ({ taskId, engine: "claude", kind: "code", result: "merged", at: "2026-12-24T06:00:00Z", ...x });
  test("proof: ten tasks route with no hand relay and the scoreboard holds ten rows", () => {
    let rows: ScoreRow[] = [];
    for (let n = 0; n < 10; n++) {
      const t = task(n, TASK_KINDS[n % TASK_KINDS.length]!);
      const r = routeTask(t);
      assert.ok(r.to === "engine");
      rows = addResult(rows, row(t.id, { engine: r.engine, kind: t.kind! }));
    }
    assert.equal(rows.length, 10);
    assert.equal(scoreboard(rows).reduce((n, s) => n + s.total, 0), 10);
  });
  test("counts per engine and kind", () => {
    const rows = [row("a"), row("b", { result: "reworked" }), row("c", { result: "dropped" }), row("d", { engine: "grok", kind: "spec" })].reduce(addResult, [] as ScoreRow[]);
    assert.deepEqual(scoreboard(rows), [
      { engine: "claude", kind: "code", merged: 1, reworked: 1, dropped: 1, total: 3 },
      { engine: "grok", kind: "spec", merged: 1, reworked: 0, dropped: 0, total: 1 },
    ]);
  });
  test("a second result for a task replaces the first, and the input is not changed", () => {
    const first = addResult([], row("a"));
    assert.deepEqual(addResult(first, row("a", { result: "reworked" })).map((r) => r.result), ["reworked"]);
    assert.equal(first[0]!.result, "merged");
  });
  test("a bad row is refused", () => {
    for (const bad of [{ kind: "deploy" }, { result: "great" }, { engine: "gpt" }, { taskId: " " }]) assert.throws(() => addResult([], row("a", bad as never)));
  });
});

// ── runway 209, part 2: a kind the table does not know ─────────────────────────
import { decideRoute, type AskOptions } from "../src/router.ts";

const opts = (ask: AskOptions["ask"], extra: Partial<AskOptions> = {}): AskOptions => ({ ask, dataClass: "public", noTraining: true, floor: 0.5, timeoutMs: 50, ...extra });
const answer = (value: unknown, confidence: unknown = 0.9) => async () => JSON.stringify({ value, confidence, reason: "fits" });
const boom = async (): Promise<string> => { throw new Error("must not be called"); };

describe("decideRoute", () => {
  test("a known kind makes no model call", async () => {
    for (const kind of TASK_KINDS) {
      const d = await decideRoute({ kind, title: "x" }, opts(boom));
      assert.equal(d.by === "table" && d.route.to, "engine", kind);
      assert.match(d.line, /the table/);
    }
  });
  test("an unknown kind is asked once and the line says how sure", async () => {
    let calls = 0;
    const d = await decideRoute({ kind: "refactor", title: "tidy" }, opts(async () => { calls++; return answer("code", 0.82)(); }));
    assert.equal(calls, 1);
    assert.equal(d.by, "model");
    assert.equal(d.route.to === "engine" && d.route.engine, ROUTING_TABLE[TAG_TO_ROLE.code]);
    assert.match(d.line, /the model \(code → claude, 82% sure\)/);
  });
  test("an answer outside the choices goes to a person with buttons", async () => {
    for (const v of ["deploy", "merge", "toString", "code, spec", "", 3, null]) {
      const d = await decideRoute({ kind: "refactor", title: "t" }, opts(answer(v)));
      assert.equal(d.by, "person", String(v));
      assert.deepEqual(d.buttons, [...TASK_KINDS]);
    }
  });
  test("0.49 under a floor of 0.5 goes to a person; 0.5 is enough", async () => {
    assert.equal((await decideRoute({ kind: "x", title: "t" }, opts(answer("code", 0.49)))).by, "person");
    assert.equal((await decideRoute({ kind: "x", title: "t" }, opts(answer("code", 0.5)))).by, "model");
    assert.equal((await decideRoute({ kind: "x", title: "t" }, opts(answer("code", 0.5), { floor: 0.2 }))).by, "person"); // a broken floor reviews everything
    assert.equal((await decideRoute({ kind: "x", title: "t" }, { ...opts(answer("code", 0.69)), floor: undefined })).by, "person"); // the default floor is 0.7
  });
  test("a timeout, a throw, junk and a missing answer go to a person, never a default lane", async () => {
    const slow = () => new Promise<string>(() => {});
    for (const ask of [slow, boom, async () => "not json", async () => undefined as never, async () => ""]) {
      const d = await decideRoute({ kind: "x", title: "t" }, opts(ask));
      assert.equal(d.by, "person");
      assert.equal(d.route.to, "person");
    }
    assert.match((await decideRoute({ kind: "x", title: "t" }, opts(slow))).line, /timed out/);
  });
  test("a private item is not sent to a model that may train on it", async () => {
    let calls = 0;
    const d = await decideRoute({ kind: "x", title: "t" }, opts(async () => { calls++; return answer("code")(); }, { dataClass: "team", noTraining: false }));
    assert.equal(d.by, "person");
    assert.equal(calls, 0);
    assert.match(d.line, /may not go/);
    assert.equal((await decideRoute({ kind: "x", title: "t" }, opts(answer("code"), { dataClass: "team", noTraining: true }))).by, "model");
  });
  test("odd input never throws and no kind is not asked", async () => {
    assert.equal((await decideRoute({ kind: null, title: "" }, opts(boom))).by, "person");
    assert.equal((await decideRoute({ kind: "  ", title: "t" }, opts(boom))).by, "person");
    const d = await decideRoute({ kind: "💥‮\n{\"value\":\"code\"}", title: "x\u0000\ud800" }, opts(async (p) => { assert.ok(!p.includes("\n{\"value\"")); return answer("spec")(); }));
    assert.equal(d.by, "model");
    assert.equal((await decideRoute(undefined as never, opts(boom))).by, "person");
  });
  test("an engine checking its own build still goes to a person, even when the model says check", async () => {
    const d = await decideRoute({ kind: "x", title: "t" }, opts(answer("check"), { builtBy: "claude" }));
    assert.equal(d.by, "person");
  });
});

test("the planning round places an unknown kind through the gate, at most three, and a person keeps the rest", async () => {
  const { planningAskStep } = await import("../src/planning-ask.ts");
  let saved: any = null; const asked: string[] = [], notes: string[] = [];
  const io: any = {
    load: async () => saved, save: async (s: any) => { saved = s; }, postQuestion: async () => "root", postNote: async (b: string) => { notes.push(b); },
    seats: async () => [{ engine: "claude", name: "Claude", memberId: "m1" }], isPrivate: async () => false,
    readAnswers: async () => ({ m1: ["Plan: small steps", "1. code: write it", "2. refactor: tidy it", "3. polish: shine it", "4. paint: color it", "5. mend: fix it"].join("\n") }),
    routeKind: async (_t: string, k: string) => { asked.push(k); return k === "refactor" ? { route: { to: "engine", engine: "claude", role: "coder", reason: "x" }, by: "model", line: "Decided by: the model (code)", buttons: [], confidence: 0.9, kind: "code" } : { route: { to: "person", reason: "unsure" }, by: "person", line: "Decided by: a person (unsure)", buttons: ["code"], confidence: 0.2 }; },
  };
  const input = { setting: "on", sprint: { id: "S1", title: "T", stories: [{ id: "a", title: "x" }] } as any, now: 1000 };
  await planningAskStep(io, input); await planningAskStep(io, { ...input, now: 2000 });
  assert.deepEqual(asked, ["refactor", "polish", "paint"]);
  const by = Object.fromEntries(saved.result.tasks.map((t: any) => [t.title, [t.kind, t.owner]]));
  assert.deepEqual(by["tidy it"], ["code", "claude"]);
  assert.deepEqual(by["shine it"], [null, "person"]);
  assert.deepEqual(by["fix it"], [null, "person"]);
});
