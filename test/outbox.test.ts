// Runway 39, 82, 92, 101: a write happens once, a lost answer is asked about, and every write is on record without its words.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { EffectUnknown, SETTLE_MS, TRIES_MAX, ensureOutbox, logWrite, once, outboxLine, outcomeOf, unsettled, writeKind } from "../src/outbox.ts";

const mem = () => { const d = new DatabaseSync(":memory:"); const s = { exec: (q: string, ...a: unknown[]) => { const st = d.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as never[] }; st.run(...(a as never[])); return { toArray: () => [] as never[] }; } }; ensureOutbox(s as never); return s as any; };
const E = { key: "issue:o/r:1", kind: "build issue", target: "o/r" }, lost = new Error("GitHub POST /x → 502 "), no = new Error("GitHub POST /x → 422 bad");
const state = (s: any) => s.exec("SELECT state, ref, tries FROM effects WHERE key = ?", E.key).toArray()[0];

describe("once", () => {
  test("done once, however often it is asked for", async () => {
    const s = mem(), made: number[] = []; const go = () => once(s, E, async () => { made.push(7); return 7; }, async () => made[0] ?? null, (n) => `#${n}`);
    assert.deepEqual(await go(), { value: 7, repeated: false }); assert.deepEqual(await go(), { value: 7, repeated: true }); assert.equal(made.length, 1); assert.deepEqual({ ...state(s) }, { state: "confirmed", ref: "#7", tries: 1 });
  });
  test("the answer was lost but it happened: found at once, not sent again", async () => {
    const s = mem(), made: number[] = []; const r = await once(s, E, async () => { made.push(7); throw lost; }, async () => made[0] ?? null, String); assert.equal(r.repeated, true); assert.equal(made.length, 1); assert.equal(state(s).state, "confirmed");
  });
  test("nobody knows: it waits, and it never sends while it can't look", async () => {
    const s = mem(); let t = 1e9, sent = 0, blind = true; const go = () => once(s, E, async () => { sent++; if (sent === 1) throw lost; return 1; }, async () => { if (blind) throw new Error("down"); return null; }, String, () => t);
    await assert.rejects(go, EffectUnknown); await assert.rejects(go, EffectUnknown); t += SETTLE_MS * 9; await assert.rejects(go, EffectUnknown); assert.equal(sent, 1, "blind means wait");
    blind = false; assert.equal((await go()).repeated, false); assert.equal(sent, 2);
  });
  test("a no is a no and may be tried again; five silences need a person", async () => {
    const s = mem(); let t = 1e9; await assert.rejects(() => once(s, E, async () => { throw no; }, async () => null, String, () => t), /422/); assert.equal(state(s).state, "refused"); assert.equal((await once(s, E, async () => 1, async () => { throw new Error("not asked"); }, String, () => t)).value, 1);
    const u = mem(); let sent = 0; for (let i = 0; i < 9; i++) { t += SETTLE_MS + 1; await once(u, E, async () => { sent++; throw lost; }, async () => null, String, () => t).catch(() => {}); } assert.equal(sent, TRIES_MAX); assert.equal(unsettled(u, t + SETTLE_MS + 1).length, 1);
  });
  test("stopped between the send and the record: the next run asks first", async () => {
    const s = mem(); s.exec("INSERT INTO effects (key, kind, target, state, tries, at) VALUES (?, 'k', 't', 'submitted', 1, 0)", E.key); let sent = 0;
    assert.deepEqual(await once(s, E, async () => { sent++; return 1; }, async () => 9, String), { value: 9, repeated: true }); assert.equal(sent, 0);
  });
  test("property: whatever is lost, late or stopped, there is never a second one", async () => {
    const seed0 = Number(process.env.PROP_SEED ?? Date.now()) >>> 0;
    for (let i = 0; i < 300; i++) {
      let a = (seed0 + i) >>> 0; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let x = Math.imul(a ^ (a >>> 15), a | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
      const s = mem(), made: number[] = []; let t = 1e9, ok = 0;
      for (let step = 0; step < 14; step++) {
        t += Math.floor(rnd() * SETTLE_MS * 1.5);
        await once(s, E, async () => { const r = rnd(); if (r < 0.2) throw no; if (r < 0.35) throw lost; made.push(t); if (r < 0.7) throw lost; return made.length; },
          async () => { if (rnd() < 0.3) throw new Error("down"); return made.some((m) => t - m > rnd() * (SETTLE_MS - 1)) ? 1 : null; }, String, () => t).then(() => ok++, () => {}); // GitHub's list lags, but less than SETTLE_MS
        assert.ok(made.length <= 1, `two were made · PROP_SEED=${(seed0 + i) >>> 0}`);
      }
    }
  });
});
test("what is on record holds no words", () => {
  assert.equal(outcomeOf(no), "refused"); for (const e of [lost, new Error("fetch failed"), new Error("GitHub POST /x → 408 "), null]) assert.equal(outcomeOf(e), "unknown");
  assert.deepEqual(writeKind("POST", "/repos/o/r/issues/12/comments"), { kind: "POST issues/comments", target: "o/r#12" }); assert.deepEqual(writeKind("PUT", "/repos/o/r/contents/knowledge/private-plan.md"), { kind: "PUT file", target: "o/r" }); assert.deepEqual(writeKind("PUT", "/repos/o/r/pulls/7/merge"), { kind: "PUT pulls/merge", target: "o/r#7" });
  const s = mem(), now = 1e12; logWrite(s, "POST", "/repos/o/r/issues", "confirmed", now); logWrite(s, "POST", "/repos/o/r/issues", "unknown", now); assert.match(outboxLine(s, now + 1), /2 in a day, 0 refused, 1 with no answer\.$/); logWrite(s, "POST", "/repos/o/r/issues/5/labels", "refused", now); logWrite(s, "POST", "/repos/o/r/issues/5/labels", "refused", now); assert.match(outboxLine(s, now + 1), /2 refused, 1 with no answer\. Refused: POST issues\/labels on o\/r#5 \(2 times\)\./); assert.deepEqual(unsettled(s, now + 1e9), [], "plain writes are counted, not chased");
});
test("a card is not filed twice when GitHub's list can't be read, and gh() records every write", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>();
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any; const calls: string[] = []; let list: "down" | "ok" = "down";
  b.ghCall = async (m: string, p: string) => { calls.push(`${m} ${p.split("?")[0]}`); if (m === "GET" && p.includes("/issues?")) { if (list === "down") throw new Error("GitHub GET → 503"); return []; } return { number: 5, html_url: "u" }; };
  b.openInLane = async () => 0; b.onboarded = async () => true; b.say = async () => {}; b.harbor = async () => ({}); b.alert = async () => []; b.gardenUpdate = async () => {}; b.sprintsRecord = async () => "recorded"; b.paused = async () => null;
  const spec = { title: "Add a thing", description: "Do it well", acceptance: ["It shows the thing on the screen", "A test covers it"], evidence: ["test output"], effort: "S", lane: "engine", priority: "P1", session: "S6", source: "x", node_ids: [], reuse: "none", kind: "story" };
  db.prepare("INSERT INTO items (id, title, status, spec, space_id, root_id, url) VALUES ('i1','T','approved',?,'s','r','https://x.y')").run(JSON.stringify(spec));
  const log: string[] = []; await b.promote("i1", log).catch(() => {}); assert.ok(log.join().includes("503"), log.join()); assert.equal(calls.filter((c) => c === "POST /repos/o/r/issues").length, 0, log.join());
  list = "ok"; await b.promote("i1", log); await b.promote("i1", log); assert.equal(calls.filter((c) => c === "POST /repos/o/r/issues").length, 1, log.join());
  assert.equal((db.prepare("SELECT status FROM items").get() as any).status, "promoted"); assert.ok(db.prepare("SELECT 1 FROM effects WHERE key LIKE 'w:%' AND kind = 'POST issues'").get());
});
