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

// ── Watch only (runway 187, part 2) ──
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { NAMED_ACTIONS, WRITE_RULES, WEEK_MS, failedSaves, nameWrite, resetFailedSaves, watchHook, writeWatchLine, watchWrite } from "../src/write-gate.ts";

/** Real SQLite (the same engine as the Durable Object's), with the faults a test can switch on. */
function fakeSql(opts: { failInsert?: boolean; failRead?: boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  return {
    get writes() { return db.prepare("SELECT * FROM write_watch ORDER BY rowid").all() as any[]; },
    get hooks() { return db.prepare("SELECT * FROM hook_watch ORDER BY rowid").all() as any[]; },
    exec(q: string, ...a: any[]) {
      if (opts.failInsert && /^INSERT/.test(q)) throw new Error("storage down");
      if (opts.failRead && /^SELECT/.test(q)) throw new Error("storage down");
      const st = db.prepare(q);
      const rows = /^SELECT/.test(q) ? (st.all(...a) as Record<string, unknown>[]) : (st.run(...a), []); // runs now, as the Durable Object's exec does
      return { toArray: () => rows };
    },
  };
}

test("every write the code makes on GitHub is named by a rule (the test reads the code)", () => {
  const sources = ["src/intake.ts", "src/loop-rules.ts"].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
  const seen = new Set<string>(), tidy = (raw: string) => raw.replace(/^[`"]|[`"]$/g, "").replace(/^\/repos\/\$\{[^}]*\}/, "/repos/o/r").replace(/\$\{[^}]*\}/g, "7");
  for (const src of sources) for (const m of src.matchAll(/gh\(\s*(?:"(POST|PUT|PATCH|DELETE)"|id \? "PATCH" : "POST")\s*,\s*(id \? `[^`]*` : `[^`]*`|[`"][^,]*?[`"])\s*[,)]/g)) {
    if (m[2]!.startsWith("id ?")) { const [, yes, no] = /^id \? (`[^`]*`) : (`[^`]*`)$/.exec(m[2]!)!; seen.add(`PATCH ${tidy(yes!)}`); seen.add(`POST ${tidy(no!)}`); }
    else seen.add(`${m[1]} ${tidy(m[2]!)}`);
  }
  // The multi-line writes the pattern above can't span: state them here so a change in intake.ts that drops one is noticed.
  for (const needle of [`this.gh("PUT", \`/repos/\${repo}/contents/\${path}\``, `this.gh("PUT", \`/repos/\${repo}/pulls/\${pr}/merge\``, `this.gh("POST", \`/repos/\${repo}/dispatches\``, `this.gh("POST", \`/repos/\${repo}/actions/runs/\${run}/cancel\``, `/labels/\${GUARD_LABEL}`]) assert.ok(sources[0]!.includes(needle), `the code no longer has: ${needle}`);
  assert.ok(seen.size >= 8, `the scan found only ${seen.size} writes: it is reading nothing`);
  const unnamed = [...seen].filter((k) => nameWrite(k.split(" ")[0]!, k.split(" ")[1]!, k.includes("/issues/7") && !k.includes("comments") ? { state: "closed" } : undefined).write.action.startsWith("other."));
  assert.deepEqual(unnamed, [], "a write no rule names");
});
test("a path is named by what it does, not by its words", () => {
  const n = (m: string, p: string, b?: unknown) => nameWrite(m, p, b);
  assert.deepEqual(n("POST", "/repos/o/r/issues").write, { action: "issue.create", target: "o/r" });
  assert.deepEqual(n("POST", "/repos/o/r/issues/4/comments").write, { action: "issue.comment", target: "o/r#4" });
  assert.equal(n("POST", "/repos/o/r/issues/4/labels").write.action, "issue.label");
  assert.equal(n("DELETE", "/repos/o/r/issues/4/labels/touches-checks").write.action, "issue.unlabel");
  assert.equal(n("PATCH", "/repos/o/r/issues/4", { state: "closed" }).write.action, "issue.done");
  assert.equal(n("PATCH", "/repos/o/r/issues/4", { body: "x" }).write.action, "issue.update");
  assert.equal(n("PATCH", "/repos/o/r/issues/4").write.action, "issue.update");
  assert.deepEqual(n("PUT", "/repos/o/r/contents/knowledge/sources/a%20b.md").write, { action: "file.write", target: "o/r/knowledge/sources/a b.md" });
  assert.deepEqual([n("PUT", "/repos/o/r/pulls/9/merge").write.action, n("PUT", "/repos/o/r/pulls/9/merge").caller.kind], ["pr.merge", "person"]);
  assert.equal(n("POST", "/repos/o/r/issues?x=1").write.action, "issue.create");
  for (const a of NAMED_ACTIONS) assert.ok(WRITE_RULES.rules.some((r) => r.action === a));
  // a new kind of write, a lost path, and odd input are not named
  for (const [m, p] of [["POST", "/repos/o/r/hooks"], ["DELETE", "/repos/o/r"], ["POST", "/user/repos"], ["POST", ""], ["", "/repos/o/r/issues"], ["POST", "/repos/o/r/issues/x/comments"]]) assert.match(n(m!, p!).write.action, /^other\./, `${m} ${p}`);
  assert.doesNotThrow(() => nameWrite(undefined as any, null as any));
});
test("the merge rule: a person's tap is allowed; a script or agent never is; closing an issue can be undone", () => {
  const j = (m: string, p: string, b?: unknown) => { const x = nameWrite(m, p, b); return judgeWrite(x.write, x.caller, WRITE_RULES); };
  assert.equal(j("PUT", "/repos/o/r/pulls/9/merge").answer, "ask"); // final: a person at a screen still needs the yes
  const x = nameWrite("PUT", "/repos/o/r/pulls/9/merge");
  assert.equal(judgeWrite(x.write, { ...x.caller, kind: "script" }, WRITE_RULES).answer, "deny");
  assert.equal(j("PATCH", "/repos/o/r/issues/4", { state: "closed" }).answer, "allow");
  for (const a of [["POST", "/repos/o/r/issues"], ["POST", "/repos/o/r/issues/1/comments"], ["POST", "/repos/o/r/issues/1/labels"], ["DELETE", "/repos/o/r/issues/1/labels/x"], ["PUT", "/repos/o/r/contents/a.md"], ["POST", "/repos/o/r/dispatches"]]) assert.equal(j(a[0]!, a[1]!).answer, "allow", a.join(" "));
});
test("watching counts and names what no rule names, and never stops the write", () => {
  const sql = fakeSql(), now = 1_000_000_000;
  watchWrite(sql, "POST", "/repos/o/r/issues/1/comments", { body: "SECRET WORDS" }, now);
  watchWrite(sql, "POST", "/repos/o/r/hooks", { name: "SECRET" }, now);
  watchWrite(sql, "POST", "/repos/o/r/hooks", undefined, now);
  watchWrite(sql, "PATCH", "/repos/o/r/issues/2", { state: "closed" }, now);
  const line = writeWatchLine(sql, now + 1000);
  assert.match(line, /watch only, nothing is stopped/);
  assert.match(line, /4 writes seen this week, 2 no rule names \(/);
  assert.match(line, /other\.post on \/repos\/o\/r\/hooks \(2 times\)/);
  assert.doesNotMatch(JSON.stringify(sql.writes), /SECRET/);
  assert.deepEqual(Object.keys(sql.writes[0]).sort(), ["action", "answer", "at", "target", "why"]);
  assert.equal(watchWrite(sql, "POST", "/x", null, now), undefined);
});
test("the week's edge: a write exactly a week old is out, one a millisecond younger is in", () => {
  const sql = fakeSql(), now = 5 * WEEK_MS;
  watchWrite(sql, "POST", "/repos/o/r/hooks", undefined, now - WEEK_MS);
  assert.match(writeWatchLine(sql, now), /no writes seen this week/);
  watchWrite(sql, "POST", "/repos/o/r/hooks", undefined, now - WEEK_MS + 1);
  assert.match(writeWatchLine(sql, now), /1 writes seen this week, 1 no rule names/);
});
test("a name with odd characters is counted as refused, not lost", () => {
  const sql = fakeSql(), now = 10_000_000;
  watchWrite(sql, "PUT", "/repos/o/r/contents/a%E2%80%AEfdp.md", undefined, now);
  watchWrite(sql, "PUT", "/repos/o/r/contents/%E0%A4%A", undefined, now);
  watchWrite(sql, "POST", `/repos/o/r/hooks/${"x".repeat(5000)}`, undefined, now);
  assert.equal(sql.writes.length, 3);
  assert.deepEqual(sql.writes.map((x) => x.answer), ["deny", "allow", "deny"]);
  assert.ok(sql.writes.every((x) => x.target.length <= 120));
});
test("storage down: the watch says nothing, throws nothing, and the three answers stay apart", () => {
  resetFailedSaves();
  const down = fakeSql({ failInsert: true });
  assert.doesNotThrow(() => { watchWrite(down, "POST", "/repos/o/r/issues", {}, 1); watchHook(down, { signature: "ok" }, 1); });
  assert.equal(failedSaves(), 2);
  assert.match(writeWatchLine(fakeSql(), 1), /not on record yet.*2 records could not be saved/);
  assert.match(writeWatchLine(fakeSql({ failRead: true }), 1), /could not read it/);
  const empty = fakeSql(); watchWrite(empty, "POST", "/repos/o/r/issues", {}, 1);
  assert.match(writeWatchLine(empty, 2), /1 writes seen/);
  assert.doesNotMatch(writeWatchLine(empty, 2), /not on record|could not read it/);
  assert.match(writeWatchLine(null as any, 1), /could not read it/);
  resetFailedSaves();
  assert.doesNotMatch(writeWatchLine(fakeSql(), 1), /could not be saved/);
});
test("outside events: let in and dropped are counted by reason; none is never 'nothing arrived' while drops are unseen", () => {
  resetFailedSaves();
  const sql = fakeSql(), now = 100;
  for (const e of [{ signature: "ok" }, { signature: "ok" }, { signature: "failed" }, {}, { signature: "could not check" }, null]) watchHook(sql, e, now);
  assert.deepEqual(sql.hooks.map((h) => h.outcome), ["accepted", "accepted", "failed", "unsigned", "unchecked", "unsigned"]);
  watchWrite(sql, "POST", "/repos/o/r/issues", {}, now);
  assert.match(writeWatchLine(sql, now + 1), /2 let in, 4 dropped \(1 wrong signature, 2 without one, 1 not checked\)/);
  const none = fakeSql(); watchWrite(none, "POST", "/repos/o/r/issues", {}, now);
  assert.doesNotMatch(writeWatchLine(none, now + 1), /nothing arrived/);
  assert.match(writeWatchLine(none, now + 1), /none let in this week.*not counted here yet/);
});
test("the watch sits in gh() before the write and nothing awaits it", () => {
  const src = readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8"), i = src.indexOf("private async gh(");
  const body = src.slice(i, src.indexOf("private async ghCall(", i));
  assert.ok(/watchWrite\(this\.ctx\.storage\.sql, method, path, body\);/.test(body) && !/(await|\.then)[^;\n]*watchWrite/.test(body));
  assert.ok(body.indexOf("watchWrite") < body.indexOf("this.ghCall(method, path, body); logWrite"));
});
test("review: a normal day is quiet, and a file's own name is not kept", () => {
  const sql = fakeSql(), now = 1000;
  watchWrite(sql, "PUT", "/repos/o/r/pulls/9/merge", { sha: "a" }, now); watchWrite(sql, "PATCH", "/repos/o/r/issues/2", { state: "closed" }, now); watchWrite(sql, "PUT", "/repos/o/r/contents/knowledge/specs/my-secret-plan.md", {}, now);
  assert.match(writeWatchLine(sql, now + 1), /3 writes seen this week, 0 no rule names\. /);
  assert.equal(sql.writes[2].target, "o/r/knowledge/specs/"); assert.doesNotMatch(JSON.stringify(sql.writes), /secret-plan/);
});
