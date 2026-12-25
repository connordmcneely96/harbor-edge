// Circuit breaker for tools and models (src/breaker.ts, runway 261).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BREAKER_CONFIG, askBreaker, breakerConfig, breakerState, createBreakers, recordFailure, recordSuccess,
  type Breakers,
} from "../src/breaker.ts";

const T0 = 1_000_000;
const cfg = { failuresToOpen: 3, waitMs: 1000, maxWaitMs: 4000, trialTimeoutMs: 500 };

/** Send work if allowed and report the outcome. Returns whether it was sent. */
function run(b: Breakers, name: string, now: number, ok: boolean) {
  const a = askBreaker(b, name, now);
  if (!a.allowed) return { b: a.breakers, sent: false, trial: false, notify: false };
  const r = ok ? recordSuccess(a.breakers, name) : recordFailure(a.breakers, name, now);
  return { b: r.breakers, sent: true, trial: a.trial, notify: r.notify };
}

describe("breaker: closed", () => {
  test("work goes through while closed", () => {
    const b = createBreakers(cfg);
    const a = askBreaker(b, "tool", T0);
    assert.equal(a.allowed, true);
    assert.equal(a.trial, false);
    assert.equal(a.state, "closed");
  });

  test("a set number of failures in a row opens it, and tells a person once", () => {
    let b = createBreakers(cfg);
    let r = run(b, "tool", T0, false); b = r.b; assert.equal(r.notify, false);
    r = run(b, "tool", T0 + 1, false); b = r.b; assert.equal(r.notify, false);
    assert.equal(breakerState(b, "tool", T0 + 2), "closed");
    r = run(b, "tool", T0 + 2, false); b = r.b;
    assert.equal(r.notify, true);
    assert.equal(breakerState(b, "tool", T0 + 3), "open");
    assert.equal(askBreaker(b, "tool", T0 + 3).allowed, false);
  });

  test("one success resets the count of failures in a row", () => {
    let b = createBreakers(cfg);
    b = run(b, "tool", T0, false).b;
    b = run(b, "tool", T0 + 1, false).b;
    b = run(b, "tool", T0 + 2, true).b;
    b = run(b, "tool", T0 + 3, false).b;
    b = run(b, "tool", T0 + 4, false).b;
    assert.equal(breakerState(b, "tool", T0 + 5), "closed");
    const r = run(b, "tool", T0 + 5, false);
    assert.equal(breakerState(r.b, "tool", T0 + 6), "open");
  });
});

describe("breaker: open and the trial", () => {
  const opened = () => {
    let b = createBreakers(cfg);
    for (let i = 0; i < 3; i++) b = run(b, "tool", T0 + i, false).b;
    return { b, openedAt: T0 + 2 };
  };

  test("refused until the wait has passed, then exactly one trial goes through", () => {
    const { b, openedAt } = opened();
    assert.equal(askBreaker(b, "tool", openedAt + 999).allowed, false);
    const first = askBreaker(b, "tool", openedAt + 1000);
    assert.equal(first.allowed, true);
    assert.equal(first.trial, true);
    assert.equal(first.state, "half-open");
    const second = askBreaker(first.breakers, "tool", openedAt + 1001);
    assert.equal(second.allowed, false);
    assert.equal(second.state, "half-open");
  });

  test("a good trial closes it and tells a person once", () => {
    const { b, openedAt } = opened();
    const trial = askBreaker(b, "tool", openedAt + 1000);
    const r = recordSuccess(trial.breakers, "tool");
    assert.equal(r.notify, true);
    assert.equal(r.state, "closed");
    assert.equal(askBreaker(r.breakers, "tool", openedAt + 1001).allowed, true);
    // Closed again, it needs the full run of failures to open once more.
    let c = r.breakers;
    c = run(c, "tool", openedAt + 1002, false).b;
    c = run(c, "tool", openedAt + 1003, false).b;
    assert.equal(breakerState(c, "tool", openedAt + 1004), "closed");
  });

  test("a failed trial opens it again for a longer wait, with a ceiling, and does not tell again", () => {
    let { b, openedAt } = opened();
    const waits: number[] = [];
    for (let round = 0; round < 4; round++) {
      const at = openedAt + b.records.tool.waitMs;
      const trial = askBreaker(b, "tool", at);
      assert.equal(trial.trial, true, `round ${round}`);
      const r = recordFailure(trial.breakers, "tool", at);
      assert.equal(r.notify, false);
      b = r.breakers;
      openedAt = at;
      waits.push(b.records.tool.waitMs);
      assert.equal(askBreaker(b, "tool", at + b.records.tool.waitMs - 1).allowed, false);
    }
    assert.deepEqual(waits, [2000, 4000, 4000, 4000]);
  });

  test("a trial that never reports back does not block forever", () => {
    const { b, openedAt } = opened();
    const lost = askBreaker(b, "tool", openedAt + 1000);
    assert.equal(lost.trial, true);
    assert.equal(askBreaker(lost.breakers, "tool", openedAt + 1000 + 499).allowed, false);
    const again = askBreaker(lost.breakers, "tool", openedAt + 1000 + 500);
    assert.equal(again.allowed, true);
    assert.equal(again.trial, true);
    const r = recordSuccess(again.breakers, "tool");
    assert.equal(r.state, "closed");
  });

  test("a late answer with no trial out does not change an open breaker", () => {
    const { b, openedAt } = opened();
    const s = recordSuccess(b, "tool");
    assert.equal(s.notify, false);
    assert.equal(breakerState(s.breakers, "tool", openedAt + 10), "open");
    const f = recordFailure(b, "tool", openedAt + 10);
    assert.equal(f.notify, false);
    assert.equal(f.breakers.records.tool.waitMs, 1000);
  });
});

describe("breaker: names are independent", () => {
  test("proof: a planted dead tool is refused after the set failures, another tool carries on, and the first comes back after a good trial", () => {
    let b = createBreakers(cfg);
    const dead: boolean[] = [];
    for (let i = 0; i < 3; i++) { const r = run(b, "dead", T0 + i, false); b = r.b; dead.push(r.sent); }
    assert.deepEqual(dead, [true, true, true]);
    const refused = run(b, "dead", T0 + 3, false); b = refused.b;
    assert.equal(refused.sent, false);
    for (let i = 0; i < 5; i++) {
      const other = run(b, "alive", T0 + 3 + i, i % 2 === 0); b = other.b;
      assert.equal(other.sent, true);
    }
    assert.equal(breakerState(b, "alive", T0 + 10), "closed");
    const early = run(b, "dead", T0 + 100, true); b = early.b;
    assert.equal(early.sent, false);
    const back = run(b, "dead", T0 + 2 + 1000, true); b = back.b;
    assert.equal(back.sent, true);
    assert.equal(back.trial, true);
    assert.equal(back.notify, true);
    assert.equal(breakerState(b, "dead", T0 + 1003), "closed");
    assert.equal(run(b, "dead", T0 + 1004, true).sent, true);
  });

  test("a tool named like a built-in property is blocked like any other", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      let b = createBreakers(cfg);
      const first = askBreaker(b, name, T0);
      assert.equal(first.state, "closed", name);
      assert.equal(first.trial, false, name);
      for (let i = 0; i < 3; i++) b = run(b, name, T0 + i, false).b;
      assert.equal(askBreaker(b, name, T0 + 3).allowed, false, name);
      const stored = JSON.parse(JSON.stringify(b)) as Breakers;
      assert.equal(askBreaker(stored, name, T0 + 3).allowed, false, name);
    }
  });

  test("inputs are not mutated", () => {
    const b = createBreakers(cfg);
    const before = JSON.stringify(b);
    recordFailure(b, "tool", T0);
    askBreaker(b, "tool", T0);
    assert.equal(JSON.stringify(b), before);
  });
});

describe("breaker: config", () => {
  test("defaults, and bad numbers fall back", () => {
    assert.deepEqual(createBreakers().config, DEFAULT_BREAKER_CONFIG);
    assert.deepEqual(breakerConfig({ failuresToOpen: 0, waitMs: -5, trialTimeoutMs: Number.NaN }), DEFAULT_BREAKER_CONFIG);
    const c = breakerConfig({ waitMs: 5000, maxWaitMs: 100 });
    assert.equal(c.maxWaitMs, 5000);
  });
});
