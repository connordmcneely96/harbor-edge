// Runway 317: one clean example record per order, and whether it may train a model of our own.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { example, lines, mayTrain } from "../src/build-example.ts";

const safe = "const s = `<b>[x]</b>`;\n";
const patch = { "src/a.ts": "export const a = 1;\n" };
const reviewed = { "src/a.ts": "export const a = 2;\n" };
const review = (over: object = {}) => ({ files: reviewed, faults: ["a fault"], ...over });
const by = (over: object = {}) => ({ order: "person: Connor", patch: "model: DeepSeek V4.1 Flash", review: "person: Connor", repoPublic: true, ...over });
const make = (o: { patch?: unknown; review?: unknown; verdict?: unknown; by?: unknown } = {}) => {
  const r = example("**Goal:** x", o.patch ?? patch, o.review ?? review(), o.verdict ?? "used", o.by ?? by());
  assert.equal(r.ok, true);
  return r.ok ? r.record : (null as never);
};

describe("one example record", () => {
  test("keeps the order, both sets of files, faults, verdict and writers", () => {
    const order = "**Goal:** x\n\nUse `a` and [b](http://e) unchanged.\n";
    const r = example(order, { "src/a.ts": safe }, review({ faults: ["wrong name", "missed test"] }), "fixed", by());
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.record.order, order);
    assert.deepEqual(r.record.patch, { "src/a.ts": safe });
    assert.deepEqual(r.record.review, reviewed);
    assert.deepEqual(r.record.faults, ["wrong name", "missed test"]);
    assert.equal(r.record.verdict, "fixed");
    assert.deepEqual(r.record.by, { order: "person: Connor", patch: "model: DeepSeek V4.1 Flash", review: "person: Connor" });
    assert.equal(r.record.repoPublic, true);
  });

  test("a file with brackets and backticks comes out unchanged", () => {
    const rec = make({ patch: { "src/a.ts": safe }, review: review({ files: { "src/a.ts": safe } }) });
    assert.equal(rec.patch["src/a.ts"], safe);
    assert.equal(rec.review["src/a.ts"], safe);
  });

  test("a missing writer is kept as not on record, never guessed", () => {
    const rec = make({ by: { order: "person: Connor", patch: "model: DeepSeek V4.1 Flash", repoPublic: true } });
    assert.equal(rec.by.review, "not on record");
    const m = mayTrain(rec);
    assert.equal(m.yes, false);
    assert.match(m.reasons.join(" | "), /review: writer is not on record/);
  });
});

describe("mayTrain", () => {
  test("a Claude review may not train and says why", () => {
    for (const name of ["Claude Opus 5.6", "model: claude-opus-5-6", " CLAUDE ", "person: Connor, with Claude"]) {
      const m = mayTrain(make({ by: by({ review: name }) }));
      assert.equal(m.yes, false, name);
      assert.match(m.reasons.join(" | "), /review was written by a closed model/);
    }
  });

  test("DeepSeek and a person may train; an open model such as Gemma may too", () => {
    const a = mayTrain(make());
    assert.deepEqual(a, { yes: true, reasons: [] });
    const b = mayTrain(make({ by: by({ order: "model: Gemma 3", patch: "model: gpt-oss-120b", review: "person: Connor" }) }));
    assert.deepEqual(b, { yes: true, reasons: [] });
  });

  test("a closed maker in any part, and a private repo, give every reason", () => {
    const m = mayTrain(make({ by: { order: "GPT-5", patch: "Grok Bot", review: "Gemini", repoPublic: false } }));
    assert.equal(m.yes, false);
    const all = m.reasons.join(" | ");
    assert.match(all, /order was written by a closed model: GPT-5/);
    assert.match(all, /patch was written by a closed model: Grok Bot/);
    assert.match(all, /review was written by a closed model: Gemini/);
    assert.match(all, /repo is not public/);
  });

  test("not on record is no; a record that could not be read is a different answer", () => {
    assert.match(mayTrain(null).reasons.join(" "), /record could not be read/);
    const noRepo = make({ by: { order: "person: Connor", patch: "model: DeepSeek V4.1 Flash", review: "person: Connor" } });
    assert.match(mayTrain(noRepo).reasons.join(" "), /whether the repo is public is not on record/);
    const missing = make({ by: by({ order: "" }) });
    assert.match(mayTrain(missing).reasons.join(" "), /order: writer is not on record/);
  });

  test("closed names in any spelling are a no, and a name nobody knows is never a yes", () => {
    for (const review of ["ChatGPT", "gpt5", "gpt_4", "model: Opus 5.6", "GROK4", "CLAUDE-OPUS-5-6", "model: ＣＬＡＵＤＥ"]) {
      assert.match(mayTrain(make({ by: by({ review }) })).reasons.join(" "), /closed model/, review);
    }
    assert.match(mayTrain(make({ by: by({ review: "model: Zebra 9" }) })).reasons.join(" "), /not known to be open/);
    assert.match(mayTrain(make({ by: by({ review: "Grammy" }) })).reasons.join(" "), /doesn't say if a person or a model/);
    assert.equal(mayTrain(make({ by: by({ review: "person: Grammy" }) })).yes, true);
  });
});

describe("keys", () => {
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  test("a one-line order or fault has a key taken out by scrub", () => {
    const r = example(`fix ${token} now`, patch, review({ faults: [`saw ${token}`] }), "used", by());
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.doesNotMatch(r.record.order, /ghp_/);
    assert.match(r.record.order, /\(hidden\)/);
    assert.doesNotMatch(r.record.faults[0]!, /ghp_/);
  });

  test("a file holding a key refuses the record and names the file", () => {
    const a = example("x", { "src/bad.ts": `const k = "${token}";\n` }, review(), "used", by());
    assert.equal(a.ok, false);
    if (!a.ok) assert.match(a.why, /src\/bad\.ts/);
    const b = example("x", patch, review({ files: { "lib/dirty.js": `token = "${token}"` } }), "used", by());
    assert.equal(b.ok, false);
    if (!b.ok) assert.match(b.why, /lib\/dirty\.js/);
  });
});

describe("lines", () => {
  test("empty is no examples yet; unreadable input is not empty", () => {
    assert.equal(lines([]), "no examples yet");
    assert.match(lines(null), /Could not read/);
    assert.match(lines("x"), /Could not read/);
  });

  test("one JSON line each, then a count with every reason", () => {
    const good = make();
    const bad = make({ by: by({ review: "Claude" }) });
    const out = lines([good, bad]).split("\n");
    assert.equal(out.length, 3);
    assert.deepEqual(JSON.parse(out[0]!), good);
    assert.deepEqual(JSON.parse(out[1]!), bad);
    assert.match(out[2]!, /2 examples · 1 may train · 1 may not/);
    assert.match(out[2]!, /#2 review was written by a closed model: Claude/);
  });
});

describe("bad input never becomes a guess", () => {
  test("wrong or missing fields are 'could not read'", () => {
    for (const r of [
      example(undefined, patch, review(), "used", by()),
      example("x", patch, review(), "maybe", by()),
      example("x", [], review(), "used", by()),
      example("x", patch, null, "used", by()),
      example("x", patch, review({ faults: "one" }), "used", by()),
      example("x", patch, review({ faults: [3] }), "used", by()),
      example("x", patch, review(), "used", { ...by(), order: 5 }),
      example("x", patch, review(), "used", { ...by(), repoPublic: "yes" }),
      example("x", patch, review(), "used", "Connor"),
    ]) {
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.why, /could not read/);
    }
  });

  test("an unreadable hand-made record may not train", () => {
    assert.equal(mayTrain([]).yes, false);
    assert.match(mayTrain({ by: "Claude", repoPublic: true }).reasons.join(" "), /could not be read/);
    assert.match(mayTrain({ by: { order: 5, patch: "DeepSeek", review: "Connor" }, repoPublic: true }).reasons.join(" "), /order: writer could not be read/);
    assert.match(mayTrain({ by: { order: "person: Connor", patch: "model: DeepSeek V4.1 Flash", review: "person: Connor" }, repoPublic: "yes" }).reasons.join(" "), /could not be read/);
  });
});
