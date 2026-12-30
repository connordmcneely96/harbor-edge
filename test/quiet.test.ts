// Runway 31, 109: only what needs a person rings; the rest is told once a day; focus holds it for one person.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { IntakeBrain } from "../src/intake.ts";
import { focusOk, roundup } from "../src/later.ts";

function world() {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), rang: string[] = [];
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const b = new IntakeBrain({ blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), setAlarm: async () => {}, getAlarm: async () => null } } as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com", TELEGRAM_BOT_TOKEN: "x", TELEGRAM_CHAT_ID: "1" } as never) as any;
  b.say = async () => {}; b.digestSpace = async () => "s"; b.harbor = async () => ({ spaces: [], members: [] }); b.gh = async () => []; b.stallSweep = async () => {}; b.sprintsNote = async () => {}; b.gardenUpdate = async () => {};
  const real = globalThis.fetch; globalThis.fetch = (async (r: Request) => { rang.push((JSON.parse(await r.clone().text()) as { text: string }).text.split("\n")[0]!.replace(/^\S+ /, "")); return new Response("{}"); }) as never;
  return { b, db, kv, rang, end: () => { globalThis.fetch = real; } };
}
test("proof: ten events, the right three reach the phone at once, the rest wait or say nothing", async () => {
  const w = world();
  try {
    w.db.prepare("INSERT INTO items (id, title, status, issue, issue_repo, space_id, root_id) VALUES ('a','T','promoted',1,'o/r','s','r')").run();
    const pr = { number: 5, title: "Do it", html_url: "u", body: "Closes #1", head: { ref: "claude/issue-1-x", sha: "abc" } }, hit = (e: string, p: object) => w.b.onGitHub(e, "", { repository: { full_name: "o/r" }, ...p });
    const run = (name: string, conclusion: string) => hit("workflow_run", { action: "completed", workflow_run: { name, conclusion, html_url: "u" } });
    await hit("pull_request", { action: "opened", pull_request: pr }); await hit("pull_request", { action: "synchronize", pull_request: pr }); await hit("issues", { action: "labeled", issue: { number: 1 }, label: { name: "x" } });
    await run("CI", "success"); await run("dispatch", "skipped"); await run("CI", "failure"); await hit("issue_comment", { action: "created", issue: { number: 99 }, comment: { body: "hi", user: { type: "User" } } });
    await run("Deploy Harbor", "success"); await run("Claude Code", "failure"); await run("Deploy Harbor", "failure");
    assert.equal(w.rang.length, 3, w.rang.join(" / ")); assert.match(w.rang[0]!, /Deploy Harbor finished/); assert.match(w.rang[1]!, /Builder run failure/); assert.match(w.rang[2]!, /Deploy Harbor failure/);
    assert.deepEqual((w.kv.get("roundup") as { title: string }[]).map((x) => x.title), ["PR #5 opened in r"]);
  } finally { w.end(); }
});
test("the round-up goes once a day, from 18:00 Central, and a quiet day says nothing", async () => {
  const w = world(), at = (s: string) => Date.parse(s);
  try {
    await w.b.dueTick(at("2026-12-30T00:05:00Z")); assert.equal(w.rang.length, 0, "18:05 Central with nothing to tell");
    await w.b.alert({ level: "normal", fyi: true, title: "PR #1 opened", body: "" }); await w.b.alert({ level: "normal", fyi: true, title: "PR #1 opened", body: "" }); await w.b.alert({ level: "normal", fyi: true, title: "2 new cards", body: "" });
    await w.b.dueTick(at("2026-12-30T20:00:00Z")); assert.equal(w.rang.length, 0, "14:00 Central"); await w.b.dueTick(at("2026-12-31T00:01:00Z")); assert.deepEqual(w.rang, ["Today in Harbor: 2 things to know"]);
    await w.b.alert({ level: "normal", fyi: true, title: "PR #2 opened", body: "" }); await w.b.dueTick(at("2026-12-31T00:06:00Z")); assert.equal(w.rang.length, 1, "once a day"); await w.b.dueTick(at("2027-01-01T00:01:00Z")); assert.equal(w.rang.length, 2, "it goes the next evening");
  } finally { w.end(); }
  assert.equal(roundup([], "h"), null); assert.match(roundup(Array.from({ length: 9 }, (_, i) => ({ title: `t${i}`, body: "" })), "h")!.body, /and 3 more\nNothing here waits/);
});
test("focus holds one person's alerts, not another's, and lets them go when it ends", async () => {
  const w = world(); try {
    w.kv.set("push:subs", [{ endpoint: "https://a", memberId: "connor" }, { endpoint: "https://b", memberId: "kurt" }]); const held = () => ((w.kv.get("push:held:connor") as unknown[]) ?? []).length;
    w.b.vapid = async () => { throw new Error("only Kurt's phone gets this far"); };
    await w.b.setFocus("connor", 120); assert.ok(await w.b.focusOf("connor") > Date.now()); await assert.rejects(w.b.pushAll({ level: "high", title: "Spec waiting", body: "x" }), /only Kurt/); assert.equal(held(), 1); assert.equal(w.kv.has("push:held:kurt"), false);
    await w.b.dueTick(Date.now() + 60_000); assert.equal(held(), 1, "still quiet"); w.kv.set("push:subs", []); await w.b.setFocus("connor", 0); assert.equal(held(), 0); assert.equal(await w.b.focusOf("connor"), 0);
  } finally { w.end(); }
  for (const x of [0, 120, 480]) assert.ok(focusOk(x)); for (const x of [-1, 481, 1.5, "120", null, NaN]) assert.equal(focusOk(x), false);
});
test("every alert says which kind it is: news is marked, what needs a person is high", () => {
  const src = readFileSync("src/intake.ts", "utf8"), plain = [...src.matchAll(/this\.alert\(\{ level: "normal",(?! fyi)[^\n]{0,90}/g)].map((m) => m[0]);
  assert.deepEqual(plain.filter((l) => !/who\} \$\{what|Harbor test alert/.test(l)), [], "a normal alert that is neither news nor asked for: mark it fyi, or make it high");
});
