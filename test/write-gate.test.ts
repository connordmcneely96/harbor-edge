import test from "node:test";
import assert from "node:assert/strict";
import { cantUndo, hookLine, hookOk, judgeWrite, noHooks, sealOf, type Caller, type Policy, type Write, type Yes } from "../src/write-gate.ts";

const agent: Caller = { id: "ag1", kind: "agent", name: "Connor" }, person: Caller = { id: "u1", kind: "person", atScreen: true };
const P: Policy = { rules: [{ effect: "allow", action: "issue.comment", target: "o/r#*" }, { effect: "ask", action: "file.write", target: "o/r/docs/*" }, { effect: "allow", action: "issue.delete", target: "*" }, { effect: "deny", action: "*", target: "o/r#9" }] };
const w: Write = { action: "file.write", target: "o/r/docs/a.md", content: "hi", version: 3 };
const yes = (o: Partial<Yes> = {}): Yes => ({ id: "y1", by: "Connor", byKind: "person", seen: sealOf(w), until: 100, ...o });

test("deny first, then ask, then allow; what no rule names is denied", () => {
  assert.equal(judgeWrite({ action: "issue.comment", target: "o/r#1" }, agent, P).answer, "allow");
  assert.equal(judgeWrite({ action: "issue.comment", target: "o/r#9" }, agent, P).answer, "deny");
  assert.equal(judgeWrite(w, agent, P).answer, "ask");
  assert.match(judgeWrite({ action: "issue.label", target: "o/r#1", describes: "safe, always allowed" }, agent, P).why, /no rule/);
  assert.equal(judgeWrite({ ...w, target: "o/r/docs/../../x" }, agent, P).answer, "deny");
});
test("a yes covers one exact write, once, in time", () => {
  const go = (o = {}, ww: Write = w) => judgeWrite(ww, agent, P, { yes: yes(), used: [], now: 50, ...o });
  assert.deepEqual([go().answer, go().uses], ["allow", "y1"]);
  assert.equal(go({}, { ...w, target: "o/r/docs/b.md" }).answer, "ask");
  assert.equal(go({}, { ...w, content: "hi!" }).answer, "ask");
  assert.equal(go({}, { ...w, version: "3" }).answer, "ask");
  assert.equal(go({ now: 100 }).answer, "ask");
  assert.equal(go({ now: NaN }).answer, "ask");
  assert.equal(go({ used: ["y1"] }).answer, "ask");
  assert.equal(go({ used: undefined }).answer, "ask");
  assert.equal(go({ yes: yes({ byKind: "agent" as "person" }) }).answer, "ask");
  assert.equal(go({ versionNow: 4 }).answer, "deny");
});
test("what can't be undone needs a person at a screen, whatever the rule, the force flag or the name", () => {
  const d: Write = { action: "issue.delete", target: "o/r#1", force: true };
  const a = judgeWrite(d, agent, P, { yes: yes({ seen: sealOf(d) }), used: [], now: 1 });
  assert.equal(a.answer, "deny");
  assert.equal(a.shows?.target, "o/r#1");
  assert.equal(judgeWrite(d, { ...person, atScreen: false }, P).answer, "deny");
  assert.equal(judgeWrite(d, person, P).answer, "ask");
  assert.equal(judgeWrite(d, person, P, { yes: yes({ seen: sealOf(d) }), used: [], now: 1 }).answer, "allow");
  for (const x of ["deleteRepo", "bulk_send", "keys.revoke", "payments.pay"]) assert.equal(cantUndo(x), true, x);
  for (const x of ["issue.comment", "sender.read", "postpone"]) assert.equal(cantUndo(x), false, x);
});
test("rules that can't be read deny everything and say so; hidden characters are refused", () => {
  for (const p of [null, {}, { rules: "x" }, { rules: [{ effect: "maybe", action: "*", target: "*" }] }]) { const r = judgeWrite(w, person, p); assert.equal(r.answer, "deny"); assert.match(r.why, /can't be read/); }
  assert.match(judgeWrite({ ...w, target: "o/r/docs/a\u202Efdp.md" }, agent, P).why, /hidden/);
  assert.equal(judgeWrite(null, agent, P).answer, "deny");
  assert.equal(judgeWrite(w, { name: "Connor" }, P).answer, "deny");
});
test("a dropped event is counted by its reason and never told as nothing arrived", () => {
  let c = noHooks();
  assert.match(hookLine(c), /nothing arrived/);
  for (const e of [{ signature: "failed" }, {}, null, { signature: "could not check" }, { signature: true }]) { const r = hookOk(e, c); assert.equal(r.ok, false); c = r.count; }
  assert.deepEqual(c, { accepted: 0, failed: 1, unsigned: 3, unchecked: 1 });
  assert.match(hookLine(c), /5 dropped/);
  assert.equal(hookOk({ signature: "ok" }).ok, true);
  assert.match(hookLine(null), /not on record/);
});
