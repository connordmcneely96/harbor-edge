// 29 Dec 2026: every waiting card's buttons had run out, so nothing could be decided. Harbor brings them back, once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { trackerId } from "../src/sprints.ts";
import worker from "../src/worker.ts";

function setup(status: string, old: { expiresAt: string; endedAt?: string } | null | Error, verdict = "pass") {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>(), posts: any[] = [];
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, list: async ({ prefix = "" } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix)).sort()), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.example.com", BUILD_REPOS: "o/nexus,o/harbor-edge", INTAKE_GH_REPO: "o/nexus" } as never) as any;
  db.prepare("INSERT INTO items (id, title, status, space_id, root_id, message_id, card, draft) VALUES ('item1','T',?,'s1','r1','c1',?,?)").run(status, JSON.stringify({ proposal_title: "A card" }), JSON.stringify({ draft: { title: "A spec" }, gate: { verdict }, repo: "o/harbor-edge", at: 0 }));
  if (old) kv.set(status === "spec" ? "specpoll:m1" : "poll:m1", { itemId: "item1", answers: [] });
  b.harbor = async (m: string, path: string, body: any) => {
    if (m === "GET") { if (old instanceof Error) throw old; return { message: { id: path.split("/").pop(), author: { memberId: "bot" }, poll: path.endsWith("m1") ? old : { expiresAt: "2999-01-01T00:00:00Z" } } }; }
    posts.push([path, body]); return { message: { id: `new${posts.length}`, poll: { ...body.poll, expiresAt: "2999-01-01T00:00:00Z" } } };
  };
  return { b, kv, posts, id: trackerId("item1") };
}
const past = { expiresAt: "2026-11-29T00:00:00Z" };

test("run-out buttons come back once, in the same thread, and work like the first ones", async () => {
  const { b, kv, posts, id } = setup("posted", past), [x, y] = await Promise.all([b.reopenButtons(id), b.reopenButtons(id)]);
  assert.equal(posts.length, 1); assert.equal(x.id, y.id); assert.equal(posts[0][1].threadRoot, "r1"); assert.equal(posts[0][1].poll.durationHours, 768, "Rowboat's longest");
  assert.deepEqual(posts[0][1].poll.answers.map((a: any) => a.text).sort(), ["Build in both", "Build in harbor-edge", "Build in nexus", "Skip"]);
  assert.equal(kv.get("poll:new1").itemId, "item1"); assert.ok(kv.get("poll:new1").answers.includes("skip"));
  assert.equal((await b.reopenButtons(id)).id, "new1"); assert.equal(posts.length, 1);
});
test("open buttons are left alone; closed early or deleted ones are replaced", async () => {
  const open = setup("posted", { expiresAt: "2999-01-01T00:00:00Z" }); assert.equal((await open.b.reopenButtons(open.id)).id, "m1"); assert.equal(open.posts.length, 0);
  for (const old of [{ expiresAt: "2999-01-01T00:00:00Z", endedAt: "2026-12-01T00:00:00Z" }, new Error("Harbor GET x → 404 gone"), null]) { const s = setup("posted", old); await s.b.reopenButtons(s.id); assert.equal(s.posts.length, 1); }
});
test("a spec the gate failed never gets an Approve button back", async () => {
  const ok = setup("spec", past), no = setup("spec", past, "fail"); await ok.b.reopenButtons(ok.id); await no.b.reopenButtons(no.id);
  assert.deepEqual(ok.kv.get("specpoll:new1").answers, ["approve", "revise", "drop"]); assert.deepEqual(no.kv.get("specpoll:new1").answers, ["revise", "drop"]);
});
test("nothing is posted for a card that isn't waiting, or when Rowboat can't be read", async () => {
  const gone = setup("skipped", past); assert.equal(await gone.b.reopenButtons(gone.id), null); assert.equal(gone.posts.length, 0);
  const down = setup("posted", new Error("Harbor GET x → 500 down")); await assert.rejects(down.b.reopenButtons(down.id)); assert.equal(down.posts.length, 0);
});
test("people only", async () => {
  const env = { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", WEB_DOMAIN: "app.example.com" } as never;
  const post = (h: Record<string, string>) => worker.fetch!(new Request("https://lld-team.spaces.example.com/api/v1/decide/buttons", { method: "POST", headers: { "content-type": "application/json", ...h }, body: "{}" }) as never, env, { waitUntil() {} } as never) as Promise<Response>;
  const origin = "https://app.example.com"; assert.equal((await post({})).status, 403); assert.equal((await post({ origin, authorization: "Bearer k" })).status, 403); assert.equal((await post({ origin })).status, 401);
});
