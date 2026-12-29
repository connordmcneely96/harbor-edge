// Runway 302: agents at work, their steps, a follow-up and a stop.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { IntakeBrain } from "../src/intake.ts";
import { crewOf, heldBy, newestRuns, pullFor, RUN_LIMIT_MS, runOf, sayComment, sayProblem, stepsOf } from "../src/live.ts";
import worker from "../src/worker.ts";
// @ts-expect-error plain browser module
import { every, span, stepLine } from "../harbor-app/agents.js";

const REPO = "connordmcneely96/harbor-edge", NOW = Date.UTC(2026, 11, 29, 19, 0), iso = (min: number) => new Date(NOW - min * 60_000).toISOString();
// The shapes anthropics/claude-code-action v1 writes: its first note, Claude's own checklist, and the finished header.
const LINK = `[View job run](https://github.com/${REPO}/actions/runs/777)`;
const note = (body: string, min = 5, n = 251, x = {}) => ({ user: { login: "claude[bot]", type: "Bot" }, body, created_at: iso(min), updated_at: iso(min - 1), issue_url: `https://api.github.com/repos/${REPO}/issues/${n}`, ...x });
const FIRST = `Claude Code is working… <img src="https://github.com/user-attachments/assets/x" width="14px" />\n\nI'll analyze this and get back to you.\n\n${LINK}`;
const LIST = `### Working on it <img src="x">\n\n- [x] Read **AGENTS.md**\n- [ ] Write \`src/a.ts\` and [tests](https://x.example)\n- [ ] Open the PR\n\n\`\`\`\n- [ ] not a step\n\`\`\`\n${LINK}`;
const DONE = `**Claude finished @connordmcneely96's task in 4m 52s** —— [View job](https://github.com/${REPO}/actions/runs/777)\n\n---\n- [x] Read it\n- [x] PR open`;

describe("reading a run", () => {
  test("steps come from the builder's own checklist, as plain words", () => {
    assert.deepEqual(stepsOf(LIST), [{ done: true, text: "Read AGENTS.md" }, { done: false, text: "Write src/a.ts and tests" }, { done: false, text: "Open the PR" }]);
    assert.equal(stepsOf(Array(99).fill("- [ ] a").join("\n")).length, 40);
  });
  test("working, finished, failed, and one that went silent", () => {
    const at = (b: string, min = 5) => runOf(REPO, note(b, min), NOW)!;
    assert.deepEqual([at(FIRST).state, at(FIRST).run, at(FIRST).steps.length], ["working", "777", 0]);
    assert.equal(at(LIST).state, "working"); assert.deepEqual([at(DONE).state, at(DONE).took], ["done", "4m 52s"]);
    assert.deepEqual([at("**Claude encountered an error after 5s** —— x").state, at("**Claude encountered an error after 5s** —— x").took], ["failed", "5s"]);
    assert.equal(at(LIST, RUN_LIMIT_MS / 60_000 + 1).state, "quiet");
  });
  test("only the real builder counts: the repo is public", () => {
    for (const user of [{ login: "claude", type: "User" }, { login: "claude-bot", type: "Bot" }, { login: "claude[bot]", type: "User" }, null]) assert.equal(runOf(REPO, note(LIST, 5, 251, { user }), NOW), null);
    assert.equal(runOf(REPO, note("Thanks!"), NOW), null);
    assert.equal(runOf(REPO, note("see [x](https://github.com/evil/r/actions/runs/1)"), NOW), null);
  });
  test("the newest run on a task wins, working ones first, yesterday's drop off", () => {
    const r = (b: string, min: number, n: number) => runOf(REPO, note(b, min, n), NOW)!;
    assert.deepEqual(newestRuns([r(DONE, 90, 1), r(LIST, 3, 1), r(DONE, 30, 2), r("**Claude encountered an error**", 40, 3), r(DONE, 3000, 4)], NOW).map((x) => [x.number, x.state]), [[1, "working"], [3, "failed"], [2, "done"]]);
  });
});

describe("who has what", () => {
  const held = heldBy(REPO, [{ number: 5, title: "a", state: "open", labels: ["building", "engine:grok"] }, { number: 6, state: "open", labels: ["building", "engine:claude"] }, { number: 7, state: "closed", labels: ["building", "engine:grok"] }, { number: 8, state: "open", labels: [{ name: "building" }, { name: "engine:gemini" }] }]);
  test("only open work marked building, for one other engine", () => assert.deepEqual(held.map((h) => [h.number, h.engine]), [[5, "grok"], [8, "gemini"]]));
  test("each agent shows only what Harbor can prove", () => {
    const seats = [{ id: "grok", ok: true, line: "Grok: last post 2026-12-28 08:00Z." }, { id: "gemini", ok: false, line: "Gemini: not connected — no answer since 2026-12-27 08:00Z." }];
    const c = Object.fromEntries(crewOf([runOf(REPO, note(LIST), NOW)!], held, seats).map((x) => [x.id, x]));
    assert.equal(c.claude!.state, "working"); assert.equal(c["grok-chief"]!.state, "asked"); assert.match(c["grok-chief"]!.line, /#5/);
    assert.equal(c["gemini-agent"]!.state, "quiet"); assert.match(c.antigravity!.line, /#8/, "gemini-labelled code is Antigravity's");
    assert.match(crewOf([], [], [])[3]!.line, /can't see/); assert.equal(crewOf([], [], [])[3]!.state, "unseen");
  });
});

describe("a follow-up", () => {
  test("starts the builder, quotes the words, and pings nobody else", () => {
    const c = sayComment("Use 12px\nand ask @kurt <!-- x", "Connor @everyone", false);
    assert.equal(c.match(/@/g)!.length, 1); assert.match(c, /^@claude follow-up/); assert.match(c, /> Use 12px\n> and ask kurt/); assert.doesNotMatch(c, /<!--/); assert.match(c, /Never deploy/);
    assert.match(sayComment("x", "", true), /this pull request's own branch/);
  });
  test("a key never goes to GitHub, a link or a file name does", () => {
    for (const no of ["", "  ", "x".repeat(1501), "use ghp_abcdefghij1234567890", "password: hunter2222", "k 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c"]) assert.ok(sayProblem(no), no);
    for (const ok of ["Fix the header", "See https://github.com/connordmcneely96/harbor-edge/blob/main/harbor-app/index.html", "edit harbor-app/some-long-folder-name/another-long-file-name.js", "the token count is wrong"]) assert.equal(sayProblem(ok), null, ok);
  });
  test("it goes to the open pull request when there is one", () => {
    const pulls = [{ number: 30, head: { ref: "claude/issue-25-2026" }, body: "" }, { number: 31, head: { ref: "x" }, body: "Closes #26" }];
    assert.deepEqual([pullFor(25, pulls), pullFor(26, pulls), pullFor(2, pulls), pullFor(31, pulls)], [30, 31, null, 31]);
  });
});

function brain(over: Record<string, unknown> = {}) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), calls: [string, string, any][] = [];
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.example.com", INTAKE_GH_TOKEN: "t", BUILD_REPOS: REPO, INTAKE_GH_REPO: REPO } as never) as any;
  const now = Date.now(), fresh = { ...note(LIST), created_at: new Date(now - 60_000).toISOString(), updated_at: new Date(now).toISOString() };
  const routes: Record<string, unknown> = { "issues/comments?": [fresh], "issues?": [{ number: 251, title: "Stuck flags", state: "open" }], "pulls?": [], "issues/251": { number: 251, state: "open" }, "issues/9": { number: 9, state: "closed" }, "runs/777": { path: ".github/workflows/claude.yml", status: "in_progress" }, "runs/8": { path: ".github/workflows/deploy.yml", status: "in_progress" }, ...over };
  b.gh = async (m: string, p: string, body: unknown) => { calls.push([m, p, body]); if (m === "POST") { if (over.refuse) throw new Error(`GitHub POST ${p} → 403 no`); return {}; } const k = Object.keys(routes).find((x) => p.split(`${REPO}/`)[1]!.replace(/^actions\//, "").startsWith(x)); const v = k && routes[k]; if (v === undefined || v instanceof Error) throw v ?? new Error("GitHub → 404"); return v; };
  return { b, db, kv, calls, posts: () => calls.filter((c) => c[0] === "POST") };
}

describe("the agents screen's data and doors", () => {
  test("a working run shows its title and steps; a private one shows neither", async () => {
    const { b } = brain(); const d = await b.agentsLive();
    assert.deepEqual([d.runs[0].title, d.runs[0].steps.length, d.runs[0].state, d.blind], ["Stuck flags", 3, "working", []]);
    const p = brain(); p.db.prepare("INSERT INTO items (id, issue, issue_repo, origin_space, status) VALUES ('a', 251, ?, 's1', 'promoted')").run(REPO);
    const q = await p.b.agentsLive(); assert.deepEqual([q.runs[0].title, q.runs[0].steps], [null, []]);
  });
  test("a repo that can't be read is named, never shown as idle", async () => { const { b } = brain({ "issues?": new Error("GitHub → 403") }); assert.deepEqual((await b.agentsLive()).blind, ["harbor-edge"]); });
  test("a follow-up posts once, not when closed, paused, or in another repo", async () => {
    const { b, posts, kv } = brain();
    assert.equal((await b.sayToRun(REPO, 251, "smaller text", "Connor")).ok, true); await b.sayToRun(REPO, 251, "smaller text ", "Connor");
    assert.equal(posts().length, 1); assert.match(posts()[0]![2].body, /^@claude/);
    assert.equal((await b.sayToRun(REPO, 9, "x", "C")).status, 409); assert.equal((await b.sayToRun("evil/r", 1, "x", "C")).status, 404);
    kv.set("paused", { by: "Kurt", at: "", reason: "" }); assert.match((await b.sayToRun(REPO, 251, "other", "C")).text, /paused by Kurt/); assert.equal(posts().length, 1);
  });
  test("stop touches only the builder's own runs, and says when GitHub refuses", async () => {
    const { b, posts } = brain(); assert.equal((await b.stopRun(REPO, "8")).status, 403); assert.equal(posts().length, 0);
    assert.equal((await b.stopRun(REPO, "777")).ok, true); assert.match(posts()[0]![1], /runs\/777\/cancel$/);
    const no = await brain({ refuse: true }).b.stopRun(REPO, "777"); assert.equal(no.ok, false); assert.match(no.text, /isn't allowed/); assert.match(no.link, /runs\/777$/);
  });
  test("signed out, another site and an agent's key get nowhere", async () => {
    const env = { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", WEB_DOMAIN: "app.example.com" } as never;
    const ask = (path: string, init: RequestInit = {}) => worker.fetch!(new Request(`https://lld-team.spaces.example.com/api/v1/agents${path}`, init) as never, env, { waitUntil() {} } as never) as Promise<Response>;
    assert.equal((await ask("")).status, 401);
    const post = (h: Record<string, string>) => ask("/say", { method: "POST", headers: { "content-type": "application/json", ...h }, body: "{}" });
    assert.equal((await post({})).status, 403); assert.equal((await post({ origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ origin: "https://app.example.com", authorization: "Bearer k" })).status, 403); assert.equal((await post({ origin: "https://app.example.com" })).status, 401);
  });
});

describe("the screen", () => {
  test("says the step in its own words, and never a percentage", () => {
    const r = { state: "working", title: "x", steps: [{ done: true, text: "a" }, { done: false, text: "Write the tests" }] };
    assert.equal(stepLine(r), "Write the tests"); assert.equal(stepLine({ ...r, steps: [] }), "Reading the task"); assert.match(stepLine({ ...r, state: "quiet" }), /stopped reporting/);
    assert.deepEqual([span(20_000), span(4 * 60_000), span(3 * 3_600_000), span(3 * 86_400_000)], ["under a minute", "4 min", "3 h", "3 d"]);
    assert.ok(every({ runs: [{ state: "working" }] }) < every({ runs: [] }));
    const js = readFileSync(new URL("../harbor-app/agents.js", import.meta.url), "utf8"); assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|outerHTML/);
  });
});
