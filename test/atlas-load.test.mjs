// #495 (runway 56, part 1): check and prepare the Atlas for loading.
// Uses made-up rows only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeLink, parseCsv, prepareAtlas } from "../scripts/atlas-load.mjs";

const row = (id, title, link, section, phase, held = "no", careList = "no") => ({
  id, title, link, section, phase, held, careList,
});

test("proof: a held link never reaches a load file, even if another row is not held", () => {
  const rows = [
    row("a1", "Held row", "https://example.test/item?utm_source=x", "Core", "1", "yes"),
    row("a2", "Copy row", "https://example.test/item", "Core", "1"),
    row("a3", "Clean row", "https://example.test/ok", "Core", "1"),
  ];
  const res = prepareAtlas(rows);
  assert.equal(res.ok, true);
  assert.equal(res.report.written, 1);
  assert.equal(res.report.excludedHeld, 2);
  assert.equal(res.chunks[0][0].id, "a3");
});

test("proof: two forms of one link are one row and both ids are named", () => {
  const rows = [
    row("y1", "Talk", "https://youtu.be/abc123", "Video", "1"),
    row("y2", "Talk copy", "https://m.youtube.com/watch?v=abc123&feature=share", "Video", "1"),
    row("x1", "Post", "https://twitter.com/user/status/99?s=20", "Social", "2"),
  ];
  const res = prepareAtlas(rows);
  assert.equal(res.ok, true);
  assert.equal(res.report.written, 2);
  assert.equal(res.report.duplicate, 1);
  assert.equal(res.report.duplicates[0].keptId, "y1");
  assert.equal(res.report.duplicates[0].droppedId, "y2");
  assert.equal(normalizeLink(rows[2].link), "https://x.com/user/status/99");
});

test("proof: a quoted comma and a line break in a title survive", () => {
  const csv = 'id,title,link,section,phase,held,careList\n1,"Hello, ""World""\nLine 2",https://example.test/1,Core,1,no,no\n';
  const parsed = parseCsv(csv);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1][1], 'Hello, "World"\nLine 2');
});

test("proof: bad section is left out and counts add up", () => {
  const rows = [
    row("1", "Ok", "https://example.test/1", "Core", "1"),
    row("2", "Bad sec", "https://example.test/2", "???", "1"),
    row("3", "Care", "https://example.test/3", "Core", "1", "no", "yes"),
  ];
  const res = prepareAtlas(rows);
  const r = res.report;
  assert.equal(res.ok, true);
  assert.equal(r.written + r.excludedHeld + r.excludedCareList + r.duplicate + r.unreadable + r.badSection, r.input);
  assert.equal(r.badSection, 1);
  assert.equal(r.excludedCareList, 1);
});

test("proof: an empty file is an error, not 0 loaded", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-495-"));
  try {
    const emptyCsv = join(dir, "empty.csv");
    writeFileSync(emptyCsv, " \n", "utf8");
    const res = spawnSync(process.execPath, ["scripts/atlas-load.mjs", emptyCsv, "--out", join(dir, "out")], {
      encoding: "utf8",
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /empty/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review: nothing written is a failure, and an earlier run's load files are cleared", async () => {
  const { mkdtempSync, writeFileSync: put, readdirSync: ls, readFileSync: get } = await import("node:fs"), { tmpdir: tmp } = await import("node:os"), { join: j } = await import("node:path"), { spawnSync } = await import("node:child_process");
  const dir = mkdtempSync(j(tmp(), "atlas-")), out = j(dir, "out"), run = (csv) => { put(j(dir, "a.csv"), csv); return spawnSync(process.execPath, ["scripts/atlas-load.mjs", j(dir, "a.csv"), "--out", out], { encoding: "utf8" }).status; };
  const head = "id,title,link,section,phase,held,careList\n", many = Array.from({ length: 101 }, (_, i) => `A${i},T,https://e.test/${i},Tools,S7,no,no`).join("\n");
  assert.equal(run(head + many), 0); assert.equal(ls(out).filter((f) => f.startsWith("chunk-")).length, 2);
  assert.equal(run(head + "A1,T,https://e.test/1,Tools,S7,no,no\nA2,T,https://e.test/100,Tools,S7,yes,no"), 0);
  assert.equal(ls(out).filter((f) => f.startsWith("chunk-")).length, 1); assert.doesNotMatch(get(j(out, "chunk-001.json"), "utf8"), /e\.test\/100/);
  assert.equal(run("id,title,link,section,phase\nA1,T,https://e.test/1,Tools,S7"), 1);
});
