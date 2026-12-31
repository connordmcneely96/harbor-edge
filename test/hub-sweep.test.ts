// T07 · the hub sweep itself, on real SQLite, with Rowboat and GitHub stubbed: ask once, take the answer, finish.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain, PATCH_GAP_MS } from "../src/intake.ts";

function brain() {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  const sql = { exec: (q: string, ...b: unknown[]) => { const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows, one: () => rows[0]! }; } };
  const storage = {
    sql, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k),
    getAlarm: async () => alarm, setAlarm: async (t: number) => void (alarm = t),
  };
  const ctx = { storage, blockConcurrencyWhile: (f: () => Promise<unknown>) => f() };
  const env = { HUB_AGENT_KEY_CLAUDE: "k", AGENT_ORG: "o", AGENT_KEY: "a", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", APEX_DOMAIN: "x.test" };
  const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)(ctx, env);
  const seen = { harbor: [] as [string, any][], gh: [] as [string, any][], alerts: [] as any[] };
  const world = { invocations: [] as any[], comments: [] as any[], pulls: [] as any[] };
  b.harbor = async (m: string, p: string, body?: any) => {
    if (m === "GET" && p.endsWith("/invocations")) return { invocations: world.invocations };
    if (p === "/v1/members") return { members: [{ id: "u1", displayName: "Connor" }] };
    if (p === "/v1/spaces") return { spaces: [{ id: "s", name: "team", kind: "shared" }] };
    if (m === "POST") seen.harbor.push([p, body]);
    return {};
  };
  b.gh = async (m: string, p: string, body?: any) => {
    if (m === "POST") { seen.gh.push([p, body]); return { number: 99, html_url: "https://gh/99" }; }
    if (p.includes("/comments")) return world.comments;
    if (p.includes("/pulls")) return world.pulls;
    if (/\/issues\/\d+$/.test(p)) return { state: "open" };
    return [];
  };
  b.alert = async (a: any) => { seen.alerts.push(a); return []; };
  sql.exec("INSERT INTO hub (id, repo, issue, issue_url, space_id, root_id, state, reported_at) VALUES ('inv1','o/r',41,'https://gh/41','s','root','working',?)", Date.now());
  return { b, seen, world, kv, state: () => sql.exec("SELECT state FROM hub WHERE id = 'inv1'").toArray()[0]!.state };
}
test("a hand-off to a personal agent posts nothing, alerts once, and goes out after the switch", async () => {
  const { b, seen, kv } = brain();
  let personal = true;
  const was = b.harbor;
  b.harbor = async (m: string, p: string, body?: any) => (p === "/v1/members" ? { members: [{ id: "g", displayName: "Gemini Agent", kind: "agent", personal }] } : was(m, p, body));
  b.digestSpace = async () => "s";
  const now = Date.now;
  let t = now();
  Date.now = () => t;
  try {
    await b.trainNote("o/r", { action: "labeled", label: { name: "building" }, issue: { number: 158, title: "T04", html_url: "https://gh/158", state: "open", labels: [{ name: "building" }, { name: "engine:gemini" }] } });
    for (let i = 0; i < 3; i++) { await b.drainInbox(); t += 5 * 60_000; }
    assert.equal(seen.harbor.length, 0);
    assert.equal(seen.alerts.length, 1);
    assert.match(seen.alerts[0].body, /Channel/);
    personal = false;
    await b.drainInbox();
    assert.equal(seen.harbor.length, 1);
    assert.match(seen.harbor[0]![1].body, /#member:g[\s\S]*#158/);
  } finally { Date.now = now; }
  assert.ok(kv);
});

const stopped = (at: number) => ({ user: { login: "claude[bot]" }, created_at: new Date(at).toISOString(), body: "**Claude finished @x's task in 1m**\nStop condition: `blocked`" });

test("a stopped build asks once, the reply restarts the same issue, and its pull request finishes it", async () => {
  const { b, seen, world, state } = brain();
  await b.hubSweepOnce();
  assert.equal(state(), "working");
  assert.equal(seen.alerts.length, 0);

  world.comments = [stopped(Date.now() - 1000)];
  await b.hubSweepOnce();
  await b.hubSweepOnce();
  assert.equal(state(), "waiting");
  assert.equal(seen.alerts.length, 1, "one alert per needs-you");
  assert.equal(seen.harbor.filter(([p, x]) => p.endsWith("/inv1/update") && x.state === "waiting").length, 1);
  assert.match((await b.hubLines()).engines[0].text, /waits for you: ./);

  world.invocations = [{ id: "inv2", state: "pending", answers: "inv1", conversation: { spaceId: "s", threadRootId: "root" }, trigger: { messageId: "m", authorId: "u1", body: "[@Claude](#member:c) yes, go ahead" }, updatedAt: "" }];
  await b.hubSweepOnce();
  world.invocations = [];
  assert.equal(state(), "working");
  assert.equal(seen.gh.length, 1, "a comment, and no second build issue");
  assert.equal(seen.gh[0]![0], "/repos/o/r/issues/41/comments");
  assert.match(seen.gh[0]![1].body, /^@claude continue[\s\S]*> yes, go ahead/);
  assert.ok(seen.harbor.some(([p, x]) => p.endsWith("/inv2/update") && x.state === "done"));

  await b.hubSweepOnce();
  assert.equal(state(), "working", "the old stop is not asked again");
  world.pulls = [{ number: 5, html_url: "https://gh/pr/5", head: { ref: "claude/issue-41-x" } }];
  await b.hubSweepOnce();
  assert.equal(state(), "done");
  assert.equal(seen.alerts.length, 1);
});

test("a mention of Grok wakes its routine once, and a routine that is off ends in one alert", async () => {
  const { b, seen, kv } = brain();
  Object.assign(b.env, { GROK_WAKE_URL: "https://wake.test/r1", GROK_WAKE_KEY: "k1" });
  b.harbor = async () => ({ members: [{ id: "g", displayName: "Chief of Staff - Grok", ownerId: "u" }] });
  const real = globalThis.fetch, now = Date.now;
  let t = now(), status = 200;
  const sent: string[] = [];
  globalThis.fetch = (async (r: Request) => { sent.push(await r.text()); return new Response("{}", { status }); }) as typeof fetch;
  Date.now = () => t;
  const mention = (id: string) => [{ id, agentId: "g", state: "pending", conversation: { spaceId: "s", threadRootId: "root" } }];
  try {
    assert.equal(await b.wakeFor(mention("i1")), 1);
    assert.equal(await b.wakeFor(mention("i1")), 0, "one mention, one wake");
    await b.drainInbox();
    await b.drainInbox();
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /"invocationId":"i1"/);
    assert.match(await b.wakeLine(), /woke Grok/);
    status = 400;
    await b.wakeFor(mention("i2"));
    for (let i = 0; i < 12; i++) { await b.drainInbox(); t += 10 * 60_000; }
    assert.equal(seen.alerts.length, 1);
    assert.match(seen.alerts[0].body, /switched off in Grok Bot/);
    kv.set("paused", { by: "x", at: "" });
    await b.wakeFor(mention("i3"));
    const before = sent.length;
    await b.drainInbox();
    assert.equal(sent.length, before, "nothing is woken while Harbor is paused");
  } finally { globalThis.fetch = real; Date.now = now; }
});

test("a mention of Gemini sends one email, and status shows both engines", async () => {
  const { b, seen } = brain();
  const mails: any[] = [];
  Object.assign(b.env, { GEMINI_WAKE_EMAIL: "me@x.test", WAKE_FROM: "harbor@x.test", WAKE_MAIL: { send: async (m: unknown) => void mails.push(m) } });
  b.harbor = async () => ({ members: [{ id: "gem", displayName: "Gemini Agent", ownerId: "u" }, { id: "g", displayName: "Chief of Staff - Grok", ownerId: "u" }] });
  const mention = (id: string, agentId: string) => ({ id, agentId, state: "pending", conversation: { spaceId: "s", threadRootId: "root" } });
  assert.equal(await b.wakeFor([mention("i1", "gem"), mention("i2", "g")]), 1, "Grok has no secrets here, so nothing is queued for it");
  await b.drainInbox();
  await b.drainInbox();
  assert.equal(mails.length, 1);
  assert.equal(seen.alerts.length, 0);
  assert.match(await b.wakeLine(), /Grok wake: off[\s\S]*Gemini wake: on, last .* emailed Gemini/);
});

test("an agent's ✅ or tap is not an approval; a person's is", async () => {
  const { b } = brain();
  b.me = async () => "lld";
  b.harbor = async () => ({ members: [{ id: "u1", displayName: "Connor" }, { id: "g", displayName: "Chief of Staff - Grok", ownerId: "u1" }, { id: "lld", displayName: "LLD Agent", ownerId: "u1" }] });
  const msg = (ids: string[]) => ({ id: "m", body: "", offset: 1, author: { memberId: "lld" }, reactions: [{ emoji: "✅", memberIds: ids }], poll: { votes: [{ answerId: 1, memberIds: ids }] } });
  assert.equal(await b.approvedByPerson(msg(["g", "lld"])), false);
  assert.equal(await b.votedByPerson(msg(["g"]), 1), false);
  assert.equal(await b.personVoter(msg(["g", "u1"]), 1), "u1");
  assert.equal(await b.approvedByPerson(msg(["g", "u1"])), true);
});

test("the decision list keeps a private Space's cards in that Space, and hides one it can't place", async () => {
  const { b } = brain();
  b.env.PRIVATE_SPACES = "connors-space";
  b.harbor = async () => ({ spaces: [{ id: "team", name: "team", kind: "shared" }, { id: "mine", name: "Connor's Space", kind: "shared" }, { id: "dm", name: "", kind: "direct" }] });
  for (const [id, space] of [["a", "team"], ["b", "mine"], ["c", "dm"], ["d", "gone"]]) b.ctx.storage.sql.exec("INSERT INTO items (id, title, status, created_at, space_id) VALUES (?,?,'posted',1,?)", id, `card ${id}`, space);
  assert.deepEqual((await b.decisions("team")).map((d: { title: string }) => d.title), ["card a"]);
  assert.deepEqual((await b.decisions("mine")).map((d: { title: string }) => d.title).sort(), ["card a", "card b"]);
});

test("a long patch: the issue first, then its parts, then the start; if a part fails nothing is built", async () => {
  const patch = "diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1,2 @@\n" + `+${"y".repeat(70)}\n`.repeat(850);
  for (const fail of [false, true]) {
    const { b, seen, world } = brain();
    const said: string[] = [], patched: any[] = [];
    world.invocations = [{ id: "inv2", state: "pending", conversation: { spaceId: "s", threadRootId: "r2" }, trigger: { messageId: "m", authorId: "u1", body: `[@Claude](#member:c) patch ready\n\n\`\`\`\`diff\n${patch}\`\`\`\`` }, where: { spaceName: "team", spaceKind: "public" }, updatedAt: new Date().toISOString() }];
    b.isPrivateSpace = async () => false;
    const gh = b.gh;
    b.gh = async (m: string, p: string, body?: any) => {
      if (m === "POST" && p.endsWith("/comments")) { if (fail && said.length === 1) throw new Error("GitHub 502"); said.push(body.body); return {}; }
      if (m === "PATCH") { patched.push([p, body]); return {}; }
      return gh(m, p, body);
    };
    await b.hubSweepOnce();
    assert.equal(seen.gh.length, 1);
    if (fail) { assert.deepEqual(patched, [["/repos/o/r/issues/99", { state: "closed" }]]); assert.ok(!said.some((x) => x.startsWith("@claude"))); }
    else { assert.ok(said.length >= 3 && said.at(-1)!.startsWith("@claude")); assert.equal(patched.length, 0); }
  }
});

test("the builder's word goes out well after the last part of a long patch, or GitHub's whole seconds hide that part from it", async () => {
  const { b, world } = brain(), at: [string, number][] = [];
  b.gh = async (m: string, p: string, body?: any) => { if (m === "POST" && p.endsWith("/comments")) at.push([body.body.slice(0, 8), Date.now()]); return m === "POST" ? { number: 99, html_url: "https://gh/99" } : /\/issues\/\d+$/.test(p) ? { state: "open" } : []; };
  const patch = `diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -0,0 +1,2000 @@\n${Array.from({ length: 2_000 }, (_, i) => `+line ${i} ${"y".repeat(30)}\n`).join("")}`;
  b.isPrivateSpace = async () => false;
  world.invocations = [{ id: "inv9", state: "pending", trigger: { id: "m9", authorId: "u1", body: `Do this\n\n\`\`\`diff\n${patch}\`\`\`` }, conversation: { spaceId: "s", threadRootId: "root" }, where: { spaceKind: "shared" } }];
  await b.hubSweepOnce();
  assert.ok(at.length >= 3, `sent ${at.length}`); assert.equal(at.at(-1)![0], "@claude "); assert.ok(at.at(-1)![1] - at.at(-2)![1] >= PATCH_GAP_MS - 20); assert.ok(PATCH_GAP_MS > 2_000);
});
