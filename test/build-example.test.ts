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

// ── Part 2: keeping them ──────────────────────────────────────────────────────────────────────────────────────────────
import { exampleName, exampleStore, examplesAnswer, faultsOf, keepExample, MAX_BYTES, type ExampleStore, type KeepInput } from "../src/build-example.ts";

const memory = (): ExampleStore & { files: Map<string, string> } => {
  const files = new Map<string, string>();
  return { files, put: async (n, t) => (files.has(n) ? "exists" : (files.set(n, t), "stored")), get: async (n) => files.get(n) ?? null, list: async () => [...files.keys()] };
};
const input = (o: Partial<KeepInput> = {}): KeepInput => ({ repo: "o/r", pr: 7, merged: true, repoPublic: true, issue: 5, prBody: "## Review\n- renamed x\n\nReview by: person: Ada\nPatch by: model: DeepSeek V4.1 Flash", headSha: "head", mergeSha: null, ...o });
const world = (o: { labels?: string[]; files?: unknown; body?: string } = {}) => async (path: string): Promise<unknown> => {
  if (path.includes("/issues/")) return { body: o.body ?? "**Goal:** x\nOrder by: person: Connor", labels: (o.labels ?? ["train"]).map((name) => ({ name })) };
  if (path.includes("/commits?")) return [{ sha: "abc" }];
  if (path.includes("/commits/")) return { files: [{ filename: "src/a.ts", patch: "+1" }] };
  return o.files ?? [{ filename: "src/a.ts", patch: "+2" }];
};

describe("keeping an example", () => {
  test("a free model with a person's review is kept and may train", async () => {
    const s = memory();
    const k = await keepExample(input(), world(), s);
    assert.deepEqual(k, { kind: "kept", may: true });
    assert.equal(s.files.size, 1);
  });
  test("an engine label is the patch writer: Claude is kept, may not train, with the reason", async () => {
    const s = memory();
    const k = await keepExample(input({ prBody: "Review by: model: Claude" }), world({ labels: ["train", "engine:claude"] }), s);
    assert.deepEqual(k, { kind: "kept", may: false });
    const why = mayTrain(JSON.parse([...s.files.values()][0]!)).reasons.join("|");
    assert.match(why, /closed model/);
  });
  test("a private or unknown repo keeps nothing", async () => {
    const s = memory();
    assert.deepEqual(await keepExample(input({ repoPublic: false }), world(), s), { kind: "skipped", why: "the repo is not public" });
    assert.match((await keepExample(input({ repoPublic: null }), world(), s) as { why: string }).why, /not on record/);
    assert.equal(s.files.size, 0);
  });
  test("the same event twice, or at once, is one file", async () => {
    const s = memory();
    const both = await Promise.all([keepExample(input(), world(), s), keepExample(input(), world(), s)]);
    assert.equal(s.files.size, 1);
    assert.equal(both.filter((b) => b.kind === "exists").length + both.filter((b) => b.kind === "kept").length, 2);
    assert.equal((await keepExample(input(), world(), s)).kind, "exists");
  });
  test("not a train order, or no order, is a reason", async () => {
    const s = memory();
    assert.deepEqual(await keepExample(input(), world({ labels: ["bug"] }), s), { kind: "skipped", why: "not a train order" });
    assert.match((await keepExample(input({ issue: 0 }), world(), s) as { why: string }).why, /no order/);
  });
  test("a refused pull request is kept as refused; unknown writers are not on record", async () => {
    const s = memory();
    await keepExample(input({ merged: false, prBody: null }), world({ body: "plain order" }), s);
    const r = JSON.parse([...s.files.values()][0]!);
    assert.equal(r.verdict, "refused");
    assert.deepEqual(r.by, { order: "not on record", patch: "not on record", review: "not on record" });
    assert.equal(mayTrain(r).yes, false);
  });
  test("over 400 KB is refused with the reason, and nothing is stored", async () => {
    const s = memory();
    const big = [{ filename: "a", patch: "ab ".repeat(MAX_BYTES / 3) }];
    const k = await keepExample(input(), world({ files: big }), s);
    assert.equal(k.kind, "skipped");
    assert.match((k as { why: string }).why, /larger than 400 KB/);
    assert.equal(s.files.size, 0);
  });
  test("a lost answer is retried, a plain no is a reason, and nothing is half written", async () => {
    const s = memory();
    const lost = async (p: string) => { if (p.includes("/files")) throw new Error("GitHub GET x → 502 bad"); return world()(p); };
    assert.equal((await keepExample(input(), lost, s)).kind, "retry");
    const no = async (p: string) => { if (p.includes("/files")) throw new Error("GitHub GET x → 404 gone"); return world()(p); };
    assert.equal((await keepExample(input(), no, s)).kind, "skipped");
    const slow: ExampleStore = { ...s, put: async () => { throw new (await import("../src/room-record.ts")).StoreError("no answer", "HTTP 500"); } };
    assert.equal((await keepExample(input(), world(), slow)).kind, "retry");
    assert.equal(s.files.size, 0);
  });
  test("empty and odd input never throws", async () => {
    const s = memory();
    assert.equal((await keepExample(input({ repo: "" }), world(), s)).kind, "skipped");
    assert.equal((await keepExample(input({ pr: 0 }), world(), s)).kind, "skipped");
    assert.equal((await keepExample(input(), async () => [], s)).kind, "skipped");
    assert.equal(exampleName("Ö/ré po", 3), null);
    assert.match(exampleName("Ö/r..é", 3)!, /^[a-z0-9-]+-pr3\.json$/);
    assert.notEqual(exampleName("a/b-c", 1), exampleName("a-b/c", 1));
  });
  test("in a stack only this one's own change is kept, and its own first commit (review)", async () => {
    const s = memory(), asked: string[] = [];
    const gh = async (p: string): Promise<unknown> => {
      asked.push(p);
      if (p.includes("/issues/")) return { body: "x", labels: [{ name: "train" }, { name: "engine:claude" }] };
      if (p.endsWith("/commits/merge")) return { parents: [{ sha: "main0" }, { sha: "head" }], files: [{ filename: "src/mine.ts", patch: "+after" }, { filename: "setup.sh", patch: "+copy" }] };
      if (p.includes("/compare/main0...head")) return { commits: [{ sha: "join", parents: [{}, {}] }, { sha: "mine", parents: [{}] }] };
      if (p.endsWith("/commits/mine")) return { files: [{ filename: "src/mine.ts", patch: "+before" }] };
      throw new Error("not asked for: " + p);
    };
    assert.equal((await keepExample(input({ mergeSha: "merge" }), gh, s)).kind, "kept");
    const r = JSON.parse([...s.files.values()][0]!);
    assert.deepEqual(r.patch, { "src/mine.ts": "+before" }); assert.deepEqual(r.review, { "src/mine.ts": "+after" });
  });
  test("who tapped merge is never written down as who reviewed; the free builder's line is read (review)", async () => {
    const s = memory();
    await keepExample(input({ prBody: "Built by the free builder (DeepSeek V4.1 Flash, run 5). Reviewed and fixed by hand." }), world(), s);
    const r = JSON.parse([...s.files.values()][0]!);
    assert.equal(r.by.review, "not on record"); assert.equal(r.by.patch, "model: DeepSeek V4.1 Flash"); assert.equal(mayTrain(r).yes, false);
  });
  test("the limit is the edge: the largest that fits is kept, one more space is not", async () => {
    const run = async (len: number) => {
      const s = memory();
      const k = await keepExample(input(), world({ files: [{ filename: "f", patch: "ab ".repeat(100000) + " ".repeat(len) }] }), s);
      return { k, bytes: new TextEncoder().encode([...s.files.values()][0] ?? "").length };
    };
    let lo = 1, hi = MAX_BYTES; // the most padding that still fits
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if ((await run(mid)).k.kind === "kept") lo = mid; else hi = mid - 1; }
    const fits = await run(lo), over = await run(lo + 1);
    assert.equal(fits.k.kind, "kept");
    assert.ok(fits.bytes <= MAX_BYTES && fits.bytes === MAX_BYTES, `kept size ${fits.bytes}`);
    assert.equal(over.k.kind, "skipped");
  });
  test("faultsOf reads the bullets under a review heading only", () => {
    assert.deepEqual(faultsOf("## Changed\n- a\n### What review changed\n- b\n* c\n## Next\n- d"), ["b", "c"]);
    assert.equal(faultsOf("no headings"), null);
    assert.equal(faultsOf(undefined), null);
    assert.deepEqual(faultsOf("## Review\nnothing"), []);
  });
});

describe("the bucket and the count", () => {
  const env = { BLOBS_S3_BUCKET: "b", BLOBS_S3_ENDPOINT: "https://x.example", BLOBS_S3_ACCESS_KEY_ID: "k", BLOBS_S3_SECRET_ACCESS_KEY: "s" };
  test("a second put is refused by the bucket with If-None-Match and reads as exists", async () => {
    const seen: Request[] = [];
    const have = new Set<string>();
    const send = async (r: Request) => { seen.push(r); if (have.has(r.url)) return new Response("", { status: 412 }); have.add(r.url); return new Response("", { status: 200 }); };
    const st = exampleStore(env, send);
    assert.equal(await st.put("a.json", "{}"), "stored");
    assert.equal(await st.put("a.json", "{}"), "exists");
    assert.equal(seen[0]!.headers.get("if-none-match"), "*");
    assert.match(seen[0]!.url, /\/b\/build-examples\/a\.json$/);
  });
  test("no settings is 'not set up', a 403 is refused, a dropped call is no answer", async () => {
    assert.throws(() => exampleStore({}), /not set up/);
    await assert.rejects(exampleStore(env, async () => new Response("", { status: 403 })).get("a"), /refused/);
    await assert.rejects(exampleStore(env, async () => { throw new Error("x"); }).get("a"), /no answer/);
  });
  test("examples: counts and reasons, and three different answers for nothing, could not read and empty", async () => {
    const s = memory();
    await keepExample(input(), world(), s);
    await keepExample(input({ pr: 8, prBody: "Review by: model: Claude" }), world({ labels: ["train", "engine:claude"] }), s);
    const text = await examplesAnswer(() => s, 1, 0);
    assert.match(text, /^2 kept · 1 may train · 1 may not · 1 waiting/);
    assert.match(text, /closed model/);
    assert.ok(!text.includes("Goal"), "counts only, no text");
    assert.match(await examplesAnswer(() => memory(), 0, 0), /^Nothing found/);
    assert.match(await examplesAnswer(() => { throw new Error("not set up"); }, 0, 0), /^Could not read/);
    s.files.set("bad.json", "{oops");
    assert.match(await examplesAnswer(() => s, 0, 0), /1 could not be read/);
  });
});
