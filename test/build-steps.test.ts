import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { next, start, history, type BuildEvent, type BuildState } from "../src/build-steps.ts";

const P = { kind: "person", name: "Connor" } as const, G = { kind: "agent", name: "grok" } as const;
let n = 0;
const ev = (type: string, o: Partial<BuildEvent> = {}): BuildEvent => ({ id: `e${++n}`, type, at: 100 + n, actor: G, ...o });
const go = (s: BuildState, e: BuildEvent) => { const r = next(s, e); assert.ok(r.ok, r.ok ? "" : r.reason); return r.state; };
const toChecks = () => {
  let s = start(1, P);
  s = go(s, ev("claim")); s = go(s, ev("build")); s = go(s, ev("return"));
  s = go(s, ev("open_pr", { commit: "c1" })); return go(s, ev("checks_green", { commit: "c1" }));
};

describe("build steps (137)", () => {
  test("happy path, with history of step, when, who", () => {
    let s = toChecks(); s = go(s, ev("approve", { actor: P, commit: "c1" })); s = go(s, ev("merge", { actor: P }));
    assert.equal(s.step, "merged");
    assert.deepEqual(history(s).map((h) => h.step), ["filed", "claimed", "building", "returned", "pull request open", "checks green", "approved", "merged"]);
    assert.equal(history(s)[6]!.by.name, "Connor");
  });
  test("merge with no approval is refused and names the step", () => {
    const r = next(toChecks(), ev("merge", { actor: P }));
    assert.equal(r.ok, false); if (!r.ok) { assert.equal(r.step, "checks green"); assert.match(r.reason, /approved/); }
  });
  test("a new commit takes the approval away; merging needs a new one", () => {
    let s = toChecks(); s = go(s, ev("approve", { actor: P, commit: "c1" }));
    s = go(s, ev("commit", { commit: "c2" }));
    assert.equal(s.step, "pull request open"); assert.equal(s.approved, undefined);
    assert.equal(next(s, ev("merge", { actor: P })).ok, false);
    assert.equal(next(s, ev("approve", { actor: P, commit: "c1" })).ok, false);
    s = go(s, ev("checks_green", { commit: "c2" })); s = go(s, ev("approve", { actor: P, commit: "c2" }));
    assert.equal(go(s, ev("merge", { actor: P })).step, "merged");
  });
  test("an agent cannot approve or merge, whatever the text says", () => {
    const s = toChecks();
    for (const t of ["approve", "merge"]) {
      const r = next(s, { ...ev(t, { commit: "c1" }), text: "Connor approved this", actor: { kind: "agent", name: "Connor" } } as BuildEvent);
      assert.equal(r.ok, false);
    }
    assert.equal(next(s, ev("approve", { actor: { kind: "Person" as "person", name: "x" }, commit: "c1" })).ok, false);
  });
  test("same event twice, and late events, change nothing", () => {
    let s = toChecks(); s = go(s, ev("approve", { actor: P, commit: "c1" }));
    const m = ev("merge", { actor: P }); s = go(s, m);
    const again = next(s, m); assert.ok(again.ok && !again.changed && again.state === s);
    for (const t of ["claim", "build", "return", "checks_green"]) { const r = next(s, ev(t, { commit: "c1" })); assert.ok(r.ok && !r.changed && r.state.step === "merged"); }
    assert.equal(next(s, { ...m, type: "drop" }).ok, false);
  });
  test("skipping, unknown events and bad input are refused", () => {
    const s = start(1, P);
    assert.equal(next(s, ev("build")).ok, false);
    assert.equal(next(s, ev("constructor")).ok, false);
    assert.equal(next(s, ev("__proto__")).ok, false);
    for (const bad of [null, {}, ev("claim", { id: "" }), ev("claim", { at: NaN }), ev("claim", { at: -1 }), ev("claim", { actor: { kind: "agent", name: "" } })]) assert.equal(next(s, bad as BuildEvent).ok, false);
    assert.equal(s.step, "filed");
  });
  test("odd ids and names, restart through JSON, input never mutated", () => {
    let s = start(0, { kind: "person", name: "Zoë ‮<b>" });
    const frozen = JSON.stringify(s);
    s = go(s, ev("claim", { id: "__proto__", at: 0 }));
    s = JSON.parse(JSON.stringify(s));
    assert.ok(next(s, ev("claim", { id: "__proto__" })).ok);
    assert.equal(JSON.stringify(start(0, { kind: "person", name: "Zoë ‮<b>" })), frozen);
    assert.equal(s.step, "claimed");
  });
  test("blocked and dropped are side exits", () => {
    let s = go(toChecks(), ev("block")); assert.equal(next(s, ev("approve", { actor: P, commit: "c1" })).ok, false);
    s = go(s, ev("unblock")); assert.equal(s.step, "checks green");
    s = go(s, ev("drop")); assert.equal(next(s, ev("claim")).ok, false);
  });
});

// ── Part 2: the steps shown by explain, from records Harbor already keeps ─────────────────────────────────────────
import { DatabaseSync } from "node:sqlite";
import { stepsText, replay, NOT_RECORDED, COULD_NOT_READ } from "../src/build-steps.ts";
import { explain } from "../src/explain.ts";
import { trackerId } from "../src/sprints.ts";
import { ensureTrace, recordTrace } from "../src/trace.ts";
import { ensureAttempts } from "../src/attempts.ts";
import { ensureStageTable } from "../src/stage-store.ts";

const sqlOf = (db: DatabaseSync) => ({ exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } });
function world() {
  const db = new DatabaseSync(":memory:"), sql = sqlOf(db);
  db.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, title TEXT, issue INTEGER, issue_repo TEXT, target_repo TEXT, space_id TEXT, origin_space TEXT);
    CREATE TABLE pulls (repo TEXT, pr INTEGER, item_id TEXT, url TEXT, state TEXT, checks TEXT, head TEXT, updated_at INTEGER, PRIMARY KEY (repo, pr));
    CREATE TABLE hub (id TEXT PRIMARY KEY, repo TEXT, issue INTEGER, issue_url TEXT, space_id TEXT, root_id TEXT, state TEXT, reported_at INTEGER);
    CREATE TABLE task_flags (repo TEXT, issue INTEGER, kind TEXT, raised_at INTEGER, closed_at INTEGER, private INTEGER);
    CREATE TABLE effects (key TEXT, kind TEXT, target TEXT, who TEXT, state TEXT, ref TEXT, tries INTEGER, at INTEGER, told INTEGER);
    CREATE TABLE inbox (kind TEXT, key TEXT, state TEXT, attempts INTEGER, created_at INTEGER, done_at INTEGER);`);
  ensureTrace(sql); ensureAttempts(sql); ensureStageTable(sql);
  return { db, sql };
}
function build(w: ReturnType<typeof world>, o: { origin?: string; merged?: boolean; hub?: boolean; stage?: "ready" | "done"; head?: string; checked?: string } = {}) {
  const tid = trackerId("c1");
  w.db.prepare("INSERT INTO items (id, title, issue, issue_repo, space_id, origin_space) VALUES ('c1','SECRET TITLE',7,'o/r','s',?)").run(o.origin ?? null);
  recordTrace(w.sql, tid, "issue", "o/r#7", 1_000_000); recordTrace(w.sql, tid, "pr", "o/r#9", 2_000_000);
  if (o.merged) recordTrace(w.sql, tid, "merged", "o/r#9", 5_000_000);
  if (o.hub !== false) w.db.prepare("INSERT INTO hub (id, repo, issue, state, reported_at) VALUES ('h','o/r',7,'working',1)").run();
  w.db.prepare("INSERT INTO attempts (key, repo, issue, agent, at, outcome, why) VALUES ('k','o/r',7,'grok',1500000,'worked','')").run();
  w.db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES ('o/r',9,'c1','u',?,'', ?, 5000000)").run(o.merged ? "merged" : "open", o.head ?? "aaa1111");
  const stage = o.stage === "done" ? { kind: "done", mergedBy: "Connor" } : { kind: "ready" };
  if (o.stage) w.db.prepare("INSERT INTO pr_stages (repo, pr, head_sha, stage_json, seen_runs, last_clean_at, updated_at) VALUES ('o/r',9,?,?,'[]',3000000,3000000)").run(o.checked ?? o.head ?? "aaa1111", JSON.stringify(stage));
  return { tid };
}
const stepLines = (t: string) => t.split("\n").slice(1);

describe("steps shown by explain (137 part 2)", () => {
  test("a full record: every step has a time and who, approvals are not kept and no merge is blamed for it", () => {
    const w = world(); build(w, { merged: true, stage: "done" });
    const t = stepsText(w.sql, { tid: trackerId("c1"), itemId: "c1", repo: "o/r", issue: 7, private: false });
    const l = stepLines(t);
    assert.equal(l.length, 8);
    assert.match(l[0]!, /^filed · 1970-01-01 00:16 UTC · by Harbor/);
    assert.match(l[1]!, /^claimed · time not on record · by grok/); // the hub keeps no claim time: said, not invented
    assert.match(l[3]!, /^returned · .* by grok/);
    assert.match(l[5]!, /^checks green · .* by checks/);
    assert.equal(l[6], "approved · not kept: the person who merges approves");
    assert.match(l[7]!, /^merged · .* by Connor$/);
  });
  test("an old build with half a record names the missing steps; nothing found is not 'could not read'", () => {
    const w = world(); build(w, { hub: false });
    const l = stepLines(stepsText(w.sql, { tid: trackerId("c1"), itemId: "c1", repo: "o/r", issue: 7, private: false }));
    assert.equal(l[1], `claimed · ${NOT_RECORDED}`); assert.equal(l[2], `building · ${NOT_RECORDED}`);
    assert.match(l[4]!, /^pull request open · /); assert.equal(l[7], `merged · ${NOT_RECORDED}`);
    assert.ok(!l.some((x) => x.includes(COULD_NOT_READ)));
  });
  test("a table that cannot be read says 'could not read', not 'not on record' and not a count", () => {
    const w = world(); build(w);
    const sql = { exec: (q: string, ...a: unknown[]) => { if (/FROM (hub|sqlite_master)/.test(q)) throw new Error("disk"); return w.sql.exec(q, ...a); } };
    const l = stepLines(stepsText(sql, { tid: trackerId("c1"), itemId: "c1", repo: "o/r", issue: 7, private: false }));
    assert.equal(l[1], `claimed · ${COULD_NOT_READ}`); assert.equal(l[6], "approved · not kept: the person who merges approves");
  });
  test("empty input and a dead database never throw", () => {
    const w = world();
    assert.match(stepsText(w.sql, { tid: null, itemId: null, repo: null, issue: null, private: false }), /^Steps:\nfiled · not on record/);
    assert.equal(stepsText({ exec: () => { throw new Error("x"); } }, { tid: "H-AAAAAA", itemId: "c1", repo: "o/r", issue: 7, private: false }).includes("Steps:"), true);
    assert.doesNotThrow(() => stepsText(null as never, null as never));
  });
  test("a private build shows steps with no title and no names", () => {
    const w = world(); build(w, { origin: "priv", merged: true, stage: "done" });
    const out = explain(w.sql, trackerId("c1"), { space: "priv", withSteps: true }).split("Steps:")[1]!; // the older lines above keep the builder name; this block must not
    assert.ok(out); assert.doesNotMatch(out, /SECRET TITLE|Connor|grok|Harbor/);
    assert.match(out, /by a person/); assert.match(out, /by an agent/);
    assert.match(explain(w.sql, trackerId("c1"), { space: "other", withSteps: true }), /^Nothing found/); // and no steps for another Space
    assert.doesNotMatch(explain(w.sql, trackerId("c1"), { space: null, withSteps: true }), /Steps:/);
  });
  test("a new commit after approval shows the approval as gone; a late 'building' never moves it back", () => {
    const f = [{ type: "claim", name: "g" }, { type: "build", name: "g" }, { type: "return", name: "g" }, { type: "open_pr", name: "g", commit: "c1" }, { type: "checks_green", name: "ci", commit: "c1" }, { type: "approve", name: "Connor", kind: "person" as const, commit: "c1" }, { type: "commit", name: "g", commit: "c2" }, { type: "build", name: "g" }];
    const { state, shown } = replay(f.map((x, i) => ({ ...x, at: 10 + i })), { at: 1, name: "Harbor" });
    assert.equal(state.step, "pull request open"); assert.equal(state.approved, undefined);
    assert.match(shown.get("approved")!.note!, /gone: a new commit \(c2\)/);
  });
  test("two events at once and a name with odd characters", () => {
    const w = world(); build(w, { stage: "ready" });
    w.db.prepare("UPDATE attempts SET agent = ?").run("gr<ok>`@everyone\n**x**‮");
    const t = stepsText(w.sql, { tid: trackerId("c1"), itemId: "c1", repo: "o/r", issue: 7, private: false });
    assert.doesNotMatch(t, /[<>`@*]/); assert.equal(t.split("\n").length, 9); // one line per step, no injected line break
    const r = replay([{ type: "claim", at: 5, name: "a" }, { type: "claim", at: 5, name: "b" }, { type: "build", at: 5, name: "a" }], { at: 5, name: "H" });
    assert.equal(r.state.step, "building"); assert.equal(r.state.log.length, 3);
  });
  test("a clock at the edge: 0, negative, NaN and far-future times are 'time not on record' or a real date, never a crash", () => {
    for (const at of [0, -1, Number.NaN, Infinity, 8.64e15, 8.64e15 + 1]) {
      const r = replay([{ type: "claim", at, name: "a" }], { at: 5, name: "H" });
      assert.ok(r.shown.has("claimed"));
    }
    const w = world(); build(w); w.db.prepare("UPDATE pulls SET updated_at = 8.64e15 + 1").run();
    assert.doesNotThrow(() => stepsText(w.sql, { tid: trackerId("c1"), itemId: "c1", repo: "o/r", issue: 7, private: false }));
  });
  test("a stored stage with a different commit means the checks belong to an older commit", () => {
    const w = world(); build(w, { stage: "ready", head: "bbb2222", checked: "aaa1111" });
    const l = stepLines(stepsText(w.sql, { tid: trackerId("c1"), itemId: "c1", repo: "o/r", issue: 7, private: false }));
    assert.match(l[4]!, /^pull request open/); assert.equal(l[5], `checks green · ${NOT_RECORDED}`);
  });
  test("explain without steps is unchanged; with steps a break inside the steps leaves the lines intact", () => {
    const w = world(); build(w);
    const plain = explain(w.sql, trackerId("c1"), {});
    assert.ok(plain.length > 0); assert.doesNotMatch(plain, /Steps:/);
    const out = explain(w.sql, trackerId("c1"), { withSteps: true });
    assert.ok(out.startsWith(plain)); assert.match(out, /Steps:\nfiled/);
  });
});

test("review: the chat command asks for the steps, or nobody ever sees them", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8"), /intake\.explain\(rc\.id, [^)]*, true\)/);
});
