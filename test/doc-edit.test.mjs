// #427 (runway 194, part 1): change a document with a receipt and a way back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, propose, undo } from "../scripts/doc-edit.mjs";

function withDirs(fn) {
  const root = mkdtempSync(join(tmpdir(), "doc-edit-427-"));
  const allowed = join(root, "allowed");
  const outside = join(root, "outside");
  try {
    mkdirSync(allowed);
    mkdirSync(outside);
    fn({ root, allowed, outside });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("proof: a file changed after the proposal is not touched", () => {
  withDirs(({ allowed }) => {
    const file = join(allowed, "note.md");
    writeFileSync(file, "Hello world\n", "utf8");
    const p = propose(file, [{ old: "world", new: "Harbor" }], { allow: [allowed], now: "2026-12-30T12:00:00Z" });
    assert.equal(p.ok, true);
    writeFileSync(file, "Changed by someone else\n", "utf8");
    const a = apply(p.proposal, { allow: [allowed] });
    assert.equal(a.ok, false);
    assert.equal(readFileSync(file, "utf8"), "Changed by someone else\n");
  });
});

test("proof: text found twice is refused", () => {
  withDirs(({ allowed }) => {
    const file = join(allowed, "dup.md");
    writeFileSync(file, "repeat repeat\n", "utf8");
    const p = propose(file, [{ old: "repeat", new: "once" }], { allow: [allowed] });
    assert.equal(p.ok, false);
    assert.match(p.reason, /2 times/);
  });
});

test("proof: undo after a later edit is refused; clean undo restores original", () => {
  withDirs(({ allowed }) => {
    const file = join(allowed, "doc.md");
    writeFileSync(file, "Line one\n", "utf8");
    const p = propose(file, [{ old: "one", new: "two" }], { allow: [allowed] });
    const a = apply(p.proposal, { allow: [allowed] });
    assert.equal(a.ok, true);
    assert.equal(readFileSync(file, "utf8"), "Line two\n");
    const okUndo = undo(a.receipt, { allow: [allowed] });
    assert.equal(okUndo.ok, true);
    assert.equal(readFileSync(file, "utf8"), "Line one\n");

    const p2 = propose(file, [{ old: "one", new: "three" }], { allow: [allowed] });
    const a2 = apply(p2.proposal, { allow: [allowed] });
    writeFileSync(file, "Later edit\n", "utf8");
    const badUndo = undo(a2.receipt, { allow: [allowed] });
    assert.equal(badUndo.ok, false);
    assert.equal(readFileSync(file, "utf8"), "Later edit\n");
  });
});

test("proof: symlink outside folder, .., and hidden files are refused", () => {
  withDirs(({ allowed, outside }) => {
    const target = join(outside, "secret.md");
    writeFileSync(target, "outside text\n", "utf8");
    const link = join(allowed, "escape.md");
    symlinkSync(target, link);
    const edit = [{ old: "outside", new: "x" }];
    assert.equal(propose(link, edit, { allow: [allowed] }).ok, false);
    assert.equal(propose(join(allowed, "..", "outside", "secret.md"), edit, { allow: [allowed] }).ok, false);
    const hidden = join(allowed, ".hidden.md");
    writeFileSync(hidden, "hidden\n", "utf8");
    assert.equal(propose(hidden, [{ old: "hidden", new: "x" }], { allow: [allowed] }).ok, false);
  });
});

test("proof: a stop between copy and write leaves the file untouched", () => {
  withDirs(({ allowed }) => {
    const file = join(allowed, "stop.md");
    writeFileSync(file, "Original text\n", "utf8");
    const p = propose(file, [{ old: "Original", new: "Edited" }], { allow: [allowed] });
    assert.throws(() => {
      apply(p.proposal, {
        allow: [allowed],
        beforeWrite: () => {
          throw new Error("simulated crash");
        },
      });
    }, /simulated crash/);
    assert.equal(readFileSync(file, "utf8"), "Original text\n");
  });
});

test("break cases: empty input and missing file", () => {
  assert.equal(propose("", [], { allow: [] }).status, "could not read");
  withDirs(({ allowed }) => {
    assert.equal(
      propose(join(allowed, "missing.md"), [{ old: "a", new: "b" }], { allow: [allowed] }).status,
      "nothing found",
    );
  });
});

test("review: a file that is not plain text is refused, a script stays runnable, overlapping text is twice", async () => {
  const { chmodSync, statSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "doc-edit-r-"));
  try {
    const bin = join(dir, "a.md"), sh = join(dir, "run.sh"), dup = join(dir, "b.md");
    writeFileSync(bin, Buffer.from([0x68, 0x69, 0xff, 0xfe]));
    assert.equal(propose(bin, [{ old: "hi", new: "yo" }], { allow: [dir] }).status, "could not read");
    writeFileSync(sh, "echo hi\n"); chmodSync(sh, 0o755);
    const done = apply(propose(sh, [{ old: "hi", new: "yo" }], { allow: [dir] }).proposal, { allow: [dir] });
    assert.deepEqual([done.ok, statSync(sh).mode & 0o777], [true, 0o755]);
    writeFileSync(dup, "aaa");
    assert.equal(propose(dup, [{ old: "aa", new: "b" }], { allow: [dir] }).ok, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
