// One number per start (src/dispatch-id.ts, runway 144 part 1).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  BOOK_KEY, Tracker, applyEvent, bookEvent, check, eventsFrom, mayRetry, newDispatch, readBook, startOnce, step,
  type DispatchRecord, type TrackerIO,
} from "../src/dispatch-id.ts";

const T = 1_000_000;
const rules = { slowMs: 1000, hungMs: 5000 };
const rnd = () => 0.5;
const mk = (task = "t1", at = T) => newDispatch(task, "grok", at, rnd);
const sent = (r: DispatchRecord, at = T) => step(r, { type: "sent", at });
const lost = (r: DispatchRecord, at = T + 9000) => step(r, { type: "lost", at });

describe("newDispatch", () => {
  test("id is safe in a title and a branch name", () => {
    for (const name of ["a b/c", "../../x", "名前 🚀", "A".repeat(500), "  x ", "a\nb;rm -rf"]) {
      const r = newDispatch(name, name, T, rnd);
      assert.match(r.id, /^d(-[a-z0-9]+)+$/);
      assert.ok(r.id.length < 80);
      assert.equal(r.task, name);
    }
  });
  test("empty input and a bad random are refused, not invented", () => {
    assert.throws(() => newDispatch("", "grok", T, rnd), RangeError);
    assert.throws(() => newDispatch("  ", "grok", T, rnd), RangeError);
    assert.throws(() => newDispatch("t", "", T, rnd), RangeError);
    assert.throws(() => newDispatch("t", "g", NaN, rnd), RangeError);
    for (const bad of [-0.1, 1, NaN, Infinity]) assert.throws(() => newDispatch("t", "g", T, () => bad), RangeError);
  });
  test("different random gives a different id", () => {
    assert.notEqual(newDispatch("t", "g", T, () => 0.1).id, newDispatch("t", "g", T, () => 0.2).id);
  });
});

describe("step", () => {
  test("moves forward only", () => {
    let r = sent(mk());
    r = step(r, { type: "heard", at: T + 10 });
    assert.equal(r.state, "heard");
    assert.equal(sent(r, T + 20).state, "heard");
    const f = step(r, { type: "finished", at: T + 30 });
    assert.equal(f.state, "finished");
    assert.equal(step(f, { type: "heard", at: T + 40 }), f);
    assert.equal(lost(f).state, "finished");
  });
  test("a late answer from a lost start is kept as late, not a second result", () => {
    const l = lost(sent(mk()));
    const a = step(l, { type: "finished", at: T + 20000 });
    assert.equal(a.state, "lost");
    assert.deepEqual(a.late, { kind: "finished", at: T + 20000 });
    assert.equal(a.endedAt, l.endedAt);
    const again = step(a, { type: "finished", at: T + 30000 });
    assert.deepEqual(again.late, a.late);
  });
  test("late heard then late finished upgrades; never downgrades", () => {
    const h = step(lost(mk()), { type: "heard", at: 5 });
    assert.equal(h.late?.kind, "heard");
    const f = step(h, { type: "finished", at: 6 });
    assert.equal(f.late?.kind, "finished");
    assert.equal(step(f, { type: "heard", at: 7 }).late?.kind, "finished");
  });
  test("two events at the same instant", () => {
    const r = sent(mk());
    const a = step(step(r, { type: "finished", at: T + 5 }), { type: "lost", at: T + 5 });
    assert.equal(a.state, "finished");
    const b = step(step(r, { type: "lost", at: T + 5 }), { type: "finished", at: T + 5 });
    assert.equal(b.state, "lost");
    assert.equal(b.late?.kind, "finished");
  });
  test("an old word does not move the last word back", () => {
    const r = step(step(mk(), { type: "heard", at: T + 100 }), { type: "heard", at: T + 50 });
    assert.equal(r.lastWordAt, T + 100);
  });
  test("malformed events throw", () => {
    assert.throws(() => step(mk(), { type: "heard", at: NaN }), TypeError);
    assert.throws(() => step(mk(), { type: "nope" as never, at: 1 }), TypeError);
    assert.throws(() => step(mk(), null as never), TypeError);
  });
  test("a restart in the middle: the record survives JSON", () => {
    const r = JSON.parse(JSON.stringify(sent(mk()))) as DispatchRecord;
    assert.equal(step(r, { type: "heard", at: T + 1 }).state, "heard");
  });
  test("an id that is not on record is said so", () => {
    const rs = [mk()];
    assert.equal(applyEvent(rs, "d-nope", { type: "heard", at: 1 }).matched, false);
    const ok = applyEvent(rs, rs[0].id, { type: "sent", at: 1 });
    assert.equal(ok.matched, true);
    assert.equal(ok.records[0].state, "sent");
    assert.equal(rs[0].state, "planned");
    assert.equal(applyEvent([], "x", { type: "sent", at: 1 }).matched, false);
  });
});

describe("check", () => {
  const r = sent(mk());
  test("limits are strict: exactly at the limit is not past it", () => {
    assert.equal(check(r, T + 1000, rules).status, "fine");
    assert.equal(check(r, T + 1001, rules).status, "slow");
    assert.equal(check(r, T + 5000, rules, "none").status, "slow");
    assert.equal(check(r, T + 5001, rules, "none").status, "hung");
  });
  test("hung needs silence AND no open run", () => {
    const c = check(r, T + 9999, rules, "open");
    assert.equal(c.status, "slow");
    assert.equal(c.sinceMs, 9999);
  });
  test("could not look is its own answer and never hung", () => {
    for (const look of [undefined, "unreadable"] as const) {
      const c = check(r, T + 9999, rules, look);
      assert.equal(c.status, "could-not-look");
      assert.equal(c.sinceMs, 9999);
    }
  });
  test("a clock that jumps back hangs nothing, and is not 0", () => {
    const c = check(r, T - 10_000_000, rules, "none");
    assert.equal(c.status, "fine");
    assert.equal(c.sinceMs, null);
  });
  test("a word resets the silence", () => {
    const h = step(r, { type: "heard", at: T + 9000 });
    assert.equal(check(h, T + 9500, rules, "none").status, "fine");
  });
  test("bad time or rules could not be looked at", () => {
    assert.equal(check(r, NaN, rules).status, "could-not-look");
    assert.equal(check(r, T, { slowMs: 5, hungMs: 5 }).status, "could-not-look");
    assert.equal(check(r, T, { slowMs: NaN, hungMs: 5 }).status, "could-not-look");
  });
  test("ended starts are closed, not fine", () => {
    assert.equal(check(lost(r), T + 99999, rules, "none").status, "closed");
  });
});

describe("mayRetry and startOnce", () => {
  test("two starts at once make one", () => {
    const a = startOnce([], "t1", "grok", T, rnd);
    const b = startOnce(a.records, "t1", "grok", T, rnd);
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    assert.equal(b.records.length, 1);
    assert.equal(b.record?.id, a.record?.id);
  });
  test("a retry after lost is allowed once; the third start is refused", () => {
    const first = lost(sent(mk()));
    const s2 = startOnce([first], "t1", "grok", T + 1, rnd);
    assert.equal(s2.created, true);
    assert.notEqual(s2.record?.id, first.id, "same random must not repeat an id");
    const second = lost(sent(s2.record!), T + 20000);
    assert.deepEqual(mayRetry([first, second], "t1"), { ok: false, reason: "limit" });
    const s3 = startOnce([first, second], "t1", "grok", T + 3, rnd);
    assert.equal(s3.created, false);
    assert.equal(s3.reason, "limit");
    assert.equal(s3.records.length, 2);
  });
  test("a builder that answers after it was called lost does not double the work", () => {
    const l = lost(sent(mk()));
    assert.deepEqual(mayRetry([l], "t1"), { ok: true });
    const late = step(l, { type: "finished", at: T + 20000 });
    assert.deepEqual(mayRetry([late], "t1"), { ok: false, reason: "late-answer-finished" });
    const heard = step(l, { type: "heard", at: T + 20000 });
    assert.deepEqual(mayRetry([heard], "t1"), { ok: false, reason: "late-answer-heard" });
    assert.equal(startOnce([heard], "t1", "grok", T, rnd).created, false);
  });
  test("could not look never starts a retry", () => {
    const r = sent(mk());
    assert.equal(check(r, T + 99999, rules).status, "could-not-look");
    assert.deepEqual(mayRetry([r], "t1"), { ok: false, reason: "still-running" });
  });
  test("three different no's: unreadable, no task, not on record", () => {
    assert.deepEqual(mayRetry(null as never, "t1"), { ok: false, reason: "unreadable-records" });
    assert.deepEqual(mayRetry([null as never], "t1"), { ok: false, reason: "unreadable-records" });
    assert.deepEqual(mayRetry([], "t1"), { ok: false, reason: "not-on-record" });
    assert.deepEqual(mayRetry([mk("other")], ""), { ok: false, reason: "no-task" });
  });
  test("finished is not retried; other tasks do not interfere", () => {
    const f = step(sent(mk()), { type: "finished", at: T + 5 });
    assert.deepEqual(mayRetry([f], "t1"), { ok: false, reason: "last-not-lost" });
    assert.deepEqual(mayRetry([lost(mk("t2")), mk("t1")], "t2"), { ok: true });
  });
  test("odd task names match exactly", () => {
    const l = lost(mk("名前 🚀"));
    assert.deepEqual(mayRetry([l], "名前 🚀"), { ok: true });
    assert.equal(mayRetry([l], "名前").ok, false);
  });
  test("a clock that jumps back does not reorder starts", () => {
    const first = lost(mk("t1", T + 100000), T + 100001);
    const second = lost(newDispatch("t1", "grok", T, rnd, 2), T + 5);
    assert.deepEqual(mayRetry([first, second], "t1"), { ok: false, reason: "limit" });
  });
});

// ---- part 2: the tracker -------------------------------------------------------------------------------------------

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-31T00:00:00Z");

/** A store that yields between read and write, as a real one does, so a race would show. */
function world(opts: { now?: () => number; gh?: (m: string, p: string) => unknown; filed?: TrackerIO["filed"]; priv?: boolean; paused?: boolean } = {}) {
  const data = new Map<string, unknown>(), alerts: Array<Record<string, any>> = [], said: string[] = [];
  const store = {
    async get<T>(k: string) { await Promise.resolve(); await Promise.resolve(); return data.get(k) as T | undefined; },
    async put(k: string, v: unknown) { await Promise.resolve(); data.set(k, structuredClone(v)); },
  };
  let n = 0;
  const io: TrackerIO = {
    store, now: opts.now ?? (() => T0), random: () => ((n++ * 0.137) % 1),
    gh: async (m, p) => { if (!opts.gh) throw new Error("GitHub is down"); const r = opts.gh(m, p); if (r instanceof Error) throw r; return r; },
    alert: async (a) => { alerts.push(a); }, say: async (_r, _i, t) => { said.push(t); },
    filed: opts.filed ?? (async () => null), isPrivate: () => !!opts.priv, paused: async () => !!opts.paused,
  };
  return { data, alerts, said, io, book: () => readBook(data.get(BOOK_KEY))! };
}
const quiet = (extra: Record<string, unknown> = {}) => (_m: string, p: string): unknown => {
  if (/\/actions\/runs\?status=queued/.test(p)) return { workflow_runs: (extra.queued as unknown[]) ?? [] };
  if (/\/actions\/runs\?status=in_progress/.test(p)) return { workflow_runs: (extra.running as unknown[]) ?? [] };
  if (/\/comments/.test(p)) return extra.comments ?? [];
  if (/\/pulls\?/.test(p)) return extra.pulls ?? [];
  if (/\/issues\/\d+$/.test(p)) return { state: "open", updated_at: "2026-12-31T00:00:00Z", ...(extra.issue as object) };
  return new Error("unexpected " + p);
};
const ref = { repo: "o/r", title: "Make it" };

describe("tracker: save and send", () => {
  test("two events in the same second start one build", async () => {
    const w = world(); const t = new Tracker(w.io);
    const ids = await Promise.all([t.save("build:o/r:i1", "claude", ref), t.save("build:o/r:i1", "claude", ref), t.save("build:o/r:i1", "claude", ref)]);
    assert.equal(new Set(ids).size, 1);
    assert.equal(w.book().records.length, 1);
    assert.equal(w.book().records[0].state, "planned"); // saved before it was sent
  });
  test("a restart between save and send: the next look asks GitHub, and never starts again", async () => {
    const w = world({ now: () => T0 + 10 * HOUR, filed: async () => ({ number: 7, url: "https://github.com/o/r/issues/7" }) });
    const id = await new Tracker(w.io).save("build:o/r:i1", "claude", { ...ref, item: "i1" });
    // Harbor stops here. A fresh Tracker on the same store is the restart.
    await new Tracker(w.io).sweep();
    assert.equal(w.book().records.length, 1);
    assert.equal(w.book().records[0].state, "sent");
    assert.equal(w.book().refs[id!].issue, 7);
    assert.equal(w.alerts.length, 0);
  });
  test("could not look and not filed stay different: neither starts again nor marks anything", async () => {
    for (const filed of [async () => null, async () => { throw new Error("down"); }] as TrackerIO["filed"][]) {
      const w = world({ filed });
      await new Tracker(w.io).save("build:o/r:i1", "claude", { ...ref, item: "i1" });
      await new Tracker(w.io).sweep();
      assert.equal(w.book().records.length, 1);
      assert.equal(w.book().records[0].state, "planned");
    }
  });
  test("odd and empty input never throws into the build beside it", async () => {
    const w = world(); const t = new Tracker(w.io);
    assert.equal(await t.save("", "claude", ref), null);
    assert.equal(await t.save("x", "", ref), null);
    assert.ok(await t.save("名前 🚀 \n;rm", "claude", { repo: "o/r", title: "\u0000" }));
    await t.sent(null, 1, ""); await t.sent("nope", 1, "");
    await t.hook("issue_comment", "o/r", {}); await t.hook("pull_request", "o/r", { pull_request: null }); await t.hook("issues", "o/r", { action: "labeled" });
    assert.equal(w.book().records.length, 1);
  });
  test("a store that throws, or holds junk, never stops the caller and junk is not overwritten", async () => {
    const w = world(); w.io.store.get = async () => { throw new Error("storage down"); };
    const t = new Tracker(w.io);
    assert.equal(await t.save("a", "claude", ref), null);
    await t.hook("issues", "o/r", { action: "labeled", label: { name: "building" }, issue: { number: 3 } }); await t.sweep();
    const j = world(); j.data.set(BOOK_KEY, { records: "junk" });
    const u = new Tracker(j.io);
    assert.equal(await u.save("a", "claude", ref), null); await u.sweep();
    assert.deepEqual(j.data.get(BOOK_KEY), { records: "junk" });
  });
});

describe("tracker: webhooks", () => {
  const filed = async () => { const w = world(); const t = new Tracker(w.io); const id = await t.save("build:o/r:i1", "claude", ref); await t.sent(id, 7, "u"); return { w, t, id: id! }; };
  test("a builder comment is heard; a person's @claude comment is not", async () => {
    const { w, t } = await filed();
    await t.hook("issue_comment", "o/r", { action: "created", issue: { number: 7 }, comment: { body: "@claude go", user: { login: "connor", type: "User" }, created_at: "2026-12-31T01:00:00Z" } });
    assert.equal(w.book().records[0].state, "sent");
    await t.hook("issue_comment", "o/r", { action: "created", issue: { number: 7 }, comment: { body: "Claude is working", user: { login: "claude[bot]", type: "Bot" }, created_at: "2026-12-31T01:00:00Z" } });
    assert.equal(w.book().records[0].state, "heard");
  });
  test("a pull request or a close finishes it; a comment on an issue not on record changes nothing", async () => {
    const { w, t } = await filed();
    await t.hook("issue_comment", "O/R", { action: "created", issue: { number: 99 }, comment: { body: "x", user: { login: "claude[bot]" } } });
    assert.equal(w.book().records.length, 1);
    await t.hook("pull_request", "O/R", { action: "opened", pull_request: { body: "Closes #7", created_at: "2026-12-31T02:00:00Z" } });
    assert.equal(w.book().records[0].state, "finished");
  });
  test("the train's building label saves a start once; a repeat is one start", async () => {
    const w = world(); const t = new Tracker(w.io);
    const p = { action: "labeled", label: { name: "building" }, issue: { number: 3, title: "T", html_url: "u", labels: [{ name: "engine:grok" }] } };
    await Promise.all([t.hook("issues", "o/r", p), t.hook("issues", "o/r", p)]);
    assert.equal(w.book().records.length, 1);
    assert.equal(w.book().records[0].engine, "grok");
    assert.equal(w.book().records[0].state, "sent");
  });
  test("a late pull request after a second start is kept as late on the first, once, and never a second result", async () => {
    let now = T0;
    const w = world({ now: () => now }); const t = new Tracker(w.io);
    const lab = { action: "labeled", label: { name: "building" }, issue: { number: 3, title: "T", html_url: "u", labels: [] } };
    await t.hook("issues", "o/r", lab);
    w.data.set(BOOK_KEY, { ...w.book(), records: w.book().records.map((r) => step(r, { type: "lost", at: T0 + 4 * HOUR })) });
    now = T0 + 5 * HOUR;
    await t.hook("issues", "o/r", lab); // the dispatcher starts it again: allowed, it is the second
    assert.equal(w.book().records.length, 2);
    const pr = { action: "opened", pull_request: { body: "Closes #3", created_at: new Date(T0 + 2 * HOUR).toISOString() } };
    await t.hook("pull_request", "o/r", pr); await t.hook("pull_request", "o/r", pr);
    const [a, b] = w.book().records;
    assert.equal(a.state, "lost"); assert.equal(a.late?.kind, "finished");
    assert.equal(b.state, "sent");
    assert.equal(w.said.length, 1);
    await t.hook("issues", "o/r", lab); // a third start is never allowed
    assert.equal(w.book().records.length, 2);
  });
});

describe("tracker: hung", () => {
  const rules = { hung: 3 * HOUR };
  const sentAt = async (w: ReturnType<typeof world>, c?: { go(): void }) => { const t = new Tracker(w.io); const id = await t.save("build:o/r:i1", "claude", { ...ref, item: "i1" }); await t.sent(id, 7, "https://github.com/o/r/issues/7"); c?.go(); return { t, id: id! }; };
  const later = (ms: number) => { const c = { n: T0 }; return { c, now: () => c.n, go: () => { c.n = T0 + ms; } }; };

  test("hung needs both: silence and no open run; rings once with the link and what was last heard", async () => {
    const c = later(0);
    const w = world({ now: c.now, gh: quiet({ comments: [{ body: "Claude is working on it", user: { login: "claude[bot]" }, created_at: "2026-12-31T00:00:00Z" }] }) });
    const { t } = await sentAt(w, c);
    c.c.n = T0 + rules.hung + 1;
    await t.sweep(); await t.sweep(); await t.sweep();
    assert.equal(w.alerts.length, 1);
    assert.match(w.alerts[0].url, /issues\/7/); assert.match(w.alerts[0].body, /Claude is working on it/); assert.match(w.alerts[0].body, /One more start is allowed/);
    assert.equal(w.book().records[0].state, "lost");
  });
  test("a clock at the edge of the limit: exactly 3h is not hung, one millisecond more is", async () => {
    const c = later(0); const w = world({ now: c.now, gh: quiet() }); const { t } = await sentAt(w, c);
    c.c.n = T0 + rules.hung; await t.sweep(); assert.equal(w.alerts.length, 0);
    c.c.n = T0 + rules.hung + 1; await t.sweep(); assert.equal(w.alerts.length, 1);
  });
  test("GitHub down for an hour (or ten) marks nothing hung", async () => {
    const c = later(10 * HOUR); const w = world({ now: c.now }); const { t } = await sentAt(w, c);
    const before = JSON.stringify(w.book()); await t.sweep();
    assert.equal(w.alerts.length, 0); assert.equal(JSON.stringify(w.book()), before);
    // issue readable, runs not: still not hung
    const ch = later(10 * HOUR), half = world({ now: ch.now, gh: (m, p) => (/actions/.test(p) ? new Error("503") : quiet()(m, p)) }); const h = await sentAt(half, ch);
    await h.t.sweep(); assert.equal(half.alerts.length, 0); assert.equal(half.book().records[0].state, "sent");
  });
  test("a build that waits in line is not hung", async () => {
    const c = later(10 * HOUR);
    const w = world({ now: c.now, gh: quiet({ queued: [{ status: "queued", name: "Claude Code", head_branch: "main" }] }) }); const { t } = await sentAt(w, c);
    await t.sweep(); assert.equal(w.alerts.length, 0); assert.equal(w.book().records[0].state, "sent");
    const c2 = later(10 * HOUR), other = world({ now: c2.now, gh: quiet({ running: [{ status: "in_progress", name: "Claude Code", head_branch: "claude/issue-9-x" }] }) }); // another issue's run
    await (await sentAt(other, c2)).t.sweep(); assert.equal(other.alerts.length, 1);
  });
  test("a pull request found on GitHub, or a closed issue, settles it instead of ringing", async () => {
    for (const extra of [{ pulls: [{ number: 5, body: "Closes #7", created_at: "2026-12-31T01:00:00Z" }] }, { issue: { state: "closed", closed_at: "2026-12-31T01:00:00Z" } }]) {
      const c = later(10 * HOUR); const w = world({ now: c.now, gh: quiet(extra) }); const { t } = await sentAt(w, c);
      await t.sweep(); assert.equal(w.alerts.length, 0); assert.equal(w.book().records[0].state, "finished");
    }
  });
  test("one build, one alert: the stall alert already rang, so hung stays quiet; and it is still marked lost", async () => {
    const c = later(10 * HOUR); const w = world({ now: c.now, gh: quiet() }); const { t } = await sentAt(w, c);
    w.data.set("stall:o/r#7@2026-12-31T00:00:00Z", 1);
    await t.sweep(); assert.equal(w.alerts.length, 0); assert.equal(w.book().records[0].state, "lost");
    const c3 = later(10 * HOUR), w2 = world({ now: c3.now, gh: quiet() }); await (await sentAt(w2, c3)).t.sweep();
    assert.ok(w2.data.has("stall:o/r#7@2026-12-31T00:00:00Z")); // the stall sweep now skips it
  });
  test("a private build's alert has no title and no link; a paused Harbor changes nothing", async () => {
    const c = later(10 * HOUR); const w = world({ now: c.now, gh: quiet(), priv: true }); await (await sentAt(w, c)).t.sweep();
    assert.equal(w.alerts.length, 1); assert.ok(!("url" in w.alerts[0])); assert.doesNotMatch(JSON.stringify(w.alerts[0]), /Make it/);
    const p = world({ now: c.now, gh: quiet(), paused: true }); await (await sentAt(p, c)).t.sweep();
    assert.equal(p.alerts.length, 0); assert.equal(p.book().records[0].state, "sent");
  });
  test("a clock before the last word is not hung", async () => {
    const c = later(0); const w = world({ now: c.now, gh: quiet() }); const { t } = await sentAt(w, c);
    c.c.n = T0 - 50 * HOUR; await t.sweep(); assert.equal(w.alerts.length, 0);
  });
});

describe("events from GitHub", () => {
  test("empty facts give nothing; junk dates are skipped", () => {
    assert.deepEqual(eventsFrom({ issue: 1, comments: [], pulls: [] }, 0), []);
    assert.deepEqual(eventsFrom({ issue: 1, comments: [{ created_at: "nope", user: { login: "claude[bot]" } }], pulls: [{ created_at: "x", body: "Closes #1" }] }, 0), []);
  });
  test("bookEvent on an id not on record is not an invented record", () => {
    const b = { records: [], refs: {} };
    assert.equal(bookEvent(b, "t", { type: "heard", at: 1 }).record, null);
  });
});
