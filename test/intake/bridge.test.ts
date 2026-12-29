// 634D / 638D: the Bridge data behind the Harbor app — shape, links, and that reading it changes nothing.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";
import { trackerId } from "../../src/sprints.ts";

function brainWith() {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const writes: string[] = [];
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; writes.push(q.trim().split(/\s+/)[0]!); st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { writes.push(`put ${k}`); kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {},
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", BUILD_REPOS: "o/harbor-edge", AGENT_WEEKLY_USD: "intake=5,builder=3" } as never);
  return { brain, db, writes };
}

describe("Bridge data (634D)", () => {
  test("counts, decision list with thread links, building and PRs", async () => {
    const { brain, db, writes } = brainWith();
    const add = (id: string, status: string, extra: Record<string, unknown> = {}) =>
      db.prepare("INSERT INTO items (id, title, status, priority, card, space_id, root_id, issue, issue_repo, wsjf, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, `T ${id}`, status, "P1", JSON.stringify({ proposal_title: `Do ${id}`, lane: "engine", read: "page", milestone: "S6" }), "sp", "rt", (extra.issue as number) ?? null, "o/harbor-edge", 2, Date.now());
    add("a", "posted"); add("b", "posted"); add("c", "spec"); add("d", "promoted", { issue: 90 }); add("e", "queued");
    db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)").run("o/harbor-edge", 91, "d", "https://github.com/o/harbor-edge/pull/91", "open", "", "", Date.now());
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;
    writes.length = 0;
    const d = (await brain.bridge()) as Record<string, any>;
    assert.deepEqual(d.queue, { cards: 2, specs: 1, queued: 1, source: "Harbor intake" });
    assert.equal(d.decide[0].kind, "spec");
    assert.equal(d.decide.length, 3);
    assert.equal(d.decide[1].link, "/lld-team/s/sp/t/rt");
    assert.equal(d.decide[1].read, "page");
    assert.match(d.decide[1].id, /^H-[0-9A-Z]{6}$/);
    assert.equal(d.building[0].id, trackerId("d"));
    assert.equal(d.building[0].issue, "https://github.com/o/harbor-edge/issues/90");
    assert.deepEqual(d.pulls[0], { pr: 91, url: "https://github.com/o/harbor-edge/pull/91", state: "open", repo: "harbor-edge", at: d.pulls[0].at });
    assert.equal(d.review.open, 1);
    assert.equal(d.spend.cap, 8);
    assert.ok(d.deploy.source && d.queue.source && d.spend.source, "every number names its source");
    assert.deepEqual(writes, [], "reading the Bridge writes nothing");
  });
  test("Builds board (638R): pre-approved work only, in four columns", async () => {
    const { brain, db, writes } = brainWith();
    const add = (id: string, status: string, issue: number | null = null) =>
      db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, target_repo, wsjf, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(id, `T ${id}`, status, "P1", JSON.stringify({ proposal_title: `Do ${id}`, lane: "ui" }), issue, issue ? "o/nexus" : null, "o/nexus", 1, Date.now());
    const pull = (pr: number, id: string, state: string) =>
      db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES (?,?,?,?,?,?,?,?)").run("o/nexus", pr, id, `https://github.com/o/nexus/pull/${pr}`, state, state === "open" ? "success" : "", "", Date.now());
    add("posted", "posted"); add("ready", "approved"); add("wait", "queued"); add("b", "promoted", 1); add("r", "promoted", 2); add("s", "promoted", 3); add("skip", "skipped");
    pull(10, "r", "open"); pull(11, "s", "merged");
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;
    writes.length = 0;
    const { builds } = (await brain.bridge()) as Record<string, any>;
    const ids = (col: { id: string }[]) => col.map((x) => x.id).sort();
    assert.deepEqual(ids(builds.onDeck), [trackerId("ready"), trackerId("wait")].sort(), "cards still waiting for ✅ are not on the board");
    assert.equal(builds.onDeck.find((x: any) => x.id === trackerId("wait")).waiting, "lane");
    assert.deepEqual(ids(builds.building), [trackerId("b")]);
    assert.deepEqual(ids(builds.review), [trackerId("r")]);
    assert.equal(builds.review[0].pull.checks, "success");
    assert.equal(builds.review[0].repo, "o/nexus");
    assert.deepEqual(ids(builds.shipped), [trackerId("s")]);
    assert.equal(builds.shippedWeek, 1);
    assert.deepEqual(writes, [], "the board is read-only");
  });
  test("Builds board (638W): a sibling whose twin is building leaves On deck", async () => {
    const { brain, db } = brainWith();
    const add = (id: string, status: string, sibling: string | null, issue: number | null = null) =>
      db.prepare("INSERT INTO items (id, title, status, priority, card, issue, issue_repo, target_repo, sibling_of, wsjf, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, `T ${id}`, status, "P1", JSON.stringify({ proposal_title: `Do ${id}`, lane: "ui" }), issue, issue ? "o/nexus" : null, "o/nexus", sibling, 1, Date.now());
    add("base", "promoted", null, 1); add("twin", "approved", "base");      // base building → twin hidden
    add("b2", "queued", null); add("t2", "promoted", "b2", 2);               // twin building → base hidden
    add("solo", "approved", null);                                          // nothing building → stays
    add("p3", "approved", null); add("t3", "queued", "p3");                  // neither building → both stay
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;
    const { builds } = (await brain.bridge()) as Record<string, any>;
    const ids = (col: { id: string }[]) => col.map((x) => x.id).sort();
    assert.deepEqual(ids(builds.onDeck), [trackerId("solo"), trackerId("p3"), trackerId("t3")].sort());
    assert.deepEqual(ids(builds.building), [trackerId("base"), trackerId("t2")].sort());
  });
  test("cached for 30 seconds", async () => {
    const { brain } = brainWith();
    let calls = 0;
    globalThis.fetch = (async () => (calls++, Response.json([]))) as typeof fetch;
    await brain.bridge(); const first = calls;
    await brain.bridge();
    assert.equal(calls, first);
  });
});
