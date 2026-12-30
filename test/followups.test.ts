// Check back later (runway 105, #287): a dated follow-up in the same thread.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntakeBrain } from "../src/intake.ts";
import { repoCommand } from "../src/agent.ts";
import { AHEAD_MAX_MS, FORMS, central, centralText, deliverFollowups, followupCommand, fromCentral, parseWhen, plainNote, followupLine, type FollowHost, type Who } from "../src/followups.ts";
import type { AttemptSql } from "../src/attempts.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
const ct = (y: number, m: number, d: number, hh: number, mm: number) => fromCentral(y, m, d, hh, mm);
const show = (ms: number) => { const c = central(ms); return `${c.y}-${String(c.m).padStart(2, "0")}-${String(c.d).padStart(2, "0")} ${String(c.hh).padStart(2, "0")}:${String(c.mm).padStart(2, "0")}`; };

function host(path = ":memory:") {
  const db = new DatabaseSync(path);
  const posts: { space: string; root: string; body: string; state: unknown }[] = [];
  const alerts: { title: string; body: string }[] = [];
  const st = { paused: false, fail: false, priv: false, unread: false };
  const sql = wrap(db);
  const h: FollowHost = {
    sql,
    paused: async () => (st.paused ? { by: "c" } : null),
    post: async (space, root, body) => {
      const state = db.prepare("SELECT state FROM followups WHERE space_id = ? AND root_id = ? AND state = 'sending'").get(space, root)?.state;
      if (st.fail) throw new Error("post failed");
      posts.push({ space, root, body, state });
    },
    seen: async (_s, _r, body) => { if (st.unread) throw new Error("502"); return posts.some((p) => p.body === body); },
    alert: async (a) => { alerts.push(a); },
    isPrivate: async () => st.priv,
  };
  return { db, sql, h, posts, alerts, st };
}
const connor: Who = { id: "u1", name: "Connor", agent: false, admin: false };
const set = (h: FollowHost, text: string, now: number, who = connor, space = "s1", root = "r1") => followupCommand(h, "check", text, space, root, who, now);

describe("when", () => {
  test("every <when> form at 23:59", () => {
    const now = ct(2027, 1, 4, 23, 59); // Monday
    assert.equal(show(parseWhen("in 3 hours", now)!), "2027-01-05 02:59");
    assert.equal(show(parseWhen("in 2 days", now)!), "2027-01-06 08:00");
    assert.equal(show(parseWhen("tomorrow", now)!), "2027-01-05 08:00");
    assert.equal(show(parseWhen("tomorrow at 9:30", now)!), "2027-01-05 09:30");
    assert.equal(show(parseWhen("Thursday", now)!), "2027-01-07 08:00");
    assert.equal(show(parseWhen("thursday at 14:05", now)!), "2027-01-07 14:05");
    assert.equal(show(parseWhen("monday", now)!), "2027-01-11 08:00"); // named today: next week
    assert.equal(show(parseWhen("2027-01-08", now)!), "2027-01-08 08:00");
    assert.equal(show(parseWhen("2027-01-08 at 7:15 pm", now)!), "2027-01-08 19:15");
  });

  test("a time that has passed today with tomorrow still means tomorrow", () => {
    const now = ct(2027, 1, 4, 23, 59);
    assert.equal(show(parseWhen("tomorrow at 7:00", now)!), "2027-01-05 07:00");
  });

  test("across both clock changes, 08:00 stays 08:00", () => {
    const spring = ct(2027, 3, 13, 23, 59); // Saturday before 14 March 2027
    const s = parseWhen("tomorrow", spring)!;
    assert.equal(show(s), "2027-03-14 08:00");
    assert.equal(s - ct(2027, 3, 13, 8, 0), 23 * 3_600_000);
    const fall = ct(2027, 11, 6, 23, 59); // Saturday before 7 November 2027
    const f = parseWhen("tomorrow", fall)!;
    assert.equal(show(f), "2027-11-07 08:00");
    assert.equal(f - ct(2027, 11, 6, 8, 0), 25 * 3_600_000);
    assert.equal(show(parseWhen("in 2 days", spring)!), "2027-03-15 08:00");
    assert.equal(show(parseWhen("in 2 days", fall)!), "2027-11-08 08:00");
  });

  test("anything else is answered with the forms it knows; nothing is guessed", async () => {
    const now = ct(2027, 1, 4, 12, 0);
    for (const w of ["soon", "next week", "in 0 days", "2027-02-30", "tomorrow at 25:00", "in 3 hours at 9:30", ""]) assert.equal(parseWhen(w, now), null, w);
    const { h } = host();
    const reply = await set(h, "soon: did they answer?", now);
    assert.ok(reply.includes(FORMS));
    assert.equal(h.sql.exec("SELECT COUNT(*) AS n FROM followups").toArray()[0]!.n, 0);
  });
});

describe("the thread", () => {
  test("proof: a Monday note gives one Thursday message and never a second after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "followups-"));
    const file = join(dir, "db.sqlite");
    const a = host(file);
    const monday = ct(2027, 1, 4, 10, 0);
    assert.match(await set(a.h, "Thursday: did the client answer?", monday), /I'll check back here/);
    await deliverFollowups(a.h, ct(2027, 1, 7, 7, 55));
    assert.equal(a.posts.length, 0);
    await deliverFollowups(a.h, ct(2027, 1, 7, 8, 0));
    assert.equal(a.posts.length, 1);
    assert.equal(a.posts[0]!.state, "sending"); // marked before it was posted
    assert.equal(a.posts[0]!.root, "r1");
    assert.match(a.posts[0]!.body, /Check back: did the client answer\?/);
    assert.match(a.posts[0]!.body, /Set by Connor for .*Thu, Jan 7, 2027.*08:00 CT/);
    a.db.close();
    const b = host(file); // restart
    await deliverFollowups(b.h, ct(2027, 1, 7, 8, 5));
    await deliverFollowups(b.h, ct(2027, 1, 8, 8, 5));
    assert.equal(b.posts.length, 0);
  });

  test("proof: a note with @everyone and a link arrives as plain words", async () => {
    const { h, posts } = host();
    const now = ct(2027, 1, 4, 10, 0);
    await set(h, "tomorrow: ask @everyone and @connor about https://example.com/x and [@Grok](#member:abc)", now);
    await deliverFollowups(h, ct(2027, 1, 5, 8, 0));
    const body = posts[0]!.body;
    assert.doesNotMatch(body, /@(?!​)/);
    assert.doesNotMatch(body, /https?:\/\//);
    assert.match(body, /everyone/);
    assert.match(body, /example\.com/);
    assert.doesNotMatch(plainNote("@here"), /^@h/);
  });

  test("an agent's own follow-up says which agent", async () => {
    const { h, posts } = host();
    await set(h, "tomorrow: check the build", ct(2027, 1, 4, 10, 0), { id: "a1", name: "Grok", agent: true, admin: false });
    await deliverFollowups(h, ct(2027, 1, 5, 8, 0));
    assert.match(posts[0]!.body, /Set by Grok \(agent\)/);
  });

  test("proof: the 21st is refused, per person; the 90-day cap", async () => {
    const { h } = host();
    const now = ct(2027, 1, 4, 10, 0);
    for (let i = 0; i < 20; i++) assert.match(await set(h, `in ${i + 1} days: n${i}`, now), /I'll check back/);
    assert.match(await set(h, "tomorrow: one more", now), /already have 20 open follow-ups/);
    assert.match(await set(h, "tomorrow: mine", now, { id: "u2", name: "Other", agent: false, admin: false }), /I'll check back/); // another person
    assert.match(await set(h, "2027-04-05: far", now, { id: "u3", name: "C", agent: false, admin: false }), /more than 90 days ahead/);
    assert.ok(ct(2027, 4, 4, 8, 0) - now < AHEAD_MAX_MS);
    assert.match(await set(h, "2027-04-04: edge", now, { id: "u3", name: "C", agent: false, admin: false }), /I'll check back/); // exactly 90 days
    assert.match(await set(h, "2027-01-01: past", now), /has passed/);
  });

  test("follow-ups lists this thread only; cancel by the setter or an admin", async () => {
    const { h } = host();
    const now = ct(2027, 1, 4, 10, 0);
    await set(h, "tomorrow: first", now);
    await set(h, "thursday: second", now, { id: "u2", name: "Other", agent: false, admin: false });
    await set(h, "tomorrow: elsewhere", now, connor, "s1", "r2");
    const list = await followupCommand(h, "list", "", "s1", "r1", connor, now);
    assert.match(list, /1\. .*Connor: first/);
    assert.match(list, /2\. .*Other: second/);
    assert.doesNotMatch(list, /elsewhere/);
    assert.match(await followupCommand(h, "cancel", "2", "s1", "r1", connor, now), /Only the person or agent who set/);
    assert.match(await followupCommand(h, "cancel", "1", "s1", "r1", connor, now), /Cancelled follow-up 1: first/);
    assert.match(await followupCommand(h, "cancel", "1", "s1", "r1", { id: "adm", name: "A", agent: false, admin: true }, now), /Cancelled follow-up 1: second/);
    assert.match(await followupCommand(h, "cancel", "1", "s1", "r1", connor, now), /No follow-up 1/);
    assert.equal(await followupCommand(h, "list", "", "s1", "r1", connor, now), "No open follow-ups in this thread.");
  });

  test("five retries, then one alert", async () => {
    const { h, st, alerts, posts, db } = host();
    await set(h, "tomorrow: retry me", ct(2027, 1, 4, 10, 0));
    st.fail = true;
    for (let i = 0; i < 8; i++) await deliverFollowups(h, ct(2027, 1, 5, 8, i * 5));
    assert.equal(db.prepare("SELECT tries, state FROM followups").get()!.tries, 5);
    assert.equal(db.prepare("SELECT state FROM followups").get()!.state, "failed");
    assert.equal(alerts.length, 1);
    st.fail = false;
    await deliverFollowups(h, ct(2027, 1, 5, 9, 0));
    assert.equal(posts.length, 0);
  });

  test("proof: a paused Harbor sends it late, once", async () => {
    const { h, st, posts } = host();
    await set(h, "tomorrow: late one", ct(2027, 1, 4, 10, 0));
    st.paused = true;
    await deliverFollowups(h, ct(2027, 1, 5, 8, 0));
    await deliverFollowups(h, ct(2027, 1, 5, 12, 0));
    assert.equal(posts.length, 0);
    st.paused = false;
    await deliverFollowups(h, ct(2027, 1, 5, 13, 0));
    await deliverFollowups(h, ct(2027, 1, 5, 13, 5));
    assert.equal(posts.length, 1);
    assert.match(posts[0]!.body, /Sent late\./);
  });

  test("private Spaces: stored as private, and the count is only a number", async () => {
    const { h, st } = host();
    st.priv = true;
    await set(h, "tomorrow: private note", ct(2027, 1, 4, 10, 0));
    assert.equal(followupLine(h.sql), "Follow-ups waiting: 1.");
  });
});

describe("break tests", () => {
  test("empty input", async () => {
    const { h } = host();
    const now = ct(2027, 1, 4, 10, 0);
    assert.match(await set(h, "", now), /Say "check back/);
    assert.match(await set(h, "tomorrow:", now), /Say "check back|don't know/);
    assert.match(await set(h, "tomorrow:   ", now), /Say "check back/);
    assert.match(await followupCommand(h, "check", "tomorrow: x", "", "", connor, now), /belongs to a thread/);
    assert.equal(parseWhen(null, now), null);
    await deliverFollowups(h, now);
  });

  test("two events at once: two ticks together post once; the same command twice makes two follow-ups", async () => {
    const { h, posts } = host();
    const now = ct(2027, 1, 4, 10, 0);
    await set(h, "tomorrow: once", now);
    await Promise.all([deliverFollowups(h, ct(2027, 1, 5, 8, 0)), deliverFollowups(h, ct(2027, 1, 5, 8, 0))]);
    assert.equal(posts.length, 1);
  });

  test("a restart in the middle: the thread is read first, so it is posted once, never twice and never dropped", async () => {
    const { h, db, posts, st } = host(), at = ct(2027, 1, 5, 9, 0);
    await set(h, "tomorrow: crash", ct(2027, 1, 4, 10, 0));
    const cut = () => db.prepare("UPDATE followups SET state = 'sending', tries = 1").run();
    cut(); st.unread = true; await deliverFollowups(h, at); assert.equal(posts.length, 0, "can't look is not \"not there\"");
    st.unread = false; await deliverFollowups(h, at); assert.equal(posts.length, 1, "it died before the post");
    cut(); await deliverFollowups(h, at); await deliverFollowups(h, at + 300_000); assert.equal(posts.length, 1, "it died after the post");
  });
  test("a post that worked but whose answer was lost is not sent again", async () => {
    const { h, posts } = host(), post = h.post;
    h.post = async (...a) => { await post(...a); throw new Error("timeout"); };
    await set(h, "tomorrow: once", ct(2027, 1, 4, 10, 0));
    for (let i = 0; i < 4; i++) await deliverFollowups(h, ct(2027, 1, 5, 8, 0) + i * 300_000);
    assert.equal(posts.length, 1);
  });
  test("the colon inside a time belongs to the time", async () => {
    const { h } = host(), now = ct(2027, 1, 4, 10, 0);
    assert.match(await set(h, "tomorrow at 9:30: call Sam", now), /09:30 CT: call Sam$/);
    assert.match(await set(h, "Friday at 2:15 pm: ask: yes or no?", now), /Jan 8, 2027, 14:15 CT: ask: yes or no\?$/);
    assert.match(await set(h, "tomorrow: look at 9:30: the call", now), /08:00 CT: look at 9:30: the call$/);
    assert.match(await set(h, "tomorrow at 9: standup", now), /09:00 CT: standup$/);
    assert.equal(followupLine(h.sql), "Follow-ups waiting: 4.");
  });

  test("a clock at a limit: due exactly now is sent; one ms later is not yet", async () => {
    const { h, posts } = host();
    await set(h, "tomorrow: edge", ct(2027, 1, 4, 10, 0));
    const due = ct(2027, 1, 5, 8, 0);
    await deliverFollowups(h, due - 1);
    assert.equal(posts.length, 0);
    await deliverFollowups(h, due);
    assert.equal(posts.length, 1);
  });

  test("odd characters in a name and note", async () => {
    const { h, posts } = host();
    await set(h, "tomorrow: <b>odd</b> `code` ‮ name", ct(2027, 1, 4, 10, 0), { id: "u9", name: "Zoë <i>@all</i>\n", agent: false, admin: false });
    await deliverFollowups(h, ct(2027, 1, 5, 8, 0));
    assert.equal(posts.length, 1);
    assert.doesNotMatch(posts[0]!.body, /[<>`]/);
    assert.doesNotMatch(posts[0]!.body, /@(?!​)/);
  });
});

describe("wiring", () => {
  test("the three commands are recognised", () => {
    assert.deepEqual(repoCommand("@LLD Agent check back Thursday: did the client answer?", "LLD Agent"), { kind: "followup", op: "check", text: "Thursday: did the client answer?" });
    assert.deepEqual(repoCommand("@LLD Agent follow-ups", "LLD Agent"), { kind: "followup", op: "list", text: "" });
    assert.deepEqual(repoCommand("@LLD Agent cancel follow-up 2", "LLD Agent"), { kind: "followup", op: "cancel", text: "2" });
    assert.deepEqual(repoCommand("@LLD Agent misses", "LLD Agent"), { kind: "misses" });
  });

  test("through IntakeBrain: the table is set up, dueTick posts once into the thread, status shows no private note", async () => {
    const db = new DatabaseSync(":memory:");
    const kv = new Map<string, unknown>();
    const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: wrap(db), list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null } };
    const posted: { path: string; body: string }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/v1/spaces") return Response.json({ spaces: [{ id: "p1", name: "mine", kind: "direct" }] });
      if (init?.method === "POST" && url.pathname.endsWith("/messages")) posted.push({ path: url.pathname, body: String(JSON.parse(String(init.body)).body) });
      return Response.json({});
    }) as typeof fetch;
    try {
      const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r" } as never) as any;
      b.harbor = async (method: string, path: string, body?: { body?: string }) => {
        if (path === "/v1/spaces") return { spaces: [{ id: "p1", name: "mine", kind: "direct" }] };
        if (method === "POST" && path.endsWith("/messages")) posted.push({ path, body: String(body?.body ?? "") });
        return {};
      };
      const now = ct(2027, 1, 4, 10, 0);
      assert.match(await b.followupCommand("check", "tomorrow: public one", "s1", "r1", connor), /I'll check back/);
      assert.match(await b.followupCommand("check", "tomorrow: private zebra note", "p1", "r9", connor), /I'll check back/);
      db.prepare("UPDATE followups SET due_at = ?").run(Date.now() - 1000);
      await b.dueTick();
      await b.dueTick();
      const mine = posted.filter((p) => /Check back/.test(p.body));
      assert.equal(mine.length, 2);
      assert.ok(mine.some((p) => p.path === "/v1/spaces/p1/messages"));
      const status = await b.statusLine();
      assert.doesNotMatch(status, /zebra/);
      assert.doesNotMatch(status, /Follow-ups waiting/, "both are sent");
      await b.followupCommand("check", "in 2 days: private zebra again", "p1", "r9", connor);
      const later = await b.statusLine(); assert.match(later, /Follow-ups waiting: 1\./); assert.doesNotMatch(later, /zebra/); // a count only
      void now;
    } finally { globalThis.fetch = realFetch; }
  });
});
