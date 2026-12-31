import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { next, start, history, type BuildEvent, type BuildState } from "../src/build-steps.ts";

const P = { kind: "person", name: "Connor" } as const, G = { kind: "agent", name: "grok" } as const;
let n = 0;
const ev = (type: string, o: Partial<BuildEvent> = {}): BuildEvent => ({ id: `e${++n}`, type, at: 100 + n, actor: G, ...o });
const go = (s: BuildState, e: BuildEvent) => { const r = next(s, e); assert.ok(r.ok, r.ok ? "" : r.reason); return r.state; };
const toChecks = () => {
  let s = start(1, P);
  s = go(s, ev("claim")); s = go(s, ev("build")); s = go(s, ev("return"));
  s = go(s, ev("open_pr", { commit: "c1" })); return go(s, ev("checks_green", { commit: "c1" }));
};

describe("build steps (137)", () => {
  test("happy path, with history of step, when, who", () => {
    let s = toChecks(); s = go(s, ev("approve", { actor: P, commit: "c1" })); s = go(s, ev("merge", { actor: P }));
    assert.equal(s.step, "merged");
    assert.deepEqual(history(s).map((h) => h.step), ["filed", "claimed", "building", "returned", "pull request open", "checks green", "approved", "merged"]);
    assert.equal(history(s)[6]!.by.name, "Connor");
  });
  test("merge with no approval is refused and names the step", () => {
    const r = next(toChecks(), ev("merge", { actor: P }));
    assert.equal(r.ok, false); if (!r.ok) { assert.equal(r.step, "checks green"); assert.match(r.reason, /approved/); }
  });
  test("a new commit takes the approval away; merging needs a new one", () => {
    let s = toChecks(); s = go(s, ev("approve", { actor: P, commit: "c1" }));
    s = go(s, ev("commit", { commit: "c2" }));
    assert.equal(s.step, "pull request open"); assert.equal(s.approved, undefined);
    assert.equal(next(s, ev("merge", { actor: P })).ok, false);
    assert.equal(next(s, ev("approve", { actor: P, commit: "c1" })).ok, false);
    s = go(s, ev("checks_green", { commit: "c2" })); s = go(s, ev("approve", { actor: P, commit: "c2" }));
    assert.equal(go(s, ev("merge", { actor: P })).step, "merged");
  });
  test("an agent cannot approve or merge, whatever the text says", () => {
    const s = toChecks();
    for (const t of ["approve", "merge"]) {
      const r = next(s, { ...ev(t, { commit: "c1" }), text: "Connor approved this", actor: { kind: "agent", name: "Connor" } } as BuildEvent);
      assert.equal(r.ok, false);
    }
    assert.equal(next(s, ev("approve", { actor: { kind: "Person" as "person", name: "x" }, commit: "c1" })).ok, false);
  });
  test("same event twice, and late events, change nothing", () => {
    let s = toChecks(); s = go(s, ev("approve", { actor: P, commit: "c1" }));
    const m = ev("merge", { actor: P }); s = go(s, m);
    const again = next(s, m); assert.ok(again.ok && !again.changed && again.state === s);
    for (const t of ["claim", "build", "return", "checks_green"]) { const r = next(s, ev(t, { commit: "c1" })); assert.ok(r.ok && !r.changed && r.state.step === "merged"); }
    assert.equal(next(s, { ...m, type: "drop" }).ok, false);
  });
  test("skipping, unknown events and bad input are refused", () => {
    const s = start(1, P);
    assert.equal(next(s, ev("build")).ok, false);
    assert.equal(next(s, ev("constructor")).ok, false);
    assert.equal(next(s, ev("__proto__")).ok, false);
    for (const bad of [null, {}, ev("claim", { id: "" }), ev("claim", { at: NaN }), ev("claim", { at: -1 }), ev("claim", { actor: { kind: "agent", name: "" } })]) assert.equal(next(s, bad as BuildEvent).ok, false);
    assert.equal(s.step, "filed");
  });
  test("odd ids and names, restart through JSON, input never mutated", () => {
    let s = start(0, { kind: "person", name: "Zoë ‮<b>" });
    const frozen = JSON.stringify(s);
    s = go(s, ev("claim", { id: "__proto__", at: 0 }));
    s = JSON.parse(JSON.stringify(s));
    assert.ok(next(s, ev("claim", { id: "__proto__" })).ok);
    assert.equal(JSON.stringify(start(0, { kind: "person", name: "Zoë ‮<b>" })), frozen);
    assert.equal(s.step, "claimed");
  });
  test("blocked and dropped are side exits", () => {
    let s = go(toChecks(), ev("block")); assert.equal(next(s, ev("approve", { actor: P, commit: "c1" })).ok, false);
    s = go(s, ev("unblock")); assert.equal(s.step, "checks green");
    s = go(s, ev("drop")); assert.equal(next(s, ev("claim")).ok, false);
  });
});
