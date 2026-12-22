// T08 · one inbox (src/inbox.ts) on real SQLite (node:sqlite).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { claim, complete, drain, enqueue, ensureInbox, openCount, LEASE_MS, MAX_ATTEMPTS, type InboxSql } from "../src/inbox.ts";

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

test("a failing task is freed, and gives up after MAX_ATTEMPTS", async () => {
  const sql = fresh();
  enqueue(sql, "train", "k", {}, 0);
  for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await drain(sql, "train", "w", async () => { throw new Error("boom"); }, () => i);
  assert.equal(claim(sql, "train", "w", 1e9), null);
  assert.equal(openCount(sql, "train").open, 0);
});
