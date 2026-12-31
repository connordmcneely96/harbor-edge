// The foreman hands out typed work (runway 23, part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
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
