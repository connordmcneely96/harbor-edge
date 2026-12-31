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

// ── runway 56, part 2: sending chunks to Harbor's one Atlas route. Made-up rows; the door is the real one, over SQLite. ──
import { DatabaseSync } from "node:sqlite";
import { sendChunks } from "../scripts/atlas-load.mjs";
import { atlasRoute } from "../src/atlas-store.ts";

function door(key = "k-made-up") {
  const db = new DatabaseSync(":memory:"), seen = [];
  const sql = { exec(q, ...b) { const st = db.prepare(q); if (/^\s*SELECT\b/i.test(q)) { const rows = st.all(...b); return { toArray: () => rows }; } st.run(...b); return { toArray: () => [] }; } };
  const fetchImpl = async (url, init) => { seen.push(JSON.parse(init.body)); return atlasRoute(new Request(url, init), key, sql); };
  return { db, seen, fetchImpl, table: () => db.prepare("SELECT id, title, licence FROM atlas_rows ORDER BY id").all() };
}
const URL_ = "https://harbor.example/_intake/atlas";
const many = (n) => Array.from({ length: n }, (_, i) => row(`A${String(i).padStart(3, "0")}`, `T ${i}`, `https://e.test/${i}`, "Tools", "S7"));
const withLicence = (rows) => rows.map((r) => ({ ...r, licence: "MIT" }));

test("proof: the chunk rows carry the licence word and a held row is never sent", () => {
  const res = prepareAtlas(withLicence([...many(3), row("H1", "Held", "https://e.test/held", "Tools", "S7", "yes")]));
  assert.equal(res.chunks[0][0].licence, "MIT");
  assert.equal(res.chunks[0][0].held, false);
  assert.ok(!JSON.stringify(res.chunks).includes("e.test/held"));
  assert.deepEqual(res.withdraw, ["https://e.test/held"]);
});

test("proof: a stop halfway and a second run end with the same table", async () => {
  const { chunks, withdraw } = prepareAtlas(withLicence(many(250)));
  const clean = door();
  assert.equal((await sendChunks(chunks, withdraw, { url: URL_, key: "k-made-up", fetchImpl: clean.fetchImpl })).ok, true);
  const half = door();
  let n = 0;
  const flaky = async (u, i) => { if (++n === 2) throw new Error("connection lost"); return half.fetchImpl(u, i); };
  const first = await sendChunks(chunks, withdraw, { url: URL_, key: "k-made-up", fetchImpl: flaky });
  assert.equal(first.ok, false);
  assert.match(first.failed, /chunk 2 of 3: no answer \(not on record\)/);
  assert.equal(half.table().length, 100);
  const second = await sendChunks(chunks, withdraw, { url: URL_, key: "k-made-up", fetchImpl: half.fetchImpl });
  assert.equal(second.ok, true);
  assert.deepEqual(half.table(), clean.table());
  assert.equal(second.door.same, 100);
  assert.equal(second.door.taken, 150);
  const d = second.door;
  assert.equal(d.taken + d.refused + d.unreadable + d.same, d.received);
});

test("proof: a wrong key is 401 and nothing is stored; no key, no call", async () => {
  const d = door();
  const { chunks } = prepareAtlas(withLicence(many(5)));
  const r = await sendChunks(chunks, [], { url: URL_, key: "wrong", fetchImpl: d.fetchImpl });
  assert.equal(r.ok, false); assert.match(r.failed, /401/);
  assert.equal(d.db.prepare("SELECT name FROM sqlite_master WHERE name = 'atlas_rows'").all().length, 0);
  let called = 0;
  const none = await sendChunks(chunks, [], { url: URL_, key: "", fetchImpl: async () => { called++; return new Response(); } });
  assert.equal(none.ok, false); assert.equal(called, 0);
});

test("the address must be https and carry no key; the key is never in the result", async () => {
  const { chunks } = prepareAtlas(withLicence(many(2)));
  let called = 0;
  const f = async () => { called++; return new Response("{}"); };
  for (const url of ["http://harbor.example/_intake/atlas", "https://harbor.example/_intake/atlas?key=k", "https://u:p@harbor.example/x", "not a url"]) {
    const r = await sendChunks(chunks, [], { url, key: "k-secret-value", fetchImpl: f });
    assert.equal(r.ok, false); assert.doesNotMatch(JSON.stringify(r), /k-secret-value/);
  }
  assert.equal(called, 0);
});

test("a changed row is replaced on the second run and counted; a held link is withdrawn", async () => {
  const d = door();
  const a = prepareAtlas(withLicence(many(3)));
  await sendChunks(a.chunks, a.withdraw, { url: URL_, key: "k-made-up", fetchImpl: d.fetchImpl });
  const rows = withLicence(many(3)); rows[0].title = "Renamed"; rows[1].held = "yes";
  const b = prepareAtlas(rows);
  const r = await sendChunks(b.chunks, b.withdraw, { url: URL_, key: "k-made-up", fetchImpl: d.fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.door.replaced, 1); assert.equal(r.door.withdrawn, 1);
  assert.deepEqual(d.table().map((x) => x.title), ["Renamed", "T 2"]);
});
