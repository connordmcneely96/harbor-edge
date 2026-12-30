// Failure drill (runway 103, #301): four planted faults explained from Harbor's own records.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IntakeBrain } from "../src/intake.ts";
import { repoCommand } from "../src/agent.ts";
import { explain, LINES_MAX } from "../src/explain.ts";
import { trackerId } from "../src/sprints.ts";

const sqlOf = (db: DatabaseSync) => ({ exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } });

function brain(file = ":memory:") {
  const db = new DatabaseSync(file), kv = new Map<string, unknown>();
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: sqlOf(db), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com", AGENT_KEY: "k", AGENT_ORG: "lld-team" } as never) as any;
  b.openInLane = async () => 0; b.onboarded = async () => true; b.say = async () => {}; b.alert = async () => []; b.gardenUpdate = async () => {}; b.sprintsRecord = async () => "recorded"; b.paused = async () => null;
  b.harbor = async () => ({ members: [{ id: "a1", displayName: "Grok", kind: "agent" }] });
  return { b, db, kv };
}
const spec = { title: "Add a thing", description: "Do it well", acceptance: ["It shows the thing on the screen", "A test covers it"], evidence: ["test output"], effort: "S", lane: "engine", priority: "P1", session: "S6", source: "x", node_ids: [], reuse: "none", kind: "story" };
function card(db: DatabaseSync, id: string, extra: { origin?: string; space?: string } = {}) {
  db.prepare("INSERT INTO items (id, title, status, spec, space_id, root_id, url, origin_space) VALUES (?,?,?,?,?,?,?,?)").run(id, "Secret title", "approved", JSON.stringify(spec), extra.space ?? "s", "r", "https://x.y", extra.origin ?? null);
  return trackerId(id);
}
const lines = (s: string) => s.split("\n");

describe("four planted faults, through the real IntakeBrain", () => {
  test("1: a write to GitHub that times out, then turns out to have worked", async () => {
    const { b, db } = brain();
    const tid = card(db, "i1");
    let listed: unknown[] = [];
    b.ghCall = async (m: string, p: string) => {
      if (m === "GET" && p.includes("/issues?")) return listed;
      if (m === "POST" && p === "/repos/o/r/issues") throw new Error("fetch failed: timeout"); // it did land, but GitHub's list does not show it yet
      return { number: 5, html_url: "u" };
    };
    await b.promote("i1", []).catch(() => {});
    const during = await b.explain(tid);
    assert.match(during, /no answer/);
    assert.doesNotMatch(during, /failed/);
    db.prepare("UPDATE effects SET at = at - 600000").run(); // past the settle time
    listed = [{ number: 5, html_url: "u", body: "harbor-item:i1" }]; // GitHub now lists it: the write had worked
    await b.promote("i1", []).catch(() => {});
    const after = await b.explain(tid);
    assert.match(after, /no answer at first; later found filed, so it worked/);
    assert.match(after, /Still open: nothing on record\./);
    assert.match(after, /Still open:/);
    assert.ok(lines(after).length <= LINES_MAX);
  });

  test("2: a tool or repo that is down", async () => {
    const { b, db } = brain();
    const tid = card(db, "i2");
    b.ghCall = async (m: string, p: string) => {
      if (m === "GET" && p.includes("/issues?")) return [];
      if (m === "POST") throw new Error("GitHub POST /repos/o/r/issues → 503 Service Unavailable");
      return {};
    };
    await b.promote("i2", []).catch(() => {});
    const text = await b.explain(tid);
    assert.match(text, /no answer/);
    assert.doesNotMatch(text, /failed/);
    assert.match(text, /still open/);
  });

  test("3: the same event delivered twice", async () => {
    const { b, db } = brain();
    const tid = card(db, "i3");
    db.prepare("UPDATE items SET status = 'promoted', issue = 7, issue_repo = 'o/r' WHERE id = 'i3'").run();
    const hook = { action: "labeled", label: { name: "building" }, repository: { full_name: "o/r" }, issue: { number: 7, title: "T", html_url: "u", state: "open", labels: [{ name: "building" }, { name: "engine:grok" }] } };
    assert.equal(await b.onGitHub("issues", "d-1", hook), "queued");
    assert.equal(await b.onGitHub("issues", "d-1", hook), "duplicate");
    await b.onGitHub("issues", "d-2", hook); // the same event again under a new delivery id
    const text = await b.explain(tid);
    assert.equal(lines(text).filter((l) => l.includes("hand-off filed")).length, 1, text);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind = 'train'").get()!.n, 1);
  });

  test("4: a hand-off that was filed but whose second half failed", async () => {
    const { b, db } = brain();
    const tid = card(db, "i4");
    db.prepare("UPDATE items SET status = 'promoted', issue = 8, issue_repo = 'o/r' WHERE id = 'i4'").run();
    const hook = { action: "labeled", label: { name: "building" }, repository: { full_name: "o/r" }, issue: { number: 8, title: "T", html_url: "u", state: "open", labels: [{ name: "building" }, { name: "engine:grok" }] } };
    await b.onGitHub("issues", "h-1", hook);
    b.harbor = async (m: string) => { if (m === "POST") throw new Error("Harbor POST → 502"); return { members: [{ id: "a1", displayName: "Grok", kind: "agent" }] }; };
    for (let i = 0; i < 8; i++) { db.prepare("UPDATE inbox SET lease_until = 0 WHERE state = 'pending'").run(); await b.drainInbox(); }
    const text = await b.explain("#8");
    assert.match(text, /hand-off filed/);
    assert.match(text, /hand-off post: (failed|not done yet)/);
    assert.match(text, /still open/);
    assert.ok(tid);
  });

  test("5: a card with no records at all", async () => {
    const { b, db } = brain();
    const tid = card(db, "i5");
    const text = await b.explain(tid);
    assert.match(text, /not on record/);
    assert.doesNotMatch(text, /failed/);
    assert.match(await b.explain("H-000000"), /not on record/);
  });

  test("a private card is explained only in its own Space", async () => {
    const { b, db } = brain();
    const tid = card(db, "i6", { origin: "mine", space: "mine" });
    db.prepare("INSERT INTO trace_events (tid, stage, ref, at) VALUES (?, 'issue', 'o/r#9', ?)").run(tid, Date.now());
    db.prepare("UPDATE items SET issue = 9, issue_repo = 'o/r' WHERE id = 'i6'").run();
    const unknown = await b.explain("H-000000");
    const elsewhere = await b.explain(tid, "other");
    assert.doesNotMatch(elsewhere, /build issue filed/);
    assert.equal(elsewhere, unknown);
    for (const ref of ["#9", "o/r#9", "i6"]) {
      assert.equal(await b.explain(ref, "other"), unknown, ref);
      assert.match(await b.explain(ref, "mine"), /build issue filed/, ref);
    }
    assert.match(await b.explain(tid, "mine"), /build issue filed/);
    db.prepare("UPDATE items SET space_id = 'digest' WHERE id = 'i6'").run();
    assert.equal(await b.explain(tid, "digest"), unknown); // only the Space it came from
  });

  test("a private card gives no detail when the asker's Space is missing or unreadable", async () => {
    const { b, db } = brain();
    const tid = card(db, "i11", { origin: "mine", space: "mine" });
    const pub = card(db, "i12");
    for (const t of [tid, pub]) db.prepare("INSERT INTO trace_events (tid, stage, ref, at) VALUES (?, 'issue', 'o/r#11', ?)").run(t, Date.now());
    db.prepare("UPDATE items SET issue = 11, issue_repo = 'o/r' WHERE id = 'i11'").run();
    const unknown = await b.explain("H-000000");
    assert.equal(await b.explain(tid), unknown);
    for (const space of [undefined, null, "", "   ", 42, {}, ["mine"]]) {
      for (const ref of [tid, "#11", "o/r#11"]) {
        const text = await b.explain(ref, space);
        assert.equal(text, unknown, ref);
        assert.match(text, /not on record/);
        assert.doesNotMatch(text, /build issue filed/);
      }
      assert.equal(explain(sqlOf(db) as never, tid, { space: space as never }), unknown);
    }
    const unreadable = { get space(): string { throw new Error("cannot read"); } };
    assert.equal(explain(sqlOf(db) as never, tid, unreadable), unknown);
    // When the cards themselves cannot be read, an issue reference gives no detail either.
    const broken = { exec: (q: string, ...a: unknown[]) => { if (/FROM items/.test(q)) throw new Error("cannot read"); return sqlOf(db).exec(q, ...a); } };
    assert.match(explain(broken as never, "o/r#11", { defaultRepo: "o/r" }), /not on record/);
    assert.match(await b.explain(pub), /build issue filed/); // a public card still answers
  });

  test("the explain routing line passes the request's Space", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8");
    const m = src.match(/rc\.kind === "explain" \? await (intake\.explain\(.*\))/);
    assert.ok(m);
    const call = new Function("intake", "rc", "inv", "return " + m![1]);
    const { b, db } = brain();
    const tid = card(db, "i13", { origin: "mine", space: "mine" });
    db.prepare("INSERT INTO trace_events (tid, stage, ref, at) VALUES (?, 'issue', 'o/r#13', ?)").run(tid, Date.now());
    assert.match(await call(b, { id: tid }, { conversation: { spaceId: "mine" } }), /build issue filed/);
    assert.match(await call(b, { id: tid }, { conversation: { spaceId: "other" } }), /^Nothing found/);
    assert.match(await call(b, { id: tid }, {}), /^Nothing found/);
  });
});

describe("break tests", () => {
  test("empty input", async () => {
    const { b } = brain();
    for (const ref of ["", "   ", "#", "nonsense"]) assert.match(await b.explain(ref), /not on record/, ref);
    const bare = new DatabaseSync(":memory:");
    assert.match(explain(sqlOf(bare), "o/r#3"), /not on record/);
  });

  test("two events at once: two explains together read the same, and write nothing", async () => {
    const { b, db } = brain();
    const tid = card(db, "i7");
    db.prepare("INSERT INTO trace_events (tid, stage, ref, at) VALUES (?, 'card', 'x/feature', ?)").run(tid, Date.now());
    const before = db.prepare("SELECT COUNT(*) AS n FROM trace_events").get()!.n;
    const [a, c] = await Promise.all([b.explain(tid), b.explain(tid)]);
    assert.equal(a, c);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM trace_events").get()!.n, before);
  });

  test("a restart in the middle: the same explanation from the file after reopening", async () => {
    const dir = mkdtempSync(join(tmpdir(), "explain-"));
    const file = join(dir, "db.sqlite");
    const a = brain(file);
    const tid = card(a.db, "i8");
    a.db.prepare("INSERT INTO effects (key, kind, target, who, state, ref, tries, at) VALUES (?, 'build issue', 'o/r', '', 'unknown', '', 1, ?)").run("issue:o/r:i8", Date.now());
    const before = await a.b.explain(tid);
    a.db.close();
    const c = brain(file);
    assert.equal(await c.b.explain(tid), before);
    assert.match(before, /no answer/);
  });

  test("a clock at a limit: more than eight records keep the newest, oldest first, at most eight lines", async () => {
    const { b, db } = brain();
    const tid = card(db, "i9");
    const t0 = Date.UTC(2026, 11, 1);
    for (let i = 0; i < 12; i++) db.prepare("INSERT INTO trace_events (tid, stage, ref, at) VALUES (?, 'model', ?, ?)").run(tid, `m${i}`, i === 11 ? 0 : t0 + i * 60_000);
    const text = await b.explain(tid);
    const ls = lines(text);
    assert.ok(ls.length <= LINES_MAX, text);
    assert.ok(!text.includes("m0 ") && !/· m0$/.test(text));
    assert.match(ls[ls.length - 1]!, /^Still open:/);
  });

  test("odd characters in the ref and stored reasons", async () => {
    const { b, db } = brain();
    const tid = card(db, "i10");
    db.prepare("UPDATE items SET issue = 10, issue_repo = 'o/r' WHERE id = 'i10'").run();
    db.prepare("INSERT INTO attempts (key, repo, issue, agent, at, outcome, why) VALUES ('k', 'o/r', 10, ?, ?, 'failed', ?)").run("gr<script>ok", Date.now(), "line\nbreak @all [x](y) " + "z".repeat(300));
    const text = await b.explain(`\`${tid}\``);
    assert.doesNotMatch(text, /[<>\[\]@`]/);
    assert.ok(lines(text).every((l) => l.length < 200));
    assert.match(await b.explain("<script>#"), /not on record/);
  });

  test("only an ID is a command: a question that starts with explain still reaches the agent", () => {
    for (const t of ["explain this", "explain yourself", "explain orbit", "explain", "explain why it failed"]) assert.notEqual(repoCommand(t)?.kind, "explain", t);
    for (const t of ["explain H-3AAAAA", "explain #300", "explain o/r#300."]) assert.equal(repoCommand(t)?.kind, "explain", t);
  });
  test("the command is recognised", () => {
    assert.deepEqual(repoCommand("@LLD Agent explain H-7K2Q9F", "LLD Agent"), { kind: "explain", id: "H-7K2Q9F" });
    assert.deepEqual(repoCommand("@LLD Agent explain #123", "LLD Agent"), { kind: "explain", id: "#123" });
  });
});
