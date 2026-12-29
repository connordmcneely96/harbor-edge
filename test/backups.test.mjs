import { test } from "node:test";
import assert from "node:assert/strict";
import { filterBackups, summary } from "../harbor-app/backups.js";

const B = [
  { backupId: "d1-001", timestamp: 1000, status: "success", details: "Time Travel restore matched row counts" },
  { backupId: "r2-002", timestamp: 3000, status: "failure", details: "R2 version missing" },
  { backupId: "d1-003", timestamp: 2000, status: "success", details: "ok" },
];
test("newest first, no filter shows all", () => assert.deepEqual(filterBackups(B, "").map((b) => b.backupId), ["r2-002", "d1-003", "d1-001"]));
test("status filter", () => assert.deepEqual(filterBackups(B, "failure").map((b) => b.backupId), ["r2-002"]));
test("search id and details, case-insensitive", () => {
  assert.deepEqual(filterBackups(B, "D1-0").length, 2);
  assert.deepEqual(filterBackups(B, "time travel").map((b) => b.backupId), ["d1-001"]);
});
test("bad input is safe", () => { assert.deepEqual(filterBackups(null, "x"), []); assert.deepEqual(filterBackups([null, {}], ""), []); });
test("summary words", () => {
  assert.equal(summary(B, filterBackups(B, "failure")), "1 of 3 drills shown. 1 failed.");
  assert.equal(summary([], []), "No backup drills recorded yet.");
});
