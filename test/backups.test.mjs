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

// Runway 40: the monthly copy, tested by restoring it.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { backupLine, isLate, LATE_MS } from "../src/backups.ts";
import { IntakeBrain } from "../src/intake.ts";
const T0 = Date.parse("2027-01-02T09:30:00Z"), row = (status, timestamp, n = 1) => ({ backupId: `Backup ${n}`, status, timestamp, details: "" });
test("the status line says when the last tested copy was made, and never calls a failed run a backup", () => {
  assert.match(backupLine([], T0), /none yet/);
  assert.equal(backupLine([row("success", T0)], T0 + 5), "Backups: last tested copy 2027-01-02.");
  assert.match(backupLine([row("failure", T0 + 1), row("success", T0 - 3 * 86400000)], T0 + 2), /2026-12-30 \(3 days ago\)\. 🔴 The newest run did not finish/);
  assert.match(backupLine([row("failure", T0)], T0), /no tested copy yet/);
  assert.equal(isLate([], T0), false); assert.equal(isLate([row("success", T0)], T0 + LATE_MS), false); assert.equal(isLate([row("success", T0)], T0 + LATE_MS + 1), true);
  assert.equal(isLate([row("failure", T0 + LATE_MS), row("success", T0)], T0 + LATE_MS + 1), true, "a failed run doesn't reset the clock");
});
test("a finished run is kept once and told; late is told once per gap", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map(), told = [];
  const sql = { exec: (q, ...a) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...a) }; st.run(...a); return { toArray: () => [] }; } };
  const b = new IntakeBrain({ blockConcurrencyWhile: (fn) => fn(), storage: { sql, get: async (k) => kv.get(k), put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } }, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" });
  b.alert = async (a) => { told.push(a.title); return []; }; b.stallSweep = async () => {}; b.gh = async () => [];
  const end = (conclusion, run_number) => b.onGitHub("workflow_run", "", { action: "completed", repository: { full_name: "o/r" }, workflow_run: { name: "Back up Harbor", conclusion, run_number, html_url: "u" } });
  await end("failure", 1); await end("success", 1); await end("success", 2); await end("skipped", 3);
  assert.deepEqual(kv.get("backups").map((x) => [x.backupId, x.status]), [["Backup 2", "success"], ["Backup 1", "success"]]);
  assert.deepEqual(told, ["Harbor's backup did not finish", "Harbor is backed up", "Harbor is backed up"]);
  const later = Date.now() + LATE_MS + 1000; await b.backupLate(); await b.backupLate(later); await b.backupLate(later);
  assert.equal(told.filter((t) => /No tested backup/.test(t)).length, 1);
});
// enforces: r-a649c2e9 (AGENTS.md: "Never upload a copy as an artifact.")
test("the workflow keeps the copy private: no artifact, and only the store step holds the bucket's keys", () => {
  const y = readFileSync(new URL("../.github/workflows/backup.yml", import.meta.url), "utf8"), sh = readFileSync(new URL("../scripts/backup.sh", import.meta.url), "utf8");
  assert.doesNotMatch(y, /upload-artifact|actions\/cache|pull_request/); assert.match(y, /^name: Back up Harbor$/m); assert.match(y, /contents: read/);
  assert.equal(y.match(/secrets\.NEON_DIRECT_URL/g).length, 1); assert.equal(y.match(/secrets\.BLOBS_S3_SECRET_ACCESS_KEY/g).length, 1); assert.ok(y.indexOf("backup.sh drill") < y.indexOf("backup.sh store"), "tested before it is stored");
  assert.doesNotMatch(sh, /set -x|echo.*_URL/);
});
test("the store step speaks the AWS tool's own grammar, reads the copy back, and keeps the newest twelve", () => {
  // 30 Dec, the first live run: the copy was stored and read back, then `ls` refused --only-show-errors. This stand-in answers the same way.
  const dir = mkdtempSync(join(tmpdir(), "aws-")), bin = join(dir, "bin"), box = join(dir, "box"); mkdirSync(bin); mkdirSync(box);
  writeFileSync(join(bin, "aws"), `#!/usr/bin/env bash
set -eu
q=0; while [ "$1" != s3 ]; do case "$1" in --endpoint-url) shift 2 ;; --only-show-errors) q=1; shift ;; *) echo "Unknown options: $1" >&2; exit 252 ;; esac; done
shift; cmd="$1"; shift; a=()
for x in "$@"; do case "$x" in --only-show-errors) q=1 ;; --*) echo "Unknown options: $x" >&2; exit 252 ;; *) a+=("$x") ;; esac; done
p() { case "$1" in s3://b/backups/harbor/*) echo "${box}/\${1##*/}" ;; *) echo "$1" ;; esac; }
case "$cmd" in
  cp) cp "$(p "\${a[0]}")" "$(p "\${a[1]}")" ;;
  rm) rm "$(p "\${a[0]}")" ;;
  ls) [ $q = 0 ] || { echo "Unknown options: --only-show-errors" >&2; exit 252; }; for f in ${box}/*; do echo "2026-12-30 09:00:00 5 \${f##*/}"; done ;;
esac
`, { mode: 0o755 });
  const f = join(dir, "h.dump"); writeFileSync(f, "copy"); writeFileSync(join(box, "someone-elses.txt"), "x");
  for (let i = 1; i <= 14; i++) execFileSync("bash", [fileURLToPath(new URL("../scripts/backup.sh", import.meta.url)), "store", f, `harbor-2026-12-${String(i).padStart(2, "0")}-${i}.dump`], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, S3_BUCKET: "b", S3_ENDPOINT: "http://x" }, stdio: "pipe" });
  const left = readdirSync(box).sort(); assert.equal(left.length, 13); assert.ok(left.includes("someone-elses.txt")); assert.equal(left[0], "harbor-2026-12-03-3.dump");
});
