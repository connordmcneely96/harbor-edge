// Runway 91: a planted broken machine is reported as the machine, not as a failed fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { redText, whyJob, whyRed } from "../src/red.ts";
const job = (name: string, conclusion = "failure") => ({ name: "check", conclusion, steps: [{ name: "Set up job", conclusion: name === "Set up job" ? conclusion : "success" }, { name, conclusion }, { name: "Post Run actions/checkout@v4", conclusion: "skipped" }] });
test("the step that failed decides", () => {
  for (const n of ["Set up job", "Run actions/checkout@v4", "Run actions/setup-node@v4", "Run npm ci", "Run npm install --no-save playwright-core@1.63.0", "Install Node 24"]) assert.equal(whyJob(job(n))!.cause, "environment", n);
  for (const n of ["Typecheck", "Unit tests", "setup.sh embeds match the source files", "Look at the app on a phone", "Run npm test", "Run npm run typecheck"]) assert.equal(whyJob(job(n))!.cause, "change", n);
  assert.equal(whyJob(job("Unit tests", "timed_out"))!.cause, "change"); assert.equal(whyJob({ conclusion: "startup_failure" })!.cause, "environment"); assert.equal(whyJob({ conclusion: "failure", steps: [] })!.cause, "unread"); assert.equal(whyJob({ conclusion: "success" }), null);
});
test("the machine is blamed only when nothing else failed and the change doesn't touch the install", () => {
  assert.equal(whyRed([job("Run npm ci"), job("Unit tests")], ["src/a.ts"]).cause, "change");
  assert.equal(whyRed([job("Run npm ci")], ["src/a.ts"]).cause, "environment");
  for (const f of ["package.json", "package-lock.json", ".github/workflows/ci.yml"]) assert.equal(whyRed([job("Run npm ci")], [f]).cause, "change", f);
  assert.equal(whyRed([job("Run npm ci")], null).cause, "unread"); assert.equal(whyRed([], []).cause, "unread");
  assert.doesNotMatch(redText({ cause: "unread", where: "" }), /machine/);
});
test("in Harbor: a planted broken install tells the thread and the phone it is the machine", async () => {
  for (const [step, down, title, said] of [["Run npm ci", false, /check machine failed/, /machine, not the change/], ["Unit tests", false, /Build checks failure/, /"Unit tests" failed/], ["Run npm ci", true, /Build checks failure/, /a person needs to look/]] as [string, boolean, RegExp, RegExp][]) {
    const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), told: any[] = [], posts: string[] = [];
    const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
    const b = new IntakeBrain({ blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } } as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any;
    b.alert = async (a: any) => { told.push(a); return []; }; b.say = async (...a: unknown[]) => { posts.push(a.map(String).join(" ")); };
    b.gh = async (_m: string, p: string) => { if (down) throw new Error("GitHub → 502"); return p.includes("check-runs") ? { check_runs: [{ id: 9, conclusion: "failure", app: { slug: "github-actions" } }, { id: 8, conclusion: "success", app: { slug: "github-actions" } }] } : p.endsWith("/jobs/9") ? job(step) : [{ filename: "src/a.ts" }]; };
    sql.exec("INSERT INTO items (id, title, space_id, message_id) VALUES ('x1', 'A thing', 's', 'm')"); sql.exec("INSERT INTO pulls (repo, pr, item_id, url) VALUES ('o/r', 5, 'x1', 'u')");
    await b.onGitHub("check_suite", "", { action: "completed", repository: { full_name: "o/r" }, check_suite: { conclusion: "failure", head_sha: "abc", app: { slug: "github-actions" }, pull_requests: [{ number: 5 }] } });
    assert.equal(told.length, 1); assert.match(told[0].title, title); assert.match(told[0].body, said);
  }
});
