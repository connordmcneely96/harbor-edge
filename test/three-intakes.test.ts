// Runway 55, part 2: every card says where it came from, kept in a record beside the item.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain, ORIGIN_UNKNOWN, originLine, originRecord } from "../src/intake.ts";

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


const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const line = (r: string | null) => originLine(r);

describe("origin line", () => {
  test("proof: one of each kind reads its origin; names and sites are plain words", () => {
    assert.equal(line(originRecord("idea", { title: "T", ref: "idea:a", now: NOW, by: "Connor" })), "From: an idea by Connor");
    assert.equal(line(originRecord("source", { title: "T", ref: "https://www.Example.com/a?x=1", now: NOW })), "From: a source, example.com");
    assert.equal(line(originRecord("sprint", { title: "T", ref: "S55", now: NOW, lane: "engine" })), "From: sprint 55");
  });
  test("a refused shape gives no record, and reads 'origin not recorded'; nothing is guessed", () => {
    const errs: string[] = []; const e = console.error; console.error = (m: string) => void errs.push(m);
    try {
      assert.equal(originRecord("idea", { title: "T", ref: "", now: NOW }), null);
      assert.equal(originRecord("idea", { title: "T", ref: "x", now: NOW, lane: "sideways" }), null);
      assert.equal(originRecord("idea", { title: "T", ref: "x", now: Number.NaN }), null);
    } finally { console.error = e; }
    assert.equal(errs.length, 3); assert.match(errs[0]!, /task shape refused/);
    for (const old of [null, undefined, "", "{}", "not json", '{"task":{"origin":"robot"}}', "[]", "null"]) assert.equal(line(old as never), ORIGIN_UNKNOWN);
  });
  test("odd names never become links or mentions", () => {
    const l = line(originRecord("idea", { title: "T", ref: "x", now: NOW, by: "[@Kurt](#member:k) <b>Ünï</b> @everyone https://evil.example" }));
    assert.doesNotMatch(l.slice("From: an idea by ".length), /[@<>\[\]()\/:]/); assert.match(l, /^From: an idea by /);
    assert.equal(line(originRecord("idea", { title: "T", ref: "x", now: NOW, by: "@@@" })), "From: an idea");
    assert.ok(line(originRecord("idea", { title: "T", ref: "x", now: NOW, by: "A".repeat(500) })).length < 70);
    assert.equal(line(originRecord("source", { title: "T", ref: "not a url", now: NOW })), "From: a source");
    assert.equal(line(originRecord("source", { title: "T", ref: "https://exa\u202emple.com/", now: NOW })).includes("\u202e"), false);
  });
});

describe("in the list", () => {
  test("a typed idea keeps its record and says it in the card; the same words twice are one record", async () => {
    const w = world(); await w.b.saveIdea("Bigger buttons on the sprint screen for thumbs", "o/harbor-edge", "Connor"); await Promise.all(w.work);
    await w.b.saveIdea("Bigger buttons on the sprint screen for thumbs", "o/harbor-edge", "Connor");
    assert.equal(w.items().length, 1); assert.equal(line(w.items()[0]!.task), "From: an idea by Connor");
    assert.match(w.posts[0]!.body.body, /From: an idea by Connor/); assert.equal(w.posts.length, 1);
  });
  test("a link idea reads as a source; an old item and a refused record still have their card", async () => {
    const w = world(); await w.b.saveIdea("Look at https://docs.example.org/page for the catalog", "o/harbor-edge", "Connor"); await Promise.all(w.work);
    assert.equal(line(w.items()[0]!.task), "From: a source, docs.example.org");
    w.db.prepare("UPDATE items SET task = NULL").run(); assert.equal(line(w.items()[0]!.task), ORIGIN_UNKNOWN);
  });
  test("a private idea's origin line is posted in its own Space only, never in the shared digest", async () => {
    const w = world(); const card = { title: "T", summary: "s", insights: [], relevance: "r", milestone: "later", node_ids: [], effort: "S", lane: "engine", proposal_kind: "code", proposal_title: "Tide", proposal_description: "d", reuse: "none", acceptance_criteria: [] };
    const sc = { priority: "P1", wsjf: 1, moscow: "Should" };
    w.b.postCardPoll = async () => {}; w.b.standup = () => ""; w.b.spaceName = async () => "x";
    const c = { id: "idea:a", source: "idea", url: "https://h/x", title: "Tide", author: "", text: "Show the tide", who: "Connor", privateSpace: "connors-space" };
    w.db.prepare("INSERT INTO items (id, source, url, title, task) VALUES (?,?,?,?,?)").run("idea:a", "idea", "https://h/x", "Tide", originRecord("idea", { title: "Tide", ref: "idea:a", now: NOW, by: "Connor" }));
    await w.b.deliverRowboat([{ c, card, score: sc }], { current: null } as never, [], "connors-space");
    assert.ok(w.posts.length >= 2 && w.posts.every((p) => p.path.startsWith("/v1/spaces/connors-space/")));
    assert.ok(w.posts.some((p) => /From: an idea by Connor/.test(p.body.body)));
    assert.equal(w.posts.some((p) => /Connor/.test(p.body.body) && !/connors-space/.test(p.path)), false);
  });
  test("a card with no record is still made and says origin not recorded", async () => {
    const w = world(); const card = { title: "T", summary: "s", insights: [], relevance: "r", milestone: "later", node_ids: [], effort: "S", lane: "engine", proposal_kind: "code", proposal_title: "Tide", proposal_description: "d", reuse: "none", acceptance_criteria: [] };
    w.b.postCardPoll = async () => {}; w.b.standup = () => ""; w.b.spaceName = async () => "x";
    w.db.prepare("INSERT INTO items (id, source, url, title) VALUES (?,?,?,?)").run("url:a", "web", "https://e.com/a", "A");
    await w.b.deliverRowboat([{ c: { id: "url:a", source: "web", url: "https://e.com/a", title: "A", author: "", text: "t" }, card, score: { priority: "P1", wsjf: 1, moscow: "Should" } }], { current: null } as never, [], undefined);
    assert.ok(w.posts.some((p) => p.body.body.includes(ORIGIN_UNKNOWN)));
  });
});
