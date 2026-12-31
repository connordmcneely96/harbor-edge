// #499 (runway 133, part 1): watch, fix or stop a tool call.
import { test } from "node:test";
import { verdictOf } from "../src/breaker-use.ts";
import assert from "node:assert/strict";
import { HARBOR_HOOKS, LOG_KEY, LOG_MAX, addRecord, hookLine, inspect, makeHooks, record, run, stopText, type HookRecord } from "../src/tool-hook.ts";

const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);

test("proof: a broken rule stops the call and names which rule broke", () => {
  const hooks = makeHooks([
    { name: "exploder", tool: "read", reason: "test throw", action: "stop", match: () => { throw new Error("boom"); } },
  ]);
  const res = run({ tool: "read", args: { path: "a.txt" } }, hooks, T0);
  assert.equal(res.outcome, "stop");
  assert.equal(res.rule, "exploder");
  assert.match(res.reason, /threw an error/i);
});

test("proof: two changes both happen in order", () => {
  const hooks = makeHooks([
    {
      name: "add-limit", tool: "list", reason: "cap results", action: "change",
      match: () => true,
      apply: (c) => ({ ...c, args: { ...c.args, limit: 20 } }),
    },
    {
      name: "point-test-folder", tool: "list", reason: "use test folder", action: "change",
      match: () => true,
      apply: (c) => ({ ...c, args: { ...c.args, path: "repo/test", orderCheck: c.args?.limit } }),
    },
  ]);
  const res = run({ tool: "list", args: { path: "repo" } }, hooks, T0);
  assert.equal(res.outcome, "changed");
  assert.deepEqual(res.changes, ["add-limit", "point-test-folder"]);
  assert.equal(res.call.args?.limit, 20);
  assert.equal(res.call.args?.orderCheck, 20);
});

test("proof: a change that widens a path stops the call", () => {
  const hooks = makeHooks([
    {
      name: "widener", tool: "read", reason: "bad change", action: "change",
      match: () => true,
      apply: (c) => ({ ...c, args: { ...c.args, path: "/etc" } }),
    },
  ]);
  const res = run({ tool: "read", args: { path: "/etc/safe/sub" } }, hooks, T0);
  assert.equal(res.outcome, "stop");
  assert.match(res.reason, /widened path/i);
});

test("proof: stop wins over an earlier change", () => {
  const hooks = makeHooks([
    { name: "c", tool: "*", reason: "r", action: "change", match: () => true, apply: (c) => ({ ...c, args: { ...c.args, a: 1 } }) },
    { name: "s", tool: "*", reason: "no", action: "stop", match: () => true },
  ]);
  const res = run({ tool: "x", args: {} }, hooks, T0);
  assert.equal(res.outcome, "stop");
  assert.equal(res.rule, "s");
});

test("proof: the record of a call with a key in it holds no key", () => {
  const secret = "sk_test_" + "1234567890abcdef";
  const rec = record({ tool: "http", args: { token: secret } } as never, { outcome: "stop", rule: "no-keys" }, T0);
  assert.equal(JSON.stringify(rec).includes(secret), false);
  assert.deepEqual(rec, { tool: "http", rule: "no-keys", outcome: "stop", time: T0 });
});

test("proof: a tool nobody has a rule for passes and is noted", () => {
  const res = run({ tool: "ping", args: {} }, makeHooks([]), T0);
  assert.equal(res.outcome, "allow");
  assert.ok(res.notes.some((n) => /no rule for tool "ping"/.test(n)));
});

test("break cases: rule without name or reason refused; unreadable call stopped", () => {
  assert.throws(() => makeHooks([{ name: "", tool: "*", reason: "r", action: "note", match: () => true }]));
  assert.throws(() => makeHooks([{ name: "ok", tool: "*", reason: "", action: "note", match: () => true }]));
  assert.equal(run(null, makeHooks([]), T0).status, "could not read");
});

const change = (apply: (c: { tool: string; args?: Record<string, unknown> }) => never | { tool: string; args?: Record<string, unknown> }) =>
  makeHooks([{ name: "c", tool: "*", reason: "r", action: "change", match: () => true, apply }]);

test("review: a change cannot swap the tool, leave the folder, drop the path or switch on force", () => {
  const call = { tool: "read", args: { path: "repo/test" } };
  assert.equal(run(call, change((c) => ({ ...c, tool: "delete" })), T0).outcome, "stop");
  for (const path of ["/etc", "repo/other", "repo/test/../..", "repo/test*", "repo"]) {
    assert.equal(run(call, change((c) => ({ ...c, args: { path } })), T0).outcome, "stop", path);
  }
  assert.equal(run(call, change((c) => ({ ...c, args: {} })), T0).outcome, "stop");
  assert.equal(run(call, change((c) => ({ ...c, args: { ...c.args, force: true } })), T0).outcome, "stop");
  assert.equal(run(call, change((c) => ({ ...c, args: { path: "repo/test/a" } })), T0).outcome, "changed");
});

test("review: a stop rule is checked again after a change", () => {
  const hooks = makeHooks([
    { name: "add", tool: "*", reason: "r", action: "change", match: () => true, apply: (c) => ({ ...c, args: { ...c.args, limit: 999 } }) },
    { name: "too-many", tool: "*", reason: "no", action: "stop", match: (c) => Number(c.args?.limit) > 100 },
  ]);
  const res = run({ tool: "list", args: {} }, hooks, T0);
  assert.equal(res.outcome, "stop");
  assert.equal(res.rule, "too-many");
});

test("review: rules that did not load stop the call, and a call that loops is unreadable, not a crash", () => {
  assert.equal(run({ tool: "read" }, null as never, T0).outcome, "stop");
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(run({ tool: "read", args: { loop } }, makeHooks([]), T0).status, "could not read");
});

// ── #558 (runway 133, part 2): Harbor's three rules, the log and the status line ──
const KEY = "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx";
const nest = (n: number, leaf: unknown): unknown => { let v = leaf; for (let i = 0; i < n; i++) v = { a: v }; return v; };
const ins = (tool: string, args: Record<string, unknown>) => inspect({ tool, args }, undefined, T0);

test("part 2: Harbor's rules loaded", () => assert.deepEqual(HARBOR_HOOKS?.map((r) => r.name), ["secret-in-call", "personal-data", "can-change-things"]));

test("part 2 proof: a key in a value stops the call with rule, reason and what to do instead", () => {
  const r = ins("search_templates", { query: `use ${KEY} please` });
  assert.equal(r.outcome, "stop");
  assert.equal(r.rule, "secret-in-call");
  const t = stopText(r, "search_templates");
  assert.match(t, /Rule: secret-in-call\. Why: .+\. Instead: remove it/);
  assert.ok(t.length < 200, "survives the agent's 200-character cut");
});
test("part 2 proof: other key shapes stop too", () => {
  for (const v of ["ghp_" + "a".repeat(36), "AKIA" + "A".repeat(16), "xoxb-1234567890-abcdef", "Bearer abcdefghijklmnopqrstuvwx", "-----BEGIN RSA PRIVATE KEY-----", "api_key=abcdef123456789", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4"]) {
    assert.equal(ins("t", { x: [v] }).outcome, "stop", v);
  }
});
test("part 2 proof: a key split over two values stops", () => {
  assert.equal(ins("t", { a: KEY.slice(0, 14), b: KEY.slice(14) }).outcome, "stop");
  assert.equal(ins("t", { a: { k: KEY.slice(0, 9) }, b: [KEY.slice(9)] }).outcome, "stop");
});
test("part 2 proof: a value nested ten deep is still read, and the same call without the key goes through", () => {
  assert.equal(ins("t", { q: nest(10, KEY) as never }).outcome, "stop");
  const clean = ins("t", { q: nest(10, "inbox") as never });
  assert.equal(clean.outcome, "allow");
  assert.equal(clean.rule, "none");
  assert.equal(ins("t", { q: nest(10, "inbox") as never }).call.args!.q !== undefined, true);
});
test("part 2 proof: nested too deep to read stops the call and names the rule", () => {
  const r = ins("t", { q: nest(300, "x") as never });
  assert.equal(r.outcome, "stop");
  assert.ok(r.rule === "secret-in-call" || r.status === "could not read", r.rule);
});
test("part 2 proof: an email or phone number is noted, not stopped", () => {
  for (const v of ["mail ana@example.com", "call +1 (415) 555-0132", "4155550132"]) {
    const r = ins("t", { q: v });
    assert.equal(r.outcome, "allow", v);
    assert.deepEqual(r.noted, ["personal-data"], v);
    assert.equal(r.record.rule, "personal-data");
  }
  assert.deepEqual(ins("t", { q: "version 1.2.3 on 2026-12-31, id 12345" }).noted, []);
});
test("part 2 proof: a tool that can change things is noted, and a read tool is not", () => {
  assert.deepEqual(ins("create_bot", {}).noted, ["can-change-things"]);
  assert.deepEqual(ins("search_templates", {}).noted, []);
  assert.deepEqual(ins("delete-page", { q: "a@b.co" }).noted, ["personal-data", "can-change-things"]);
  assert.equal(ins("delete-page", { q: "a@b.co" }).record.rule, "personal-data+can-change-things");
});
test("part 2 proof: a rule that throws stops the call and names itself; rules that cannot be read stop it", () => {
  const bad = makeHooks([{ name: "boom", tool: "*", reason: "x", action: "note", match: () => { throw new Error("no"); } }]);
  const r = inspect({ tool: "t", args: {} }, bad, T0);
  assert.equal(r.outcome, "stop"); assert.equal(r.rule, "boom");
  for (const none of [null, undefined as never, "x" as never]) {
    const u = inspect({ tool: "t", args: {} }, none === undefined ? null : none, T0);
    assert.equal(u.outcome, "stop"); assert.equal(u.status, "could not read");
  }
});
test("part 2 proof: empty, odd and circular input never throws and never passes", () => {
  for (const c of [undefined, null, {}, [], "x", { tool: "" }, { tool: "   " }, { tool: 5 }]) assert.equal(inspect(c, undefined, T0).outcome, "stop", JSON.stringify(c));
  const loop: Record<string, unknown> = {}; loop.self = loop;
  assert.equal(inspect({ tool: "t", args: loop }, undefined, T0).outcome, "stop");
  assert.equal(inspect({ tool: "t" }, undefined, T0).outcome, "allow", "no args is a call with nothing in it");
  const odd = inspect({ tool: "se\u200barch\u0000 \n tool", args: {} }, undefined, T0);
  assert.equal(odd.record.tool, "search tool");
});

function store() {
  let data = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  return {
    data,
    get: async (k: string) => data.get(k),
    // a real transaction: one at a time, applied whole
    transaction: <R>(fn: (tx: { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void> }) => Promise<R>) => {
      const next = chain.then(async () => { const copy = new Map(data); const out = await fn({ get: async <T>(k: string) => copy.get(k) as T | undefined, put: async (k, v) => void copy.set(k, JSON.parse(JSON.stringify(v))) }); data = copy; return out; });
      chain = next.catch(() => {});
      return next;
    },
    snapshot: () => data,
  };
}
const rec = (n: number, o: Partial<HookRecord> = {}): HookRecord => ({ tool: "t" + n, rule: "r", outcome: "stop", time: T0, ...o });

test("part 2 proof: the log keeps the newest 200, two at once both land, and a record holds no value", async () => {
  const s = store();
  await Promise.all(Array.from({ length: 250 }, (_, i) => addRecord(s as never, rec(i))));
  const log = s.snapshot().get(LOG_KEY) as HookRecord[];
  assert.equal(log.length, LOG_MAX);
  assert.equal(log[199]!.tool, "t249");
  assert.equal(log[0]!.tool, "t50");
  // the record built from a planted call holds the four fields and none of the values
  const planted = inspect({ tool: "search", args: { q: `${KEY} ana@example.com` } }, undefined, T0);
  await addRecord(s as never, { ...planted.record, args: { q: KEY } } as never);
  const text = JSON.stringify(s.snapshot().get(LOG_KEY));
  assert.ok(!text.includes("sk-ant") && !text.includes("ana@") && !text.includes("args"));
  assert.deepEqual(Object.keys((s.snapshot().get(LOG_KEY) as HookRecord[]).at(-1)!).sort(), ["outcome", "rule", "time", "tool"]);
});
test("part 2 proof: a damaged log is not overwritten and not read as empty", async () => {
  const s = store(); s.data.set(LOG_KEY, "garbage");
  await assert.rejects(addRecord(s as never, rec(1)));
  assert.equal(s.data.get(LOG_KEY), "garbage");
  assert.match(await hookLine(s as never, T0), /could not read the log/);
  await assert.rejects(addRecord(s as never, { outcome: "nope" } as never));
});
test("part 2 proof: the status line keeps three answers apart and says what is covered", async () => {
  const s = store();
  const say = (n = T0) => hookLine(s as never, n);
  assert.match(await say(), /no calls on record yet/);
  assert.match(await say(), /Grok, Gemini or the builder are not covered/);
  const bad = { get: async () => { throw new Error("down"); } };
  assert.match(await hookLine(bad as never, T0), /could not read the log/);
  await addRecord(s as never, rec(1)); await addRecord(s as never, rec(2, { rule: "q" })); await addRecord(s as never, rec(3, { outcome: "allow", rule: "personal-data" })); await addRecord(s as never, rec(4, { outcome: "allow", rule: "none" }));
  assert.match(await say(), /2 stops this week \(q ×1, r ×1\) · 1 noted\./);
  await addRecord(s as never, rec(5, { time: "not on record" }));
  assert.match(await say(), /1 with no time on record/);
  const none = store(); await addRecord(none as never, rec(1, { outcome: "allow", rule: "none" }));
  assert.match(await hookLine(none as never, T0), /0 stops this week/);
});
test("part 2 proof: the week's edge is inclusive, one millisecond past it is out", async () => {
  const W = 7 * 24 * 3600 * 1000; const s = store();
  await addRecord(s as never, rec(1, { time: T0 - W })); await addRecord(s as never, rec(2, { time: T0 - W - 1 })); await addRecord(s as never, rec(3, { time: T0 + 1 }));
  assert.match(await hookLine(s as never, T0), / 1 stop this week/);
});
test("part 2 proof: a full log that still reaches into the week says 'at least'", async () => {
  const s = store();
  for (let i = 0; i < LOG_MAX; i++) await addRecord(s as never, rec(i));
  assert.match(await hookLine(s as never, T0), /at least 200 stops/);
});

test("review: a question about a secret is not a secret; a real one still stops", () => {
  const go = (args: Record<string, unknown>) => inspect({ tool: "search", args }, undefined, 1);
  for (const q of ["The secret: keeping boats afloat", "what does token = mean in this parser", "password: how do I reset it"]) assert.equal(go({ q }).outcome, "allow", q);
  assert.equal(go({ pageToken: "CAUQAA1234567890abcd" }).outcome, "allow");
  assert.equal(go({ q: "token: abcdefghijkl1234567890" }).rule, "secret-in-call");
  assert.equal(go({ a: { api_key: "abcdef1234567890" } }).rule, "secret-in-call");
  assert.deepEqual(go({ q: "2026-12-31 10:10" }).noted, []);
  assert.deepEqual(go({ q: "id 4096000000000" }).noted, []);
  assert.deepEqual(go({ q: "call +1 (903) 555-0147" }).noted, ["personal-data"]);
});

test("review: a call Harbor stopped is never counted against the server, whatever the tool is called", () => {
  const r = inspect({ tool: "network_timeout_search", args: { q: "token: abcdefghijkl1234567890" } }, undefined, 1);
  assert.equal(verdictOf({ error: new Error(stopText(r, "network_timeout_search")) }), "neutral");
});
