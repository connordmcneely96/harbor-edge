// Lease drill with the owner offline (runway 108, #302): a taken hand-over whose holder goes silent is offered again after 6 hours.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SILENT_MS, clock, ensureBriefing, holding, waitingFor, type Agent } from "../src/briefing.ts";
import type { AttemptSql } from "../src/attempts.ts";

const sqlOf = (db = new DatabaseSync(":memory:")): AttemptSql => ({ exec: (q, ...a) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } });
const H = 3_600_000;
const T0 = Date.parse("2026-12-30T12:00:00Z");
const grok: Agent = { id: "g", name: "Grok", engine: "grok" }, claude: Agent = { id: "c", name: "Claude", engine: "claude" }, gem: Agent = { id: "m", name: "Gemini", engine: "gemini" };
const find = (n: string) => ({ grok: { id: "g", name: "Grok" }, claude: { id: "c", name: "Claude" }, gemini: { id: "m", name: "Gemini" } })[n.toLowerCase()] ?? null;

/** Claude hands #302 over; Grok takes it at T0 and is never heard from again. */
function taken(db = new DatabaseSync(":memory:")) {
  const sql = sqlOf(db); ensureBriefing(sql);
  clock(sql, claude, { do: "out", task: "#302", done: "drill written", next: "run it" }, find, T0 - 1000);
  const id = Number(db.prepare("SELECT MAX(id) AS id FROM handovers").get()!.id);
  assert.equal(clock(sql, grok, { do: "in", take: id }, find, T0).ok, true);
  return { db, sql, id };
}
const row = (db: DatabaseSync, id: number) => db.prepare("SELECT * FROM handovers WHERE id = ?").get(id) as Record<string, unknown>;
const closedCount = (db: DatabaseSync) => Number(db.prepare("SELECT COUNT(*) AS n FROM handovers WHERE task = 'harbor-edge#302' AND closed_at IS NOT NULL").get()!.n);

describe("lease drill", () => {
  test("fault: a taken hand-over whose holder is silent for 6 hours is offered again", () => {
    const { sql, id } = taken();
    const offered = waitingFor(sql, claude, T0 + 6 * H + 60_000);
    assert.ok(offered.some((n) => n.id === id), "the silent holder's hand-over is offered again");
  });

  test("owner offline at 5:59: still held; at 6:01: offered again, marked", () => {
    const { sql, db, id } = taken();
    assert.equal(waitingFor(sql, claude, T0 + 6 * H - 60_000).some((n) => n.id === id), false);
    assert.equal(clock(sql, claude, { do: "in", take: id }, find, T0 + 6 * H - 60_000).status, 409);
    const offered = waitingFor(sql, claude, T0 + 6 * H + 60_000).find((n) => n.id === id);
    assert.ok(offered);
    assert.match(JSON.stringify(offered), /taken before by Grok, no word since /);
    assert.equal(row(db, id).closed_at, null);
  });

  test("exactly 6 hours: offered again; any clock call by the holder keeps it", () => {
    const a = taken();
    assert.ok(waitingFor(a.sql, claude, T0 + 6 * H).some((n) => n.id === a.id));
    const b = taken();
    clock(b.sql, grok, { do: "seen", through: T0 + 5 * H }, find, T0 + 5 * H);
    assert.equal(waitingFor(b.sql, claude, T0 + 6 * H + 60_000).some((n) => n.id === b.id), false);
    assert.ok(waitingFor(b.sql, claude, T0 + 11 * H).some((n) => n.id === b.id));
  });

  test("one named for a silent agent can really be taken by another, and is not offered back to its holder", () => {
    const sql = sqlOf(); ensureBriefing(sql); const T = Date.parse("2026-12-30T00:00:00Z"), A = { id: "a", name: "Claude", engine: "claude" }, G = { id: "g", name: "Grok", engine: "grok" }, V = { id: "v", name: "Antigravity", engine: "gemini" }, find = () => ({ id: "g", name: "Grok" });
    const id = clock(sql, A, { do: "out", task: "#5", done: "x", next: "y", to: "grok" }, find as never, T).note; clock(sql, G, { do: "in", take: id }, find as never, T + 1);
    assert.equal(clock(sql, V, { do: "in", take: id }, find as never, T + 3_600_000).status, 403, "not while the holder is alive");
    const late = T + SILENT_MS + 2; assert.equal(waitingFor(sql, G, late).length, 0); assert.equal(waitingFor(sql, V, late).length, 1);
    assert.equal(clock(sql, V, { do: "in", take: id }, find as never, late).status, 200);
  });
  test("two agents reaching for the same freed task at once: the first gets it", () => {
    const { sql, db, id } = taken();
    const t = T0 + 6 * H + 60_000;
    const first = clock(sql, claude, { do: "in", take: id }, find, t);
    const second = clock(sql, gem, { do: "in", take: id }, find, t);
    assert.equal(first.ok, true);
    assert.equal(second.status, 409);
    assert.equal(row(db, id).taken_by, "c");
  });

  test("the owner back one second after the re-take: told plainly, nothing closed twice", () => {
    const { sql, db, id } = taken();
    const t = T0 + 6 * H + 60_000;
    assert.equal(clock(sql, claude, { do: "in", take: id }, find, t).ok, true);
    const back = clock(sql, grok, { do: "finish", note: id }, find, t + 1000);
    assert.equal(back.ok, false);
    assert.match(back.text, /someone else has it/i);
    assert.equal(row(db, id).closed_at, null);
    assert.equal(clock(sql, claude, { do: "finish", note: id }, find, t + 2000).ok, true);
    const again = clock(sql, claude, { do: "finish", note: id }, find, t + 3000);
    assert.equal(again.ok, false);
    assert.equal(clock(sql, grok, { do: "finish", note: id }, find, t + 4000).ok, false);
    assert.equal(row(db, id).closed_at, t + 2000);
  });

  test("a task waiting for a person is never freed", () => {
    const sql = sqlOf(); ensureBriefing(sql);
    clock(sql, grok, { do: "in", task: "#302" }, find, T0);
    const out = clock(sql, grok, { do: "out", stuck: "a decision from Connor" }, find, T0 + 1);
    assert.equal(out.ok, true);
    for (const dt of [6 * H + 60_000, 48 * H, 20 * 24 * H]) {
      for (const who of [claude, gem, grok]) assert.equal(waitingFor(sql, who, T0 + dt).some((n) => n.id === out.note), false);
      assert.notEqual(clock(sql, claude, { do: "in", take: out.note }, find, T0 + dt).ok, true);
    }
  });

  test("each task finished exactly once, across a re-take", () => {
    const { sql, db, id } = taken();
    const t = T0 + 7 * H;
    clock(sql, gem, { do: "in", take: id }, find, t);
    clock(sql, grok, { do: "finish", note: id }, find, t + 1000);
    clock(sql, gem, { do: "finish", note: id }, find, t + 2000);
    clock(sql, gem, { do: "finish", note: id }, find, t + 3000);
    assert.equal(closedCount(db), 1);
    assert.equal(holding(sql, gem, t + 4000).length, 0);
  });
});

describe("break tests", () => {
  test("empty input", () => {
    const { sql, id } = taken();
    assert.equal(clock(sql, claude, {}, find, T0).status, 400);
    assert.equal(clock(sql, claude, { do: "in", take: "" }, find, T0 + 7 * H).status, 404);
    assert.equal(clock(sql, claude, { do: "finish" }, find, T0).ok, true);
    assert.deepEqual(waitingFor(sql, { id: "", name: "", engine: null }, T0 + 7 * H).filter((n) => n.id === id).length <= 1, true);
  });

  test("two at once: the holder clocks in the same moment another tries to take it", () => {
    const { sql, db, id } = taken();
    const t = T0 + 6 * H + 1;
    clock(sql, grok, { do: "in", task: "#302" }, find, t);
    assert.equal(clock(sql, claude, { do: "in", take: id }, find, t).status, 409);
    assert.equal(row(db, id).taken_by, "g");
  });

  test("a restart in the middle: the freed hand-over is still offered after reopening the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lease-"));
    const file = join(dir, "db.sqlite");
    const a = taken(new DatabaseSync(file));
    waitingFor(a.sql, claude, T0 + 7 * H);
    a.db.close();
    const db = new DatabaseSync(file), sql = sqlOf(db); ensureBriefing(sql);
    assert.ok(waitingFor(sql, claude, T0 + 7 * H).some((n) => n.id === a.id));
    assert.equal(clock(sql, claude, { do: "in", take: a.id }, find, T0 + 7 * H).ok, true);
  });

  test("a clock at a limit: 6 hours minus 1 ms held, exactly 6 hours freed", () => {
    const a = taken();
    assert.equal(waitingFor(a.sql, claude, T0 + 6 * H - 1).some((n) => n.id === a.id), false);
    assert.equal(waitingFor(a.sql, claude, T0 + 6 * H).some((n) => n.id === a.id), true);
  });

  test("odd characters in a name are shown plainly in the mark", () => {
    const db = new DatabaseSync(":memory:"), sql = sqlOf(db); ensureBriefing(sql);
    const odd: Agent = { id: "o", name: "Gr<script>@all\nok", engine: null };
    clock(sql, claude, { do: "out", task: "#302", done: "d", next: "n" }, find, T0 - 1000);
    const id = Number(db.prepare("SELECT MAX(id) AS id FROM handovers").get()!.id);
    clock(sql, odd, { do: "in", take: id }, find, T0);
    const n = waitingFor(sql, claude, T0 + 7 * H).find((x) => x.id === id);
    assert.ok(n);
    assert.match(JSON.stringify(n), /taken before by/);
    assert.doesNotMatch(JSON.stringify(n), /<script>|@all/);
  });
});
