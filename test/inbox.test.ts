// T08 · one inbox (src/inbox.ts) on real SQLite (node:sqlite).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { claim, complete, drain, enqueue, ensureInbox, openCount, LEASE_MS, MAX_ATTEMPTS, RETRY_MS, type InboxSql } from "../src/inbox.ts";

const mk = (): InboxSql => {
  const db = new DatabaseSync(":memory:");
  // Like ctx.storage.sql: runs at once, rows read later.
  return { exec: (q, ...b) => { const rows = db.prepare(q).all(...(b as any[])) as Record<string, unknown>[]; return { toArray: () => rows }; } };
};
const fresh = () => { const sql = mk(); ensureInbox(sql); return sql; };

test("a repeated webhook adds nothing", () => {
  const sql = fresh();
  assert.equal(enqueue(sql, "train", "train:o/r#1", { a: 1 }), true);
  assert.equal(enqueue(sql, "train", "train:o/r#1", { a: 2 }), false);
  assert.equal(enqueue(sql, "mention", "train:o/r#1", {}), true); // same key, other kind
  assert.equal(openCount(sql, "train").open, 1);
});

test("one worker claims a row; a second finds nothing", () => {
  const sql = fresh();
  enqueue(sql, "train", "k", {}, 0);
  assert.ok(claim(sql, "train", "w1", 10));
  assert.equal(claim(sql, "train", "w2", 20), null);
});

test("a claim frees itself after its time limit, and the old worker can't finish it", () => {
  const sql = fresh();
  enqueue(sql, "train", "k", {}, 0);
  const a = claim(sql, "train", "w1", 0)!;
  assert.equal(claim(sql, "train", "w2", LEASE_MS - 1), null);
  const b = claim(sql, "train", "w2", LEASE_MS)!;
  assert.equal(b.id, a.id);
  assert.equal(b.attempts, 2);
  assert.equal(complete(sql, a.id, "w1"), false);
  assert.equal(complete(sql, b.id, "w2"), true);
  assert.equal(claim(sql, "train", "w3", LEASE_MS * 10), null);
  assert.equal(enqueue(sql, "train", "k", {}), false); // done rows still block repeats
});

test("stop the worker mid-task: the next one finishes it once", async () => {
  const sql = fresh();
  enqueue(sql, "train", "k", { n: 1 }, 0);
  const effects: string[] = [];
  // worker 1 claims, starts the task, then dies (never completes)
  const dead = claim(sql, "train", "w1", 0)!;
  effects.push("w1 started " + dead.key);
  // before the lease runs out nobody else touches it
  assert.equal(await drain(sql, "train", "w2", async () => { effects.push("early"); }, () => 1000), 0);
  // after it, the next worker finishes it; a third run does nothing
  assert.equal(await drain(sql, "train", "w2", async (r) => { effects.push("w2 finished " + r.key); }, () => LEASE_MS + 1), 1);
  assert.equal(await drain(sql, "train", "w3", async () => { effects.push("again"); }, () => LEASE_MS * 5), 0);
  assert.deepEqual(effects, ["w1 started k", "w2 finished k"]);
});

test("a failing task waits longer each time, then gives up once, out loud, and can be sent again", async () => {
  const sql = fresh();
  enqueue(sql, "train", "k", {}, 0);
  let t = 0, runs = 0;
  const gone: string[] = [];
  const go = () => drain(sql, "train", "w", async () => { runs++; throw new Error("boom"); }, () => t, async (r, why) => { gone.push(`${r.key}: ${why}`); });
  await go();
  assert.equal(runs, 1, "one try per pass, not all of them at once");
  t = RETRY_MS - 1; await go();
  assert.equal(runs, 1, "not before the wait is over");
  for (let i = 0; i < 20; i++) { t = openCount(sql, "train", t).nextAt ?? t; await go(); }
  assert.equal(runs, MAX_ATTEMPTS);
  assert.ok(t >= 15 * 60_000, "rides out a deploy");
  assert.deepEqual(gone, ["k: Error: boom"]);
  assert.equal(openCount(sql, "train").open, 0);
  assert.equal(enqueue(sql, "train", "k", {}, t), true, "a given-up event can be sent again");
  assert.equal(await drain(sql, "train", "w", async () => {}, () => t), 1);
});

test("a worker that crashes on every try is given up on, out loud", async () => {
  const sql = fresh();
  enqueue(sql, "train", "k", {}, 0);
  let t = 0;
  for (let i = 0; i < MAX_ATTEMPTS; i++) { assert.ok(claim(sql, "train", "w", t)); t += LEASE_MS; }
  const gone: string[] = [];
  await drain(sql, "train", "w", async () => {}, () => t, async (r) => { gone.push(r.key); });
  assert.deepEqual(gone, ["k"]);
});

test("one failing task does not hold up the next", async () => {
  const sql = fresh();
  enqueue(sql, "train", "bad", {}, 0);
  enqueue(sql, "train", "good", {}, 0);
  assert.equal(await drain(sql, "train", "w", async (r) => { if (r.key === "bad") throw new Error("x"); }, () => 1), 1);
});
