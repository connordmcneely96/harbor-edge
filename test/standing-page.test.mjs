import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cronRunsPerWeek } from "../scripts/routine-table.mjs";
import { formatNightReport } from "../scripts/night-check.mjs";
import { decideNight, github, main, readWeek, weekPage } from "../scripts/standing-page.mjs";

const report = (o = {}) => formatNightReport({ exitCode: 0, fault: null, otherFaults: [], unreached: [], checked: ["Bridge"], ...o });
const fault = (screen = "Agents") => report({ exitCode: 1, fault: { screen, check: "back-works", expected: "Bridge", actual: "nothing @claude", picture: null, steps: ["Open Agents", "Go back"] } });
const quietLog = () => { const said = []; return { said, log: (x) => said.push(x), error: (x) => said.push(x) }; };
const fake = (open = null) => { const did = []; return { did, open: async () => open, create: async (...a) => did.push(["create", ...a]), update: async (...a) => did.push(["update", ...a]), close: async (...a) => did.push(["close", ...a]) }; };
const file = (t, text) => { const d = mkdtempSync(join(tmpdir(), "sp-")); t.after(() => rmSync(d, { recursive: true, force: true })); writeFileSync(join(d, "n.md"), text); return join(d, "n.md"); };

test("a fault opens one issue that calls nobody and starts nothing", () => {
  const d = decideNight({ code: 1, report: fault(), open: null }); assert.equal(d.do, "open"); assert.equal(d.title, "Night check: Agents, back-works"); assert.match(d.body, /1\. Open Agents/); assert.match(d.body, /--screen Agents/); assert.doesNotMatch(d.body, /@claude/); assert.match(d.body, /Nobody is building this/);
});

test("the same fault again changes nothing; another one replaces the text", () => {
  const a = decideNight({ code: 1, report: fault(), open: null }), open = { number: 9, title: a.title, body: `${a.body}\n` };
  assert.equal(decideNight({ code: 1, report: fault(), open }).do, "none"); const b = decideNight({ code: 1, report: fault("Bridge"), open }); assert.deepEqual([b.do, b.number, b.title], ["update", 9, "Night check: Bridge, back-works"]);
});

test("a clean run closes it, but not when a screen was missed", () => {
  const open = { number: 9, title: "x", body: "y" }; assert.equal(decideNight({ code: 0, report: report(), open }).do, "close"); assert.equal(decideNight({ code: 0, report: report(), open: null }).do, "none");
  const half = decideNight({ code: 0, report: report({ unreached: ["Agents"] }), open }); assert.equal(half.do, "none"); assert.match(half.why, /stays open/); assert.match(decideNight({ code: 0, report: report({ unreached: ["Agents"] }), open: null }).why, /not every screen/);
});

test("could not run is never nothing found", () => {
  assert.deepEqual(decideNight({ code: 2, report: report({ exitCode: 2, reason: "no Chrome", checked: [] }), open: null }), { do: "fail", why: "no Chrome" });
  for (const [code, r] of [[0, ""], [NaN, report()], [137, report()], [undefined, fault()]]) assert.equal(decideNight({ code, report: r, open: null }).do, "fail", String(code));
});

test("the night from the command line: saves, and says when it can't", async (t) => {
  const api = fake(), log = quietLog(); assert.equal(await main(["night", "--code", "1", "--report", file(t, fault())], { api, log, env: {} }), 0); assert.equal(api.did[0][0], "create"); assert.equal(api.did[0][3], "night-check");
  assert.equal(await main(["night", "--code", "1", "--report", file(t, fault())], { log, env: {} }), 2); assert.match(log.said.at(-1), /nothing was saved/);
  assert.equal(await main(["night", "--code", "0", "--report", "/no/such"], { api: fake(), log, env: {} }), 2); assert.equal(await main(["night", "--code", "", "--report", file(t, report())], { api: fake(), log, env: {} }), 2); assert.equal(await main(["day"], { log }), 2);
  const down = { ...fake(), open: async () => { throw new Error("GitHub said 502"); } }; assert.equal(await main(["night", "--code", "1", "--report", file(t, fault())], { api: down, log, env: {} }), 2); assert.match(log.said.at(-1), /502/);
});

test("only an issue the job wrote is touched", async () => {
  const seen = [], list = [{ number: 3, title: "fake", body: "b", user: { login: "stranger" } }, { number: 5, title: "pr", user: { login: "github-actions[bot]" }, pull_request: {} }, { number: 7, title: "ours", body: null, user: { login: "github-actions[bot]" } }];
  const gh = github({ repo: "o/r", token: "tok", fetchImpl: async (url, o) => { seen.push([o.method, url]); return { ok: !url.includes("/8"), status: 403, json: async () => list }; } });
  assert.deepEqual(await gh.open("night-check"), { number: 7, title: "ours", body: "" }); await gh.close(7, "gone"); assert.deepEqual(seen.slice(1).map((x) => x[0]), ["POST", "PATCH"]);
  await assert.rejects(gh.update(8, "t", "b"), (e) => /403/.test(e.message) && !/tok/.test(e.message));
});

function repo(t) {
  const d = mkdtempSync(join(tmpdir(), "wk-")); t.after(() => rmSync(d, { recursive: true, force: true }));
  const g = (when, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } }).trim();
  const save = (when, files, msg = "x") => { for (const [f, c] of Object.entries(files)) { mkdirSync(join(d, f, ".."), { recursive: true }); writeFileSync(join(d, f), c); } g(when, "add", "-A"); g(when, "commit", "-qm", msg); return g(when, "rev-parse", "HEAD"); };
  g("2026-01-01T00:00:00Z", "init", "-q"); return { d, g, save };
}
const AT = Date.parse("2026-01-20T00:00:00Z"), OLD = "2026-01-10T00:00:00Z", NEW = "2026-01-18T00:00:00Z";

test("the week: a stale page and only the new rule, and nothing left behind", (t) => {
  const r = repo(t); r.save(OLD, { "AGENTS.md": "- Always use Opus 4 for this.\n", "docs/a.md": "Run `scripts/old.mjs`.\n", "scripts/old.mjs": "1\n", "package.json": "{}" }); rmSync(join(r.d, "scripts/old.mjs")); r.save(NEW, { "AGENTS.md": "Hello.\n- Always use Opus 4 for this.\n- It has 200,000 tokens to work with.\n" });
  const n = readdirSync(tmpdir()).filter((x) => x.startsWith("week-")).length, p = readWeek({ cwd: r.d, now: AT });
  assert.match(p.body, /`docs\/a\.md` line 1 names `scripts\/old\.mjs`/); assert.match(p.body, /Only what is new/); assert.match(p.body, /200,000 tokens/); assert.doesNotMatch(p.body, /Opus 4/); assert.deepEqual(p.cant, []);
  assert.equal(readdirSync(tmpdir()).filter((x) => x.startsWith("week-")).length, n); assert.equal(r.g(NEW, "worktree", "list").split("\n").length, 1);
});

test("the week: when the model files changed the whole list is shown", (t) => {
  const r = repo(t), rule = { "AGENTS.md": "- Always use Opus 4 for this.\n", "package.json": "{}" }; r.save(OLD, { ...rule, "src/models.ts": "1\n" }); r.save(NEW, { "src/models.ts": "2\n" });
  const p = readWeek({ cwd: r.d, now: AT }); assert.match(p.body, /this is the whole list/); assert.match(p.body, /Opus 4/);
});

test("the week: no commit from a week ago is said, and unread rules are not 'nothing'", async (t) => {
  const r = repo(t); r.save(NEW, { "AGENTS.md": "x\n", "package.json": "{}" }); const log = quietLog(); assert.equal(await main(["week"], { cwd: r.d, now: AT, api: fake(), log, env: {} }), 2); assert.match(log.said.at(-1), /no commit from a week ago/);
  const p = weekPage({ desk: { prs: [], findings: [], changesMd: "" }, before: { status: "ok", findings: [] }, after: { status: "could not read", findings: [] }, newModel: false, from: "a".repeat(40), to: "b".repeat(40), date: "x" }); assert.deepEqual(p.cant, ["rules for agents"]); assert.match(p.body, /Could not be read/); assert.match(p.body, /No pull request was merged/);
});

test("the workflow: 8 runs a week, a read-only checkout, and each clock has its job", () => {
  const y = readFileSync(".github/workflows/standing-checks.yml", "utf8"), crons = [...y.matchAll(/- cron: '([^']+)'/g)].map((m) => m[1]); assert.equal(Math.round(crons.reduce((n, c) => n + cronRunsPerWeek(c), 0)), 8);
  for (const c of crons) assert.ok(y.includes(`github.event.schedule == '${c}'`), c); assert.equal((y.match(/persist-credentials: false/g) ?? []).length, 2); assert.doesNotMatch(y, /contents: write|pull-requests: write|secrets\./);
});
