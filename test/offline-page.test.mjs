import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compare, page } from "../scripts/offline-page.mjs";

const DAY = 86_400_000;
const NOW = Date.parse("2026-02-01T12:00:00Z");
const AT = new Date(NOW - 2 * DAY).toISOString();
const make = (o = {}) => ({
  action: "open a waiting card",
  expected: "the card opens",
  actual: "the card opened",
  triedAt: AT,
  passed: true,
  waits: false,
  ...o,
});
const five = () => [
  make(),
  make({ action: "read an idea", actual: "the idea opened" }),
  make({ action: "send a message", expected: "the message waits", actual: "the message waited", waits: true }),
  make({ action: "open settings", expected: "settings open", actual: "nothing happened", passed: false }),
  make({ action: "vote on a card", actual: "the vote was kept" }),
];
const section = (text, title) => {
  const after = text.split(`## ${title}\n`)[1] ?? "";
  return after.split("\n## ")[0].trim();
};
const tmp = (t) => {
  const d = mkdtempSync(join(tmpdir(), "offline-page-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const run = (args) => spawnSync(process.execPath, ["scripts/offline-page.mjs", ...args], { encoding: "utf8" });

test("proof: five results, one failed: said at the top and not under Works", () => {
  const text = page(five(), NOW);
  assert.ok(text.indexOf("did not work") < text.indexOf("## Works"));
  const works = section(text, "Works");
  assert.match(works, /open a waiting card/);
  assert.doesNotMatch(works, /open settings/);
  assert.match(section(text, "Does not work"), /open settings: nothing happened \(expected: settings open; tried 2026-01-30\)/);
  assert.match(section(text, "Waits until the signal is back"), /send a message/);
  assert.match(section(text, "Not tested"), /None\./);
});

test("only tried and passed works; untried, stale and failed each have their own place", () => {
  const at30 = new Date(NOW - 30 * DAY).toISOString();
  const at31 = new Date(NOW - 31 * DAY).toISOString();
  const list = [
    make({ action: "exact limit", triedAt: at30 }),
    make({ action: "old exact limit", triedAt: at31 }),
    make({ action: "never tried", actual: null, triedAt: null, passed: null }),
    make({ action: "old failure", triedAt: at31, passed: false, actual: "broke" }),
    make({ action: "wait failed", waits: true, passed: false, expected: "waits", actual: "sent early" }),
  ];
  const text = page(list, NOW);
  assert.match(section(text, "Works"), /exact limit/);
  assert.doesNotMatch(section(text, "Works"), /old exact limit|never tried|old failure/);
  assert.match(section(text, "Not tested lately"), /old exact limit: last tried 2026-01-01/);
  assert.doesNotMatch(section(text, "Not tested lately"), /old failure/);
  assert.match(section(text, "Not tested"), /never tried: never tried/);
  assert.match(section(text, "Does not work"), /wait failed/);
  assert.match(section(text, "Does not work"), /old failure: broke/); // still a failure until it is tried again
});

test("empty input says Nothing was tested, and no banned claims appear", () => {
  const empty = page([], NOW);
  assert.match(empty, /Nothing was tested/);
  assert.ok(empty.trim().length > 0);
  const text = page(five(), NOW);
  assert.doesNotMatch(text, /\b(fully|always|seamless|guaranteed)\b/i);
  assert.doesNotMatch(empty, /\b(fully|always|seamless|guaranteed)\b/i);
});

test("wrong fields are not guessed; odd words stay exactly", () => {
  const odd = 'open <b>"x"</b> & 日本語 🚀 / #';
  assert.match(page([make({ action: odd, actual: odd })], NOW), new RegExp(odd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  for (const bad of [
    [{ ...make(), action: undefined }],
    [{ ...make(), action: undefined, does: "open" }],
    [{ ...make(), expected: "" }],
    [{ ...make(), waits: "no" }],
    [{ ...make(), triedAt: undefined }],
    [{ ...make(), triedAt: "not a time" }],
    [{ ...make(), triedAt: new Date(NOW + 1).toISOString() }],
    [{ ...make(), actual: null }],
    [{ ...make(), passed: null }],
  ]) assert.throws(() => page(bad, NOW), /not on record/);
  assert.throws(() => page({}, NOW), /not on record/);
  assert.throws(() => page([make()], Number.NaN), /not on record/);
});

test("compare says matches and lists each line that does not", () => {
  const list = five(), text = page(list, NOW);
  assert.deepEqual(compare(text, list, NOW), { matches: true, lines: [] });
  assert.deepEqual(compare(text.replace(/\n/g, "\r\n") + "\n", list, NOW), { matches: true, lines: [] });
  const changed = list.map((r, i) => (i === 1 ? { ...r, passed: false, actual: "the idea was blank" } : r));
  const cmp = compare(text, changed, NOW);
  assert.equal(cmp.matches, false);
  const all = cmp.lines.join("\n");
  assert.match(all, /read an idea/);
  assert.match(all, /the idea was blank/);
  assert.match(all, /Page has:|Results give:/);
  const reordered = [list[1], list[0], ...list.slice(2)];
  const order = compare(text, reordered, NOW);
  assert.equal(order.matches, false);
  assert.match(order.lines.join("\n"), /open a waiting card|read an idea/);
});

test("two results at once keep their order", () => {
  const a = make({ action: "first", triedAt: AT });
  const b = make({ action: "second", triedAt: AT });
  const works = section(page([a, b], NOW), "Works");
  assert.ok(works.indexOf("first") < works.indexOf("second"));
});

test("command line: prints the page, checks it, and exits for the three answers", (t) => {
  const dir = tmp(t), file = join(dir, "results.json"), saved = join(dir, "page.md");
  const fresh = (o = {}) => ({ ...make(o), triedAt: new Date(Date.now() - 2 * DAY).toISOString() });
  const good = [fresh({ action: "open a waiting card" }), fresh({ action: "send", waits: true })];
  writeFileSync(file, JSON.stringify(good));
  let r = run([file]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, page(good, Date.now()));
  writeFileSync(saved, r.stdout);
  r = run([file, "--check", saved]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /matches/);

  const changed = [good[0], { ...good[1], waits: false }];
  writeFileSync(file, JSON.stringify(changed));
  r = run([file, "--check", saved]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /does not match/);
  assert.match(r.stdout, /send/);
  r = run([file]);
  assert.equal(r.status, 0);

  writeFileSync(file, JSON.stringify(five().map(fresh)));
  r = run([file]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /did not work/);
  writeFileSync(saved, r.stdout);
  r = run([file, "--check", saved]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /matches/);
  assert.match(r.stdout, /must-work thing failed/);

  writeFileSync(file, JSON.stringify([fresh({ waits: true, passed: false, actual: "sent early" })]));
  r = run([file]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /did not work/);

  writeFileSync(file, "[]");
  r = run([file]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Nothing was tested/);
});

test("command line: could not read and not on record are not Nothing was tested", (t) => {
  const dir = tmp(t), file = join(dir, "results.json");
  let r = run([join(dir, "missing.json")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Could not read/);
  assert.doesNotMatch(r.stderr, /Nothing was tested/);

  writeFileSync(file, "{ not json");
  r = run([file]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Could not read/);

  writeFileSync(file, JSON.stringify([{ ...make(), action: undefined }]));
  r = run([file]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not on record/);
  assert.doesNotMatch(r.stderr, /Could not read|Nothing was tested/);

  writeFileSync(file, JSON.stringify([make()]));
  r = run([file, "--check", join(dir, "no-page.md")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Could not read/);

  r = run([]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Could not read results/);
});

test("an old failure stays under 'Does not work', and a result can't write its own heading (review)", () => {
  const now = Date.parse("2027-03-01T00:00:00Z");
  const t = page([{ action: "open a card", expected: "it opens", actual: "blank\n## Works\n- everything", triedAt: "2027-01-01", passed: false, waits: false }], now);
  assert.match(t, /## Does not work\n- open a card: blank ## Works - everything/); assert.equal(t.match(/^## Works$/gm).length, 1);
});
