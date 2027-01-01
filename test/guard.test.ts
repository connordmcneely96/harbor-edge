// Runway 73: a change to its own judge is always named, and an ordinary change never is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { comment, findings, MARK } from "../src/guard.ts";
const f = (filename: string, x: object = {}) => ({ filename, status: "modified", changes: 2, patch: "@@ -1 +1 @@\n-a\n+b", ...x });
test("files that judge are named, also when renamed away", () => {
  for (const n of [".github/workflows/ci.yml", "src/guard.ts", "scripts/check-embeds.mjs", "src/merge.ts", "src/spec.ts", "harbor.config.env", "package.json", "AGENTS.md", ".claude/hooks/command-gate.mjs", ".claude/settings.json"]) assert.equal(findings([f(n)]).length, 1, n);
  assert.equal(findings([f("docs/old.yml", { status: "renamed", previous_filename: ".github/workflows/ci.yml" })]).length, 1);
  assert.match(findings([f("notes/a.txt", { status: "renamed", previous_filename: "test/a.test.ts" })])[0]!.why, /no longer runs/);
});
test("ordinary work and new tests are quiet", () => {
  assert.deepEqual(findings([f("src/later.ts"), f("harbor-app/app.js"), f("setup.sh"), f("AGENTS.md", { patch: "@@ -1 +1,2 @@\n a\n+b" }), f("harbor-app/settings.js"), f("src/merge-notes.ts"), f("test/new.test.ts", { status: "added", patch: "@@ -0,0 +1 @@\n+assert.ok(1);" }), f("test/a.test.ts", { patch: "@@ -1 +1,2 @@\n assert.ok(1)\n+assert.ok(2)" })]), []);
  assert.deepEqual(findings([]), []); assert.deepEqual(findings(null), []);
});
test("a planted change that edits, skips or drops a test raises the flag", () => {
  for (const [x, re] of ([[{ patch: "-assert.equal(a, 1);\n+assert.equal(a, 2);" }, /1 existing check changed/], [{ patch: "-  assert.ok(a);\n-  assert.ok(b);\n+  assert.ok(a);" }, /2 checks removed, 1 added/], [{ patch: "+test.skip(\"x\", () => {" }, /skipped/], [{ patch: "+  it.only(\"x\"" }, /skipped/], [{ patch: "+test(\"x\", { skip: true }, () => {" }, /skipped/], [{ status: "removed", patch: "-x" }, /deleted/], [{ patch: undefined }, /too long/]] as [object, RegExp][])) assert.match(findings([f("test/a.test.ts", x)])[0]?.why ?? "none", re);
});
test("the comment can't be used to call people or break out", () => {
  const c = comment([{ file: "test/`@kurt`\n# hi.test.ts", why: "x" }]); assert.ok(c.startsWith(MARK)); assert.doesNotMatch(c, /@kurt|\n# hi/); assert.match(comment([]), /no longer/); assert.match(comment([], true), /too many/);
});

test("in Harbor: one label and one comment per pull request, a new push updates it, and nothing repeats", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>();
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any; b.riskPull = async () => {}; // the risk card has its own test (test/risk.test.ts)
  let files: object[] = [f(".github/workflows/ci.yml")], down = false; const sent: string[] = [];
  b.ghCall = async (m: string, p: string, x?: { body?: string }) => { if (m === "GET") { if (down) throw new Error("GitHub GET → 502"); return p.includes("/files") ? files : []; } sent.push(`${m} ${p.replace("/repos/o/r/issues", "")}${x?.body ? ` ${x.body.includes("no longer") ? "cleared" : "listed"}` : ""}`); return { id: 77 }; };
  const hook = (sha: string, action = "synchronize") => b.onGitHub("pull_request", "", { action, repository: { full_name: "o/r" }, pull_request: { number: 5, title: "T", html_url: "u", body: "", state: "open", head: { sha, ref: "x" } } });
  await Promise.all([hook("a", "opened"), hook("a")]); await hook("a");
  assert.deepEqual(sent, ["POST /5/labels", "POST /5/comments listed"]);
  down = true; await hook("b"); assert.equal(sent.length, 2, "unread is not clean");
  down = false; files = [f("src/later.ts")]; await hook("b"); await hook("b");
  assert.deepEqual(sent.slice(2), ["DELETE /5/labels/touches-checks", "PATCH /comments/77 cleared"]);
  const quiet = { number: 6, state: "open", body: "", head: { sha: "q", ref: "y" } }, late = { number: 7, state: "open", body: "", head: { sha: "z", ref: "y" } };
  await b.guardPull("o/r", quiet); assert.equal(sent.length, 4, "ordinary work is quiet");
  files = [f("src/merge.ts")]; b.gh = b.ghCall; const inner = b.ghCall; b.gh = async (m: string, p: string, x?: object) => (p.includes("/pulls?") ? [quiet, late, { ...quiet, number: 5, state: "closed" }] : inner(m, p, x));
  await b.taskSweep("o/r", []); await b.taskSweep("o/r", []);
  assert.deepEqual(sent.slice(4), ["POST /7/labels", "POST /7/comments listed"], "a missed webhook is caught by the sweep, once"); assert.equal(kv.has("guard:o/r#5"), false);
});
// enforces: r-da9171ca (AGENTS.md: "don't loosen that policy", the guard is not a pull_request_target workflow)
test("it isn't a workflow on pull_request_target any more", () => assert.equal(existsSync(new URL("../.github/workflows/check-guard.yml", import.meta.url)), false));

test("a key that can only read is told once, waited on, and tried again later; a passing limit is not blamed on the key", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>();
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any; b.riskPull = async () => {}; // the risk card has its own test (test/risk.test.ts)
  let tries = 0, why = "GitHub POST /x → 403 Resource not accessible by personal access token"; const told: any[] = []; b.alert = async (a: any) => { told.push(a); return []; };
  b.ghCall = async (m: string) => { if (m === "GET") return [f("src/merge.ts")]; tries++; throw new Error(why); };
  const pr = { number: 5, head: { sha: "a" } };
  for (let i = 0; i < 15; i++) await b.guardPull("o/r", pr);
  assert.equal(tries, 1, "one try, not one a sweep"); assert.equal(told.length, 1); assert.match(told[0].body, /Pull requests to Read and write/);
  kv.set("guard:o/r#5", { ...kv.get("guard:o/r#5"), refused: Date.now() - 7 * 3_600_000 });
  b.ghCall = async (m: string) => { if (m === "GET") return [f("src/merge.ts")]; tries++; return { id: 9 }; };
  await b.guardPull("o/r", pr); await b.guardPull("o/r", pr); assert.equal(tries, 3, "the label and the comment, once"); assert.equal(kv.get("guard:o/r#5").refused, undefined); assert.equal(told.length, 1);
  why = "GitHub POST /x → 403 You have exceeded a secondary rate limit"; b.ghCall = async (m: string) => { if (m === "GET") return [f("src/merge.ts")]; throw new Error(why); };
  await b.guardPull("o/r", { number: 6, head: { sha: "a" } }); assert.equal(told.length, 1); assert.equal(kv.get("guard:o/r#6"), undefined);
  b.ghCall = async (m: string, p: string) => { if (m !== "GET") throw new Error("GitHub POST /x → 403 no"); return p.includes("/pulls?") ? [] : { number: 5, state: "open", pull_request: {} }; };
  b.paused = async () => null; assert.match((await b.sayToRun("o/r", 5, "Go on with the second part", "Connor")).text, /Read and write/);
});
