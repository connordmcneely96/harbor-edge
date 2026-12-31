// The foreman hands out typed work (runway 23, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foremanCommand } from "../src/agent.ts";
import { advance, foremanTick, runForeman, seat, ensureForeman, type ForemanHost, type ForemanOp } from "../src/foreman.ts";
import { applyResult, handBack, jobProblem, plan, planProblem, resultProblem, start, stateOf, liveState, DEFAULT_LEASE_MS, type Job, type Plan } from "../src/foreman.ts";

const made = (extra: Record<string, unknown> = {}): Plan => {
  const r = plan({ id: "r1", goal: "add a thing", ...extra });
  assert.ok(r.ok, r.ok ? "" : r.refused);
  return r.plan;
};
const job = (p: Plan, kind: string): Job => p.jobs.find((j) => j.kind === kind)!;
const GOOD = {
  scout: { findings: "f", source: "https://x.test/a" },
  spec: { spec: "s", source: "https://x.test/a" },
  build: { patch: "diff", source: "src/a.ts", proof: "npm test: 12 passed" },
  check: { verdict: "pass", source: "src/a.ts", proof: "ran it", by: "claude" },
  report: { text: "done", source: "src/a.ts" },
};
/** Run the whole plan through start + applyResult. */
const runAll = (p0: Plan, now = 1000): Plan => {
  let p = p0;
  for (const k of ["scout", "spec", "build", "check", "report"] as const) {
    const s = start(p, job(p, k).id, now); assert.ok(s.ok, s.ok ? "" : s.why); p = s.plan;
    const a = applyResult(p, job(p, k).id, GOOD[k], now); assert.equal(a.verdict, "accepted", a.missing.join()); p = a.plan;
  }
  return p;
};

describe("plan", () => {
  test("five jobs in order, each waiting for the one before", () => {
    const p = made();
    assert.deepEqual(p.jobs.map((j) => j.kind), ["scout", "spec", "build", "check", "report"]);
    assert.deepEqual(p.jobs.map((j) => j.needs.length), [0, 1, 1, 1, 1]);
    assert.equal(job(p, "build").needs[0], job(p, "spec").id);
    assert.equal(job(p, "check").needs[0], job(p, "build").id);
  });
  test("checking never goes to the builder", () => {
    const p = made({ engines: { build: ["grok"], check: ["grok", "claude"] } });
    assert.equal(job(p, "build").assignee, "grok");
    assert.equal(job(p, "check").assignee, "claude");
    assert.deepEqual(job(p, "check").avoid, ["grok"]);
  });
  test("when only the builder could check, a person has the check", () => {
    const p = made({ engines: { build: ["grok"], check: ["grok"] } });
    assert.equal(job(p, "check").state, "person");
    assert.equal(job(p, "check").assignee, undefined);
    assert.match(job(p, "check").why!, /builder/);
  });
  test("empty and unreadable requests are refused, each for its own reason", () => {
    const reasons = [plan(undefined), plan(null), plan("x"), plan([]), plan({}), plan({ id: "a" }), plan({ id: "a", goal: "   " }), plan({ id: "  ", goal: "g" }), plan({ id: "a\nb", goal: "g" })]
      .map((r) => (r.ok ? "OK" : r.refused));
    assert.ok(!reasons.includes("OK"));
    assert.match(reasons[0]!, /could not read/);
    assert.match(reasons[5]!, /goal/);
    assert.match(reasons[7]!, /id/);
  });
  test("bad options are refused, not ignored", () => {
    for (const bad of [{ leaseMs: 0 }, { leaseMs: NaN }, { leaseMs: "5" }, { engines: "x" }, { engines: { nope: ["a"] } }, { engines: { build: "grok" } }, { engines: { build: [""] } }]) {
      assert.equal(plan({ id: "a", goal: "g", ...bad }).ok, false, JSON.stringify(bad));
    }
  });
  test("a name with odd characters is kept as the id and cannot break the status", () => {
    const id = "r<b>\u{1F600} \"q\" 'x' ; \\ %00 é";
    assert.equal(plan({ id: "r\u202e", goal: "g" }).ok, false); // control and format characters are refused
    const p = made({ id });
    assert.equal(job(p, "scout").id, `${id}:scout`);
    assert.ok(stateOf(p, 0).split("\n").length <= 8);
  });
});

describe("planProblem: a circle is refused", () => {
  test("a circle, a self-wait, an unknown wait and a duplicate id", () => {
    const p = made();
    const j = (i: number) => p.jobs[i]!;
    const circle: Plan = { ...p, jobs: p.jobs.map((x) => (x.kind === "scout" ? { ...x, needs: [j(4).id] } : x)) };
    assert.match(planProblem(circle).join(), /circle/);
    assert.match(stateOf(circle, 0), /^plan refused: circle/);
    assert.equal(start(circle, j(0).id, 0).ok, false);
    assert.match(planProblem({ ...p, jobs: p.jobs.map((x, i) => (i === 1 ? { ...x, needs: [x.id] } : x)) }).join(), /itself/);
    assert.match(planProblem({ ...p, jobs: p.jobs.map((x, i) => (i === 1 ? { ...x, needs: ["ghost"] } : x)) }).join(), /not in the plan/);
    assert.match(planProblem({ ...p, jobs: [...p.jobs, p.jobs[0]!] }).join(), /duplicate/);
  });
  test("a check with no build before it, or the builder as checker, is refused", () => {
    const p = made();
    const noBuild: Plan = { ...p, jobs: p.jobs.map((x) => (x.kind === "check" ? { ...x, needs: [job(p, "spec").id] } : x)) };
    assert.match(planProblem(noBuild).join(), /after a build/);
    const same: Plan = { ...p, jobs: p.jobs.map((x) => (x.kind === "check" ? { ...x, assignee: "grok" } : x)) };
    assert.match(planProblem(same).join(), /checker is the builder/);
  });
  test("a long chain is checked without blowing up", () => {
    const jobs: Job[] = Array.from({ length: 3000 }, (_, i) => ({ ...job(made(), "scout"), id: `n${i}`, needs: i ? [`n${i - 1}`] : [] }));
    assert.deepEqual(planProblem({ id: "x", jobs }), []);
  });
  test("not a plan at all is 'could not read', not empty", () => {
    for (const bad of [null, undefined, 5, {}, { jobs: "x" }]) assert.match(planProblem(bad).join(), /could not read/);
    assert.match(stateOf(null, 0), /could not read/);
  });
});

describe("jobProblem names every missing or wrong field", () => {
  test("a good job has none", () => assert.deepEqual(jobProblem(job(made(), "build")), []));
  test("all of them at once", () => {
    const p = jobProblem({ id: "", kind: "nope", needs: "x", avoid: [1], state: "?", tries: -1, seen: 1, leaseMs: 0, input: 3 });
    for (const f of ["id", "kind", "needs", "avoid", "state", "tries", "seen", "leaseMs", "input"]) assert.ok(p.some((x) => x.startsWith(f)), `${f} in ${p.join("|")}`);
  });
  test("unreadable is its own answer", () => {
    for (const bad of [null, undefined, "x", 3, []]) assert.match(jobProblem(bad)[0]!, /could not read/);
  });
  test("a running job needs its inputs; a queued one does not yet", () => {
    const b = job(made(), "build");
    assert.deepEqual(jobProblem(b), []);
    assert.deepEqual(jobProblem({ ...b, state: "running", startedAt: 1 }), ["input.spec: missing"]);
    assert.ok(jobProblem({ ...b, state: "running" }).some((x) => x.startsWith("startedAt")));
    assert.ok(jobProblem({ ...b, state: "person" }).some((x) => x.startsWith("why")));
  });
  test("resultProblem lists each missing output; whitespace is missing", () => {
    assert.deepEqual(resultProblem("build", { patch: " ", source: "", proof: null }), ["patch: missing", "source: missing", "proof: missing"]);
    assert.deepEqual(resultProblem("check", { ...GOOD.check, verdict: "maybe" }), ["verdict: must be pass or fail"]);
    for (const bad of [undefined, null, "x", []]) assert.match(resultProblem("scout", bad)[0]!, /could not be read/);
  });
});

describe("handBack", () => {
  const running = (kind: "build" | "check" = "build"): Job => {
    let p = made();
    for (const k of ["scout", "spec", "build"] as const) {
      if (k === kind) break;
      p = (start(p, job(p, k).id, 1) as { plan: Plan }).plan; p = applyResult(p, job(p, k).id, GOOD[k], 1).plan;
    }
    return job((start(p, job(p, kind).id, 5) as { plan: Plan }).plan, kind);
  };
  test("a build result with no proof goes back; the third failure goes to a person", () => {
    const noProof = { patch: "d", source: "s" };
    const a = handBack(running(), noProof, 10);
    assert.equal(a.verdict, "sent-back"); assert.deepEqual(a.missing, ["proof: missing"]); assert.equal(a.job.tries, 1);
    const b = handBack(a.job, { ...noProof, patch: "d2" }, 20);
    assert.equal(b.verdict, "sent-back"); assert.equal(b.job.tries, 2); assert.equal(b.job.startedAt, 20);
    const c = handBack(b.job, { ...noProof, patch: "d3" }, 30);
    assert.equal(c.verdict, "person"); assert.equal(c.job.state, "person"); assert.match(c.job.why!, /3 times/);
  });
  test("no source is not accepted either", () => {
    assert.equal(handBack(running(), { patch: "d", proof: "p" }).verdict, "sent-back");
  });
  test("the good result is accepted and kept", () => {
    const r = handBack(running(), GOOD.build, 50);
    assert.equal(r.verdict, "accepted"); assert.equal(r.job.state, "done"); assert.equal(r.job.doneAt, 50);
  });
  test("a result that comes twice counts once", () => {
    const bad = { patch: "d", source: "s" };
    const a = handBack(running(), bad, 10);
    const again = handBack(a.job, { source: "s", patch: "d" }, 11); // same content, other key order
    assert.equal(again.verdict, "ignored"); assert.equal(again.job, a.job); assert.equal(again.job.tries, 1);
    const withRid = handBack(a.job, { ...bad, rid: "e1" }, 12);
    assert.equal(withRid.job.tries, 2);
    assert.equal(handBack(withRid.job, { patch: "other", rid: "e1" }, 13).job, withRid.job);
  });
  test("a result for a job already done changes nothing", () => {
    const done = handBack(running(), GOOD.build, 50).job;
    for (const r of [GOOD.build, { patch: "other" }, null]) {
      const x = handBack(done, r, 60); assert.equal(x.verdict, "ignored"); assert.equal(x.job, done);
    }
  });
  test("a person's job and a job not handed out take no result", () => {
    const p = made();
    assert.equal(handBack(job(p, "build"), GOOD.build).verdict, "ignored");
    const person: Job = { ...job(p, "build"), state: "person", why: "x" };
    assert.equal(handBack(person, GOOD.build).job, person);
  });
  test("an unreadable result is sent back as unreadable, not as empty", () => {
    const circ: Record<string, unknown> = {}; circ.self = circ;
    for (const bad of [undefined, null, "x", 3]) {
      const r = handBack(running(), bad); assert.equal(r.verdict, "sent-back"); assert.match(r.missing[0]!, /could not be read/);
    }
    assert.equal(handBack(running(), circ).verdict, "sent-back"); // cannot be keyed, still does not throw
  });
  test("the checker is never the builder: that goes to a person at once", () => {
    const c = running("check");
    assert.deepEqual(c.avoid, ["grok"]);
    const r = handBack(c, { ...GOOD.check, by: " grok " }, 9);
    assert.equal(r.verdict, "person"); assert.equal(r.job.state, "person");
    assert.equal(handBack(c, { ...GOOD.check, by: "claude" }, 9).verdict, "accepted");
    assert.equal(handBack(c, { ...GOOD.check, by: "" }, 9).verdict, "sent-back");
  });
  test("applyResult: an unknown job changes nothing and says so", () => {
    const p = made();
    const r = applyResult(p, "ghost", GOOD.build);
    assert.equal(r.verdict, "unknown-job"); assert.equal(r.plan, p);
  });
  test("two events at once: the same result twice, in either order, ends the same", () => {
    const p = start(made(), job(made(), "scout").id, 1) as { plan: Plan };
    const bad = { findings: "f" };
    const one = applyResult(applyResult(p.plan, job(p.plan, "scout").id, bad, 2).plan, job(p.plan, "scout").id, bad, 2).plan;
    assert.equal(job(one, "scout").tries, 1);
    const good = applyResult(applyResult(p.plan, job(p.plan, "scout").id, GOOD.scout, 2).plan, job(p.plan, "scout").id, GOOD.scout, 3);
    assert.equal(good.verdict, "ignored"); assert.equal(job(good.plan, "scout").doneAt, 2);
  });
});

describe("start", () => {
  test("a job waits until what it needs is done, then gets that work as input", () => {
    const p = made();
    const early = start(p, job(p, "build").id, 1);
    assert.equal(early.ok, false); assert.match((early as { why: string }).why, /waits for/);
    const full = runAll(p);
    assert.equal(job(full, "build").input.spec, "s");
    assert.equal(job(full, "check").input.patch, "diff");
    assert.equal(job(full, "check").input.spec, "s");
    assert.match(String(job(full, "report").input.summary), /pass/);
    for (const j of full.jobs) assert.deepEqual(jobProblem(j), []);
  });
  test("refuses a bad time, an unknown job, or one already started", () => {
    const p = made(); const id = job(p, "scout").id;
    assert.equal(start(p, id, NaN).ok, false);
    assert.equal(start(p, "ghost", 1).ok, false);
    const s = start(p, id, 1) as { plan: Plan };
    assert.equal(start(s.plan, id, 2).ok, false);
  });
  test("survives a restart in the middle: plain JSON round trip", () => {
    let p = made(); p = (start(p, job(p, "scout").id, 1) as { plan: Plan }).plan;
    const back: Plan = JSON.parse(JSON.stringify(p));
    assert.deepEqual(back, p);
    assert.equal(applyResult(back, job(back, "scout").id, GOOD.scout, 2).verdict, "accepted");
  });
});

describe("stateOf", () => {
  test("fresh plan: one waiting for a worker, the rest for what comes before", () => {
    const s = stateOf(made(), 0);
    assert.match(s, /^5 jobs: 0 done, 0 running, 5 waiting, 0 a person's, 0 lost/);
    assert.match(s, /r1:scout ready to hand out/);
    assert.match(s, /r1:spec for r1:scout/);
  });
  test("running, done, person's each show up", () => {
    let p = made({ engines: { build: ["grok"], check: ["grok"] } });
    p = (start(p, job(p, "scout").id, 1) as { plan: Plan }).plan;
    p = applyResult(p, job(p, "scout").id, GOOD.scout, 2).plan;
    p = (start(p, job(p, "spec").id, 3) as { plan: Plan }).plan;
    const s = stateOf(p, 4);
    assert.match(s, /1 done, 1 running, 2 waiting, 1 a person's, 0 lost/);
    assert.match(s, /running: r1:spec \(claude\)/); assert.match(s, /person's: r1:check \(the only checker/); assert.match(s, /done: r1:scout/);
  });
  test("one lost job shows as lost, not as done, and what waits on it says so", () => {
    let p = made(); p = (start(p, job(p, "scout").id, 1000) as { plan: Plan }).plan;
    const s = stateOf(p, 1000 + DEFAULT_LEASE_MS + 1);
    assert.match(s, /0 done, 0 running, 4 waiting, 0 a person's, 1 lost/);
    assert.match(s, /lost: r1:scout/); assert.match(s, /done: none/); assert.match(s, /r1:spec for r1:scout \(lost\)/);
  });
  test("the clock at the edge of the lease: exactly the lease is still running", () => {
    let p = made(); p = (start(p, job(p, "scout").id, 1000) as { plan: Plan }).plan;
    const j = job(p, "scout");
    assert.equal(liveState(j, 1000 + DEFAULT_LEASE_MS), "running");
    assert.equal(liveState(j, 1000 + DEFAULT_LEASE_MS + 1), "lost");
  });
  test("a clock behind the start, or no clock, is 'could not tell', never lost and never running", () => {
    let p = made(); p = (start(p, job(p, "scout").id, 1000) as { plan: Plan }).plan;
    for (const now of [999, NaN]) {
      const s = stateOf(p, now);
      assert.match(s, /could not tell: r1:scout/); assert.match(s, /0 running, 4 waiting, 0 a person's, 0 lost/);
    }
  });
  test("a result that arrives late for a lost job still lands", () => {
    let p = made(); p = (start(p, job(p, "scout").id, 1000) as { plan: Plan }).plan;
    p = applyResult(p, job(p, "scout").id, GOOD.scout, 1000 + 2 * DEFAULT_LEASE_MS).plan;
    assert.match(stateOf(p, 1000 + 2 * DEFAULT_LEASE_MS), /1 done.* 0 lost/);
  });
  test("everything done", () => {
    assert.match(stateOf(runAll(made()), 2000), /^5 jobs: 5 done, 0 running, 0 waiting, 0 a person's, 0 lost/);
  });
  test("an empty plan says so", () => assert.equal(stateOf({ id: "x", jobs: [] }, 0), "no jobs in the plan"));
  test("at most eight lines, whatever the names and however many jobs", () => {
    const base = job(made(), "scout");
    const jobs: Job[] = Array.from({ length: 200 }, (_, i) => ({ ...base, id: `a\n${"é".repeat(500)}\r\n${i}`, state: i % 2 ? "person" : "queued", why: "w\nx" + "y".repeat(300) } as Job));
    const s = stateOf({ id: "x", jobs }, 0);
    assert.ok(s.split("\n").length <= 8, s);
    assert.match(s, /\+\d+ more/);
    assert.ok(Math.max(...s.split("\n").map((l) => l.length)) < 260);
  });
});

test("review: the builder can't check its own work under another spelling", () => {
  const p = made({ engines: { build: ["grok"], check: ["Grok ", "claude"] } });
  assert.equal(job(p, "check").assignee, "claude");
  const c: Job = { ...job(p, "check"), state: "running", startedAt: 1, input: { patch: "p", spec: "s" } };
  for (const by of ["Grok", " GROK", "gr\u200bok"]) assert.equal(handBack(c, { ...GOOD.check, by }).verdict, "person", by);
  assert.equal(handBack(c, GOOD.check).verdict, "accepted");
});

// ── Part 2 ──────────────────────────────────────────────────────────────────
type TMsg = { id: string; authorId: string; offset: number; body: string };
const AGENTS = [{ id: "g", name: "Gemini Agent" }, { id: "c", name: "Claude" }, { id: "k", name: "Grok Bot" }];
function world(file = ":memory:", shared?: { thread: TMsg[]; posts: string[] }) {
  const db = new DatabaseSync(file);
  const w = { thread: shared?.thread ?? ([] as TMsg[]), posts: shared?.posts ?? ([] as string[]), paused: false, priv: false as boolean | null, agents: AGENTS as typeof AGENTS | null, loop: false as boolean | null, readable: true, postFails: false };
  const h: ForemanHost = {
    sql: { exec: (q: string, ...b: unknown[]) => { const st = db.prepare(q); const out = /^\s*select/i.test(q) ? (st.all(...(b as never[])) as Record<string, unknown>[]) : (st.run(...(b as never[])), []); return { toArray: () => out }; } },
    paused: async () => w.paused, isPrivate: async () => { if (w.priv === null) throw new Error("x"); return w.priv; },
    agents: async () => w.agents, loopStopped: async () => w.loop, thread: async () => (w.readable ? w.thread : null),
    post: async (_s, _r, body) => { if (w.postFails) return null; w.posts.push(body); const id = "m" + w.posts.length; w.thread.push({ id, authorId: "me", offset: w.thread.length + 1, body }); return id; },
  };
  return { w, h, db };
}
const PERSON = { id: "p", name: "Ann", agent: false }, AT = { spaceId: "S", rootId: "R" };
const say = (h: ForemanHost, op: ForemanOp, who = PERSON, at = AT, now = 1000) => runForeman(h, op, at, who, now);
const planId = (t: string) => /Plan `([a-z0-9]+)`/.exec(t)![1]!;
const reply = (w: ReturnType<typeof world>["w"], by: string, body: Record<string, unknown> | string) => w.thread.push({ id: "a" + w.thread.length, authorId: by, offset: w.thread.length + 1, body: typeof body === "string" ? body : "done\n```json\n" + JSON.stringify(body) + "\n```" });
const started = async (x = world()) => { const t = await say(x.h, { op: "plan", request: "add a thing" }); const id = planId(t); await say(x.h, { op: "start", id }); return { ...x, id }; };

describe("foreman part 2: commands", () => {
  test("plan words are read; other talk is not", () => {
    assert.deepEqual(foremanCommand("@LLD Agent plan: add a thing", "LLD Agent"), { op: "plan", request: "add a thing" });
    assert.deepEqual(foremanCommand("[@LLD Agent](#member:x) Start plan `AB12` please".replace(" please", ""), "LLD Agent"), { op: "start", id: "ab12" });
    assert.deepEqual(foremanCommand("plans", ""), { op: "plans" });
    assert.deepEqual(foremanCommand("plan:", ""), { op: "plan", request: "" });
    for (const t of ["plan a party", "start plan", "what is the plan", "", "plans for tomorrow"]) assert.equal(foremanCommand(t, ""), null, t);
  });
  test("a plan answers with jobs in order and starts nothing", async () => {
    const x = world();
    const t = await say(x.h, { op: "plan", request: "add a thing" });
    assert.match(t, /1\. \*\*scout\*\* → gemini/); assert.match(t, /3\. \*\*build\*\* → grok/); assert.match(t, /never the builder/); assert.match(t, /Nothing starts until a person says `@LLD Agent start plan/);
    assert.equal(x.w.posts.length, 0);
    await foremanTick(x.h, 5000);
    assert.equal(x.w.posts.length, 0, "a proposed plan is never ticked into life");
  });
  test("empty input, odd input and a plan that can't be read start nothing", async () => {
    const x = world();
    for (const r of ["", "   \n\t", "\u0000\u200b"]) assert.match(await say(x.h, { op: "plan", request: r }), /Say what the plan is for/);
    assert.match(await say(x.h, { op: "plan", request: "x".repeat(1001) }), /longer than/);
    assert.deepEqual(x.db.prepare("select * from foreman_plans").all(), []);
    const ok = await started(x);
    x.db.prepare("update foreman_plans set plan = ?, status = 'proposed'").run("{not json");
    assert.match(await say(x.h, { op: "start", id: ok.id }), /can't be read.*Nothing was started/);
    x.db.prepare("update foreman_plans set plan = ?").run(JSON.stringify({ id: "z", jobs: [{ id: "a", kind: "check", needs: [] }] }));
    assert.match(await say(x.h, { op: "start", id: ok.id }), /can't be read/);
    assert.equal(x.w.posts.length, 1, "only the first start posted");
  });
  test("not on record, could not read and none are three answers", async () => {
    const x = world();
    assert.equal(await say(x.h, { op: "plans" }), "No open plans.");
    assert.match(await say(x.h, { op: "start", id: "nope" }), /not on record/);
    x.w.priv = null;
    const r = await say(x.h, { op: "plans" });
    assert.match(r, /Could not tell/); assert.doesNotMatch(r, /No open plans/);
    assert.match(await say(x.h, { op: "plan", request: "a" }), /Could not tell/);
  });
  test("one plan per thread, three open in all, stop frees a slot", async () => {
    const x = world();
    const a = planId(await say(x.h, { op: "plan", request: "one" }));
    assert.match(await say(x.h, { op: "plan", request: "again" }), /already has plan/);
    for (const r of ["r2", "r3"]) await say(x.h, { op: "plan", request: "x" }, PERSON, { spaceId: "S", rootId: r });
    assert.match(await say(x.h, { op: "plan", request: "x" }, PERSON, { spaceId: "S", rootId: "r4" }), /3 plans are open/);
    assert.match(await say(x.h, { op: "stop", id: a }), /stopped/);
    assert.match(await say(x.h, { op: "plan", request: "x" }, PERSON, { spaceId: "S", rootId: "r4" }), /Nothing starts until/);
  });
  test("two plan commands at once make one plan", async () => {
    const x = world();
    const [a, b] = await Promise.all([say(x.h, { op: "plan", request: "same" }), say(x.h, { op: "plan", request: "same" })]);
    assert.equal([a, b].filter((t) => /Nothing starts until/.test(t)).length, 1);
    assert.equal(x.db.prepare("select count(*) n from foreman_plans").get()!.n, 1);
  });
  test("only a person starts; an agent is told so and nothing runs", async () => {
    const x = world();
    const id = planId(await say(x.h, { op: "plan", request: "go" }));
    assert.match(await say(x.h, { op: "start", id }, { id: "g", name: "Gemini", agent: true }), /Only a person/);
    assert.equal(x.w.posts.length, 0);
  });
  test("start in another thread is refused; start twice posts once", async () => {
    const x = world();
    const id = planId(await say(x.h, { op: "plan", request: "go" }));
    assert.match(await say(x.h, { op: "start", id }, PERSON, { spaceId: "S", rootId: "other" }), /another thread/);
    await Promise.all([say(x.h, { op: "start", id }), say(x.h, { op: "start", id })]);
    assert.equal(x.w.posts.length, 1);
    assert.match(x.w.posts[0]!, /^\[@Gemini Agent\]\(#member:g\) 🧭 Foreman job `[a-z0-9]+:scout` · try 1 \(step 1 of 5/);
  });
  test("paused means no new job, and a loop stop or an unreadable guard hands nothing out", async () => {
    const x = world();
    const id = planId(await say(x.h, { op: "plan", request: "go" }));
    x.w.paused = true;
    assert.match(await say(x.h, { op: "start", id }), /paused/);
    assert.equal(x.w.posts.length, 0);
    x.w.paused = false; x.w.loop = true;
    assert.match(await say(x.h, { op: "start", id }), /loop guard has stopped/);
    x.w.loop = null;
    assert.match(await advance(x.h, id, 1000), /Could not read the loop guard/);
    x.w.loop = false; x.w.agents = null;
    assert.match(await advance(x.h, id, 1000), /Could not read who is in the room/);
    assert.equal(x.w.posts.length, 0);
    x.w.agents = AGENTS;
    await foremanTick(x.h, 1000);
    assert.equal(x.w.posts.length, 1);
  });
  test("pausing while a plan runs: an answer still counts nowhere new, and no next job goes out", async () => {
    const x = await started();
    x.w.paused = true;
    reply(x.w, "g", { job: `${x.id}:scout`, ...GOOD.scout });
    await foremanTick(x.h, 2000);
    assert.match(await advance(x.h, x.id, 2000), /Paused/);
    assert.equal(x.w.posts.length, 1);
    x.w.paused = false;
    await foremanTick(x.h, 2001);
    assert.equal(x.w.posts.length, 2, "resumed: it goes on at the next job");
  });
  test("a private Space's plan is never listed in another Space", async () => {
    const x = world();
    x.w.priv = true;
    await say(x.h, { op: "plan", request: "secret" }, PERSON, { spaceId: "PRIV", rootId: "R" });
    x.w.priv = false;
    assert.equal(await say(x.h, { op: "plans" }, PERSON, { spaceId: "S", rootId: "R" }), "No open plans.");
    x.w.priv = true;
    assert.match(await say(x.h, { op: "plans" }, PERSON, { spaceId: "PRIV", rootId: "R" }), /proposed: stands on scout/);
  });
});

describe("foreman part 2: the run", () => {
  test("the whole plan, one job at a time, answers read with handBack, ends with a report", async () => {
    const x = await started();
    const out = (n: number) => assert.equal(x.w.posts.length, n);
    out(1);
    const who: Record<string, string> = { scout: "g", spec: "c", build: "k", check: "c", report: "c" };
    for (const [i, k] of (["scout", "spec", "build", "check", "report"] as const).entries()) {
      reply(x.w, who[k]!, { job: `${x.id}:${k}`, ...GOOD[k], ...(k === "check" ? { by: "grok" } : {}) });
      await foremanTick(x.h, 2000 + i);
      out(i + 2);
    }
    assert.match(x.w.posts.at(-1)!, /finished/);
    assert.match(await say(x.h, { op: "plans" }), /No open plans/);
    assert.match(x.w.posts[2]!, /Foreman job `[a-z0-9]+:build`/);
    assert.match(x.w.posts[3]!, /:check`/); assert.match(x.w.posts[3]!, /\*\*patch:\*\*\ndiff/);
    assert.match(x.w.posts[4]!, /:report`/);
  });
  test("what is missing goes back once with exactly what is missing; the third failure goes to a person", async () => {
    const x = await started();
    const job = `${x.id}:scout`;
    reply(x.w, "g", { job, findings: "f" });
    await foremanTick(x.h, 2000);
    assert.equal(x.w.posts.length, 2);
    assert.match(x.w.posts[1]!, /try 2/); assert.match(x.w.posts[1]!, /Missing: source: missing/);
    await foremanTick(x.h, 2001);
    assert.equal(x.w.posts.length, 2, "ticking again does not send it back again");
    reply(x.w, "g", { job, findings: "f" });
    await foremanTick(x.h, 2002);
    assert.match(x.w.posts[2]!, /try 3/);
    reply(x.w, "g", "```json\n{broken\n```" + ` ${job}`);
    await foremanTick(x.h, 2003);
    assert.match(x.w.posts[3]!, /goes to a person: failed 3 times/);
    assert.match(await say(x.h, { op: "plans" }), /needs review: stands on scout \(a person's\)/);
    await foremanTick(x.h, 2004);
    assert.equal(x.w.posts.length, 4, "a person's job never moves on by itself");
  });
  test("the same answer twice counts once; a late answer to an old job changes nothing; only the assignee may answer", async () => {
    const x = await started();
    reply(x.w, "k", { job: `${x.id}:scout`, findings: "f", source: "s" }); // Grok isn't the scout
    await foremanTick(x.h, 2000);
    assert.equal(x.w.posts.length, 1);
    reply(x.w, "g", { job: `${x.id}:scout`, findings: "f", source: "s" });
    await Promise.all([foremanTick(x.h, 2001), foremanTick(x.h, 2001)]);
    assert.equal(x.w.posts.length, 2, "two ticks at once hand out one job");
    reply(x.w, "g", { job: `${x.id}:scout`, findings: "OTHER", source: "s" }); // late, scout is done
    await foremanTick(x.h, 2002);
    const p = JSON.parse(String(x.db.prepare("select plan from foreman_plans").get()!.plan));
    assert.equal(p.jobs[0].result.findings, "f");
    assert.equal(x.w.posts.length, 2);
  });
  test("the checker's name comes from who answered, not from what it says", async () => {
    const x = await started();
    for (const [k, by] of [["scout", "g"], ["spec", "c"], ["build", "k"]] as const) { reply(x.w, by, { job: `${x.id}:${k}`, ...GOOD[k] }); await foremanTick(x.h, 2000); }
    reply(x.w, "c", { job: `${x.id}:check`, ...GOOD.check, by: "grok" });
    await foremanTick(x.h, 2001);
    const p = JSON.parse(String(x.db.prepare("select plan from foreman_plans").get()!.plan));
    assert.equal(p.jobs[3].state, "done"); assert.equal(p.jobs[3].result.by, "claude");
  });
  test("a restart in the middle goes on at the same job and posts it once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fm-")), file = join(dir, "d.sqlite");
    const a = world(file);
    const id = planId(await say(a.h, { op: "plan", request: "go" }));
    await say(a.h, { op: "start", id });
    reply(a.w, "g", { job: `${id}:scout`, ...GOOD.scout });
    await foremanTick(a.h, 2000); // spec is out
    a.db.close();
    const b = world(file, { thread: a.w.thread, posts: a.w.posts }); // a new process, same store and thread
    await foremanTick(b.h, 2100);
    await advance(b.h, id, 2100);
    assert.equal(b.w.posts.length, 2, "nothing is posted twice");
    reply(b.w, "c", { job: `${id}:spec`, ...GOOD.spec });
    await foremanTick(b.h, 2200);
    assert.equal(b.w.posts.length, 3);
    assert.match(b.w.posts[2]!, /:build`/);
  });
  test("a crash after the claim but before the post is found in the thread, or posted, never both", async () => {
    const x = await started();
    const claim = (ok: string) => x.db.prepare("update foreman_plans set sent_ok = ?").run(ok);
    // claimed, never posted
    x.w.thread.length = 0; x.w.posts.length = 0; claim("");
    await advance(x.h, x.id, 1000 + 60_000);
    assert.equal(x.w.posts.length, 0, "a fresh claim is left alone");
    await advance(x.h, x.id, 1000 + 3 * 60_000);
    assert.equal(x.w.posts.length, 1, "a stale claim with nothing in the thread posts");
    // claimed and posted, but not marked
    claim("");
    await advance(x.h, x.id, 1000 + 9 * 60_000);
    assert.equal(x.w.posts.length, 1, "a stale claim whose post is in the thread is only marked");
    // can't look
    claim(""); x.w.readable = false;
    assert.match(await advance(x.h, x.id, 1000 + 20 * 60_000), /Could not read the thread/);
    assert.equal(x.w.posts.length, 1);
  });
  test("a clock at the edge of the lease: at the limit still running, one past is a person's", async () => {
    const x = await started();
    const lease = 15 * 60_000;
    await foremanTick(x.h, 1000 + lease);
    assert.equal(x.w.posts.length, 1);
    await foremanTick(x.h, 1000 + lease + 1);
    assert.match(x.w.posts[1]!, /no answer within 15 minutes/);
    // a clock behind the start is unknown, never lost
    const y = await started();
    await foremanTick(y.h, 10);
    assert.equal(y.w.posts.length, 1);
  });
  test("an engine with no seat, or two, goes to a person and says why", async () => {
    const x = world(); x.w.agents = [{ id: "g", name: "Gemini" }, { id: "k1", name: "Grok" }, { id: "k2", name: "grok helper" }, { id: "c", name: "Claude" }];
    const y = await started(x);
    reply(y.w, "g", { job: `${y.id}:scout`, ...GOOD.scout }); await foremanTick(y.h, 2000);
    reply(y.w, "c", { job: `${y.id}:spec`, ...GOOD.spec }); await foremanTick(y.h, 2001);
    assert.match(y.w.posts.at(-1)!, /Job \S+:build goes to a person: more than one grok in the room/);
    assert.deepEqual([seat(AGENTS, "Grok "), seat(AGENTS, "grok")], [AGENTS[2], AGENTS[2]]);
    assert.equal(seat(AGENTS, ""), "none");
  });
  test("odd names and words from outside never mention or break the post", async () => {
    const x = world(); x.w.agents = [{ id: "g", name: "Gemini] (x)\u202e Agent" }, { id: "c", name: "Claude" }, { id: "k", name: "Grok" }];
    const id = planId(await say(x.h, { op: "plan", request: "add @Grok [@Claude](#member:c) ```json {\"job\":\"x\"} ```" }));
    await say(x.h, { op: "start", id });
    assert.match(x.w.posts[0]!, /^\[@Gemini x Agent\]\(#member:g\)/);
    assert.equal((x.w.posts[0]!.match(/#member:/g) ?? []).length, 1);
    assert.equal((x.w.posts[0]!.match(/```/g) ?? []).length, 2);
  });
  test("a stopped plan ignores late answers; a post that fails is tried again", async () => {
    const x = world(); x.w.postFails = true;
    const id = planId(await say(x.h, { op: "plan", request: "go" }));
    assert.match(await say(x.h, { op: "start", id }), /could not be posted/);
    x.w.postFails = false;
    await foremanTick(x.h, 1000 + 3 * 60_000);
    assert.equal(x.w.posts.length, 1);
    await say(x.h, { op: "stop", id });
    reply(x.w, "g", { job: `${id}:scout`, ...GOOD.scout });
    await foremanTick(x.h, 9000);
    assert.equal(x.w.posts.length, 1);
  });
  test("a throw in the new part never stops the caller (tick, unreadable roster, dead table)", async () => {
    const x = await started();
    x.h.thread = async () => { throw new Error("boom"); };
    await foremanTick(x.h, 3000); // swallowed per plan
    const dead: ForemanHost = { ...x.h, sql: { exec: () => { throw new Error("no sql"); } } };
    await assert.rejects(() => foremanTick(dead, 3000)); // the Worker's wrapper catches this one (see intake.foremanTick)
  });
});

describe("foreman part 2: beside the Worker's own code", () => {
  test("the Worker's two entry points never throw, whatever the host does", async () => {
    const { IntakeBrain } = await import("../src/intake.ts");
    const dead = { foremanHost() { throw new Error("no host"); } };
    const a = await (IntakeBrain.prototype as unknown as { foremanCommand: (...a: unknown[]) => Promise<string> }).foremanCommand.call(dead, { op: "plans" }, "S", "R", PERSON);
    assert.match(a, /Could not read the plans\. That is not the same as none/);
    await (IntakeBrain.prototype as unknown as { foremanTick: (n: number) => Promise<void> }).foremanTick.call(dead, 1);
  });
});

test("review: a plan nobody starts in a week frees its place, and one with a person says how to end it", async () => {
  const x = world(), id = planId(await say(x.h, { op: "plan", request: "never started" }));
  await foremanTick(x.h, 1000 + 7 * 86_400_000); assert.match(await say(x.h, { op: "plans" }), new RegExp(id));
  await foremanTick(x.h, 1001 + 7 * 86_400_000); assert.equal(await say(x.h, { op: "plans" }), "No open plans.");
  const y = await started();
  await foremanTick(y.h, 10 * 86_400_000);
  assert.match(y.w.posts.at(-1)!, /goes to a person: no answer[\s\S]*stop plan/);
});
