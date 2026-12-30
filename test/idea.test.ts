// Runway 65: an idea typed in the app, with its repo picked, and an idea in plain words that must not be lost.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain, ideaTitle, isThin, readLevel } from "../src/intake.ts";
import worker from "../src/worker.ts";

function world(env: Record<string, string> = {}) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), work: Promise<unknown>[] = [];
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const b = new IntakeBrain({ blockConcurrencyWhile: (fn: () => unknown) => fn(), waitUntil: (p: Promise<unknown>) => void work.push(p), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async (k: string) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } } as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.e.com", WEB_DOMAIN: "app.e.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/nexus", BUILD_REPOS: "o/nexus,o/harbor-edge", ...env } as never) as any;
  const posts: { path: string; body: any }[] = []; let stream: object[] = [];
  b.me = async () => "lld"; b.agentIds = async () => new Set(["lld", "grok"]); b.digestSpace = async () => "team"; b.onboarded = async (r: string) => r !== "o/none"; b.alert = async () => []; b.paused = async () => null;
  b.harbor = async (m: string, p: string, x: any) => { if (m === "POST") { posts.push({ path: p, body: x }); return { message: { id: `m${posts.length}` } }; } return p === "/v1/spaces" ? { spaces: [{ id: "in", name: "inbox", kind: "public" }] } : { messages: stream }; };
  b.draftSpec = async (id: string) => { db.prepare("UPDATE items SET status = 'spec' WHERE id = ?").run(id); };
  return { b, db, kv, posts, work, say: (m: object[]) => { stream = m; }, items: () => db.prepare("SELECT * FROM items").all() as Record<string, any>[] };
}

describe("an idea in plain words", () => {
  test("becomes a candidate; a link still does; chatter, agents and an app's own links don't", async () => {
    const w = world(), got: any[] = [], log: string[] = [];
    w.b.webText = async () => ({ title: "Page", text: "x" });
    w.say([
      { id: "a", offset: 1, author: { memberId: "connor" }, body: "Show the tide on the lock screen\nso I see progress without opening the app" }, { id: "b", offset: 2, author: { memberId: "connor" }, body: "ok thanks" },
      { id: "c", offset: 3, author: { memberId: "grok" }, body: "I have an idea about the build queue and its order" }, { id: "d", offset: 4, author: { memberId: "connor" }, body: "read https://example.com/x for the catalog" },
      { id: "e", offset: 5, author: { memberId: "connor" }, body: "see https://lld-team.s.e.com/lld-team/s/x for what I mean here" }, { id: "f", offset: 6, author: { memberId: "connor" }, body: "[@Claude](#member:c1) the sprint map should say who is building" }, { id: "g", offset: 7, author: { memberId: "connor" }, body: "" },
    ]);
    await w.b.collectInbox((c: any) => got.push(c), log);
    assert.deepEqual(got.map((c) => c.id), ["idea:a", "url:https://example.com/x", "idea:f"]);
    assert.equal(got[0].title, "Show the tide on the lock screen"); assert.match(got[0].url, /#\/r\/lld-team\/s\/in\/t\/a$/); assert.match(got[2].text, /^Claude the sprint map/); assert.equal(w.kv.get("inbox-cursor:in"), 7);
  });
  test("it is never called unreadable, and its label says whose words they are", () => {
    assert.equal(isThin({ source: "idea", text: "Show the tide on the lock screen" }), false); assert.equal(isThin({ source: "idea", text: "ok" }), true); assert.equal(isThin({ source: "web", text: "short page" }), true, "a page is judged as before");
    assert.equal(readLevel({ source: "idea", text: "Show the tide on the lock screen" }), "idea");
    assert.ok(ideaTitle("word ".repeat(60)).length <= 90); assert.equal(ideaTitle("\n\n  First\nSecond"), "First"); assert.equal(ideaTitle(""), "Idea");
  });
  test("what is over the daily cap waits for the next run", async () => {
    const w = world({ INTAKE_DAILY_CAP: "2" }); w.b.collectYouTube = async () => {}; w.b.collectX = async () => {}; w.b.collectCaptures = async () => {}; w.b.loadPlan = async () => { throw new Error("no plan"); };
    const seen: string[] = []; w.b.enrich = async () => {}; w.b.sourceFacts = async () => null; w.b.analyze = async (c: any) => { seen.push(c.id); throw new Error("stop here"); };
    w.say(Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, offset: i + 1, author: { memberId: "connor" }, body: `Idea number ${i} about the build board` })));
    await w.b.run([]); w.say([]);
    for (let i = 0; i < 9; i++) await w.b.run([]);
    for (let i = 0; i < 5; i++) assert.equal(seen.filter((x) => x === `idea:n${i}`).length, 3, `n${i}: three tries, then no more`); assert.deepEqual(w.kv.get("intake:left"), []);
  });
});

describe("an idea with its repo picked", () => {
  test("proof: aimed at harbor-edge it becomes one card there, with its spec started and nothing approved", async () => {
    const w = world(), r = await w.b.saveIdea("Bigger buttons on the sprint screen\nFor thumbs. Ask [@Kurt](#member:k) and @everyone", "o/harbor-edge", "Connor");
    assert.equal(r.ok, true); await Promise.all(w.work);
    const [i] = w.items(); assert.deepEqual([i!.target_repo, i!.status, i!.approved_by, i!.source, w.items().length], ["o/harbor-edge", "spec", null, "idea", 1]); assert.equal(JSON.parse(i!.spec).lane, "ui"); assert.equal(w.b.pickRepo(i), "o/harbor-edge");
    assert.equal(r.link, "#/chat/team/m1"); assert.doesNotMatch(w.posts[0]!.body.body, /@(?!\u200b)|#member/); assert.match(w.posts[0]!.body.body, /nothing is built before someone approves/);
  });
  test("a double tap is one idea; the same words for another repo are another", async () => {
    const w = world(), t = "Show the tide on the lock screen";
    const [a, b] = await Promise.all([w.b.saveIdea(t, "o/harbor-edge", "C"), w.b.saveIdea(t, "o/harbor-edge", "C")]); assert.ok(a.ok && b.ok); const c = await w.b.saveIdea(t, "o/harbor-edge", "C"); assert.match(c.text, /Already/); assert.equal(c.link, "#/chat/team/m1"); assert.equal(w.items().length, 1);
    await w.b.saveIdea(t, "o/nexus", "C"); assert.equal(w.items().length, 2);
    w.db.prepare("UPDATE items SET created_at = 1").run(); await w.b.saveIdea(t, "o/harbor-edge", "C"); assert.equal(w.items().length, 3, "weeks later it is a new one");
  });
  test("refused in words: too short, an unknown repo, one with no builder, a paused Harbor. Nothing is posted", async () => {
    const w = world({ BUILD_REPOS: "o/harbor-edge,o/none" }), t = "Show the tide on the lock screen";
    for (const [x, repo] of [["hm", "o/harbor-edge"], [t, "evil/repo"], [t, "harbor-edge"], [t, "o/none"]] as const) assert.equal((await w.b.saveIdea(x, repo, "C")).ok, false, repo);
    w.b.paused = async () => ({ by: "x" }); assert.equal((await w.b.saveIdea(t, "o/harbor-edge", "C")).status, 409); assert.equal(w.posts.length + w.items().length, 0);
  });
  test("a link keeps its source, so the spec writer still reads the page; a spec that fails gives a card with buttons back", async () => {
    const w = world(); await w.b.saveIdea("https://github.com/a/b.", "o/harbor-edge", "C"); assert.deepEqual([w.items()[0]!.source, w.items()[0]!.url], ["web", "https://github.com/a/b"]); assert.equal("facts" in JSON.parse(w.items()[0]!.card), false);
    const f = world(); let polls = 0; f.b.postCardPoll = async () => { polls++; }; f.b.draftSpec = async (id: string) => { f.db.prepare("UPDATE items SET status = 'spec' WHERE id = ?").run(id); throw new Error("model down"); };
    await f.b.saveIdea("Show the tide on the lock screen", "o/harbor-edge", "C"); await Promise.all(f.work); assert.deepEqual([f.items()[0]!.status, polls], ["posted", 1]);
  });
  test("the route is for people in the app; an agent's key, another site and a huge text are refused", async () => {
    const calls: unknown[] = [], env = (m: object) => ({ APEX_DOMAIN: "s.e.com", AGENT_ORG: "lld-team", WEB_DOMAIN: "app.e.com", HARBOR: { testFetch: async () => Response.json({ member: m }) }, INTAKE: { idFromName: () => "x", get: () => ({ saveIdea: async (...a: unknown[]) => { calls.push(a); return { status: 200, ok: true, text: "ok" }; } }) } }) as never;
    const hit = (h: Record<string, string>, body: object, m: object = { id: "u", displayName: "Connor" }) => worker.fetch(new Request("https://lld-team.s.e.com/api/v1/idea", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.e.com", ...h }, body: JSON.stringify(body) }), env(m), { waitUntil() {}, passThroughOnException() {} } as never);
    const good = { text: "Show the tide", repo: "o/harbor-edge" };
    assert.equal((await hit({}, good)).status, 200); assert.deepEqual(calls, [["Show the tide", "o/harbor-edge", "Connor"]]);
    assert.equal((await hit({ origin: "https://evil.com" }, good)).status, 403); assert.equal((await hit({ authorization: "Bearer k" }, good)).status, 403); assert.equal((await hit({}, good, { id: "g", ownerId: "u" })).status, 403);
    for (const bad of [{}, { text: "x" }, { text: "", repo: "a" }, { text: "y".repeat(7000), repo: "a" }]) assert.equal((await hit({}, bad)).status, 400); assert.equal(calls.length, 1);
  });
});
