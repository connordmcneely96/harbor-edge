// Before/after picture comparison tests (runway 307, part 1, issue #335).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePage, MAX_PAIRS, compareFolders, decodePng, encodePng } from "../scripts/look-compare.mjs";

function solidPng(width, height, color = [20, 20, 20, 255], rect = null) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c = color;
      if (rect && x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) c = rect.color;
      const idx = (y * width + x) * 4;
      data[idx] = c[0];
      data[idx + 1] = c[1];
      data[idx + 2] = c[2];
      data[idx + 3] = c[3];
    }
  }
  return encodePng(width, height, data);
}

function makeTemp(prefix = "lc-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanup(...dirs) {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

test("proof: the same folder twice gives no change", () => {
  const dir = makeTemp();
  const out = makeTemp("lc-out-");
  try {
    writeFileSync(join(dir, "bridge.png"), solidPng(20, 20));
    const res = compareFolders(dir, dir, out);
    assert.equal(res.totalChanged, 0);
    assert.deepEqual(res.changes, []);
  } finally {
    cleanup(dir, out);
  }
});

test("proof: one moved button gives one pair and the right area", () => {
  const before = makeTemp("lc-b-");
  const after = makeTemp("lc-a-");
  const out = makeTemp("lc-out-");
  try {
    writeFileSync(join(before, "bridge.png"), solidPng(40, 40, [0, 0, 0, 255], { x: 2, y: 2, w: 6, h: 4, color: [255, 0, 0, 255] }));
    writeFileSync(join(after, "bridge.png"), solidPng(40, 40, [0, 0, 0, 255], { x: 10, y: 2, w: 6, h: 4, color: [255, 0, 0, 255] }));
    const res = compareFolders(before, after, out);
    assert.equal(res.changes.length, 1);
    assert.equal(res.changes[0].status, "changed");
    assert.deepEqual(res.changes[0].area, { x: 2, y: 2, width: 14, height: 4 });
    const pairPath = join(out, res.changes[0].pair);
    assert.equal(existsSync(pairPath), true);
    const decoded = decodePng(readFileSync(pairPath));
    assert.ok(decoded.width > 80);
  } finally {
    cleanup(before, after, out);
  }
});

test("proof: a new screen is 'new' and a broken picture is 'could not compare'", () => {
  const before = makeTemp("lc-b-");
  const after = makeTemp("lc-a-");
  const out = makeTemp("lc-out-");
  try {
    writeFileSync(join(after, "new-screen.png"), solidPng(16, 16));
    writeFileSync(join(before, "broken.png"), Buffer.from("not a png"));
    writeFileSync(join(after, "broken.png"), solidPng(16, 16));
    const res = compareFolders(before, after, out);
    assert.equal(res.changes.find((c) => c.screen === "new-screen").status, "new");
    assert.equal(res.changes.find((c) => c.screen === "broken").status, "could not compare");
  } finally {
    cleanup(before, after, out);
  }
});

test("proof: thirteen changes give twelve and '1 more'", () => {
  const before = makeTemp("lc-b-");
  const after = makeTemp("lc-a-");
  const out = makeTemp("lc-out-");
  try {
    for (let i = 0; i < 13; i++) {
      const name = `s${String(i).padStart(2, "0")}.png`;
      writeFileSync(join(before, name), solidPng(10, 10, [0, 0, 0, 255]));
      writeFileSync(join(after, name), solidPng(10, 10, [200, 200, 200, 255]));
    }
    const res = compareFolders(before, after, out);
    assert.equal(res.changes.length, MAX_PAIRS);
    assert.equal(res.leftOut, 1);
    assert.equal(res.leftOutText, "1 more");
  } finally {
    cleanup(before, after, out);
  }
});

test("different picture sizes count as a change and small smoothing is absorbed", () => {
  const before = makeTemp("lc-b-");
  const after = makeTemp("lc-a-");
  const out = makeTemp("lc-out-");
  try {
    writeFileSync(join(before, "resized.png"), solidPng(10, 10));
    writeFileSync(join(after, "resized.png"), solidPng(12, 10));
    writeFileSync(join(before, "smooth.png"), solidPng(10, 10, [100, 100, 100, 255]));
    writeFileSync(join(after, "smooth.png"), solidPng(10, 10, [105, 102, 104, 255]));
    const res = compareFolders(before, after, out);
    assert.equal(res.changes.length, 1);
    assert.equal(res.changes[0].screen, "resized");
    assert.equal(res.changes[0].sizeChanged, true);
  } finally {
    cleanup(before, after, out);
  }
});

test("review: a missing or empty folder is an error, never no change; new screens don't use up the pairs", () => {
  const dir = mkdtempSync(join(tmpdir(), "cmp-"));
  try {
    const [a, b, empty] = ["a", "b", "empty"].map((n) => { const d = join(dir, n); mkdirSync(d); return d; });
    assert.throws(() => compareFolders(join(dir, "none"), a, null), /no such folder/);
    assert.throws(() => compareFolders(empty, empty, null), /nothing was compared/);
    const img = (v) => encodePng(20, 20, Buffer.alloc(1600, v));
    for (let i = 0; i < 12; i++) { writeFileSync(join(a, `s${i}.png`), img(10)); writeFileSync(join(b, `s${i}.png`), img(200)); }
    writeFileSync(join(b, "fresh.png"), img(1));
    const r = compareFolders(a, b, null);
    assert.equal(r.leftOut, 0);
    assert.equal(r.changes.filter((c) => c.pair).length, 12);
    assert.equal(r.changes.filter((c) => c.status === "new").length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the page for a person: same, different, tiny and not compared are four different answers (runway 307, part 2)", () => {
  const sum = (changes, o = {}) => ({ totalChanged: changes.length, leftOut: 0, leftOutText: "", changes, ...o });
  assert.match(comparePage(sum([])), /looks the same as before/);
  assert.match(comparePage(null), /Could not compare/);
  assert.doesNotMatch(comparePage(null), /the same/);
  const both = comparePage(sum([{ screen: "bridge-390", status: "changed", share: 0.25 }, { screen: "chat-390", status: "changed", share: 0.0001, small: true }, { screen: "new-390", status: "new", share: 1 }]));
  assert.match(both, /\| bridge-390 \| Looks different \| 25\.0% \|/);
  assert.match(both, /\| new-390 \| New screen \| - \|/);
  assert.match(both, /Tiny differences, often only a clock: chat-390\./);
  assert.doesNotMatch(both, /\| chat-390/);
  assert.match(comparePage(sum([{ screen: "a", status: "changed", share: 0.0001, small: true }])), /No screen looks clearly different/);
  assert.match(comparePage(sum([{ screen: "a", status: "changed", share: 0.5 }], { leftOut: 2, leftOutText: "2 more" })), /2 more changed and have no picture/);
});
