// #496 (runway 68, part 1): nightly copy of the hand-overs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, recordMessages, safeFileName } from "../scripts/room-record.mjs";

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "room-rec-496-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("proof: a second run writes nothing and an edit makes a second file", () => {
  withTmp((dir) => {
    const msgs = [{ id: "1", number: 1, date: "2026-12-30", title: "Alpha", space: "team", text: "first text" }];
    const r1 = recordMessages(msgs, dir);
    assert.equal(r1.written, 1);
    const r2 = recordMessages(msgs, dir);
    assert.equal(r2.written, 0);
    assert.equal(r2.unchanged, 1);
    const edited = [{ id: "1", number: 1, date: "2026-12-30", title: "Alpha", space: "team", text: "second text" }];
    const r3 = recordMessages(edited, dir);
    assert.equal(r3.written, 1);
    const mdFiles = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
    assert.equal(mdFiles.length, 2);
    assert.ok(mdFiles.some((f) => /-v2\.md$/.test(f)));
  });
});

test("proof: one changed letter on disk is found", () => {
  withTmp((dir) => {
    const msgs = [{ id: "2", number: 2, date: "2026-12-30", title: "Check", space: "team", text: "exact body" }];
    recordMessages(msgs, dir);
    const f = readdirSync(dir).find((x) => x.endsWith(".md"));
    writeFileSync(join(dir, f), "exact bodz", "utf8");
    const c = check(dir, msgs);
    assert.equal(c.ok, false);
    assert.deepEqual(c.changed, [f]);
  });
});

test("proof: a private message or secret-bearing message is never written to a file", () => {
  withTmp((dir) => {
    const secret = "ghp_" + "abcdefghijklmnop1234567890";
    const msgs = [
      { id: "p1", date: "2026-12-30", title: "Private", space: "ops", private: true, text: "secret note" },
      { id: "d1", date: "2026-12-30", title: "DM", space: "dm-1", dm: true, text: "hi" },
      { id: "s1", date: "2026-12-30", title: "Keyed", space: "team", text: `token ${secret}` },
    ];
    const r = recordMessages(msgs, dir);
    assert.equal(r.written, 0);
    assert.equal(r.skippedPrivate, 1);
    assert.equal(r.skippedDm, 1);
    assert.equal(r.withheld, 1);
    assert.equal(readdirSync(dir).filter((f) => f.endsWith(".md")).length, 0);
    const indexRaw = readFileSync(join(dir, "index.json"), "utf8");
    assert.equal(indexRaw.includes(secret), false);
    assert.match(indexRaw, /github-token/);
  });
});

test("proof: a title with slashes and two dots stays in the folder", () => {
  const name = safeFileName("2026-12-30", 5, "../../etc/passwd");
  assert.equal(name.includes(".."), false);
  assert.equal(name.includes("/"), false);
  assert.equal(name.includes("\\"), false);
});

test("proof: a missing file makes the counts differ", () => {
  withTmp((dir) => {
    const msgs = [{ id: "m1", number: 1, date: "2026-12-30", title: "One", space: "team", text: "hello" }];
    recordMessages(msgs, dir);
    const f = readdirSync(dir).find((x) => x.endsWith(".md"));
    unlinkSync(join(dir, f));
    const c = check(dir, msgs);
    assert.equal(c.ok, false);
    assert.equal(c.counts.missing, 1);
    assert.notEqual(c.counts.matching, c.counts.expected);
  });
});

test("states: nothing found, could not read, not on record", () => {
  withTmp((dir) => {
    assert.equal(recordMessages([], dir).status, "nothing found");
    assert.equal(recordMessages(null, dir).status, "could not read");
    assert.equal(check(join(dir, "nope"), []).status, "not on record");
  });
});
