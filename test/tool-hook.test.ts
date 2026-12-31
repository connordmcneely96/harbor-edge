// #499 (runway 133, part 1): watch, fix or stop a tool call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHooks, record, run } from "../src/tool-hook.ts";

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
