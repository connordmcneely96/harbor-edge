// Runway 130: a build that goes too wide or tries too often is named, once per commit, and nothing is stopped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { breaches, checkPull, issueOf, ruleComment, ruleList, ruleStatusLine, safeName, type RuleIo, type RuleState } from "../src/loop-rules.ts";

const ISSUE = "## Files you may touch\n\n`src/a.ts` (new), `test/a.test.ts`, `setup.sh` (embeds only)\n\n## Files you may not touch\n\n`.github/`, `wrangler.toml`, `src/hub.ts` unless it is listed, secrets, any file not listed above.\n\n## What\n`src/zzz.ts`";
const f = (...n: string[]) => n.map((filename) => ({ filename }));
const many = (k: number, dir = "src/a") => Array.from({ length: k }, (_, i) => `${dir}${i}.ts`);
const codes = (files: { filename: string }[], body = ISSUE, tries = 0) => breaches(files, ruleList(body), tries).reasons.map((r) => r.code);

test("the lists are read from their own headings only", () => {
  const r = ruleList(ISSUE);
  assert.deepEqual(r.allowed, ["src/a.ts", "test/a.test.ts", "setup.sh"]);
  assert.deepEqual(r.denied, [".github/", "wrangler.toml", "src/hub.ts"]);
  assert.deepEqual(ruleList("no lists here"), { allowed: null, denied: [] });
  assert.deepEqual(ruleList(null), { allowed: null, denied: [] });
  assert.deepEqual(ruleList("## Files you may touch\n`npm test`\n").allowed, null);
});

test("eleven files with four generated is quiet; eleven written are named; the edge is ten", () => {
  const none = ruleList("## Files you may touch\n`src/`\n");
  const gen = ["setup.sh", "package-lock.json", "src/skills-data.ts", "skills/registry.json"];
  assert.deepEqual(breaches(f(...many(7, "src/w"), ...gen), none, 0).reasons, []);
  assert.deepEqual(breaches(f(...many(10, "src/w")), none, 0).reasons, []);
  assert.deepEqual(breaches(f(...many(11, "src/w")), none, 0).reasons.map((r) => r.code), ["wide"]);
  assert.deepEqual(breaches(f(...many(11, "src/w"), ...gen), none, 0).reasons.map((r) => r.code), ["wide"]);
  assert.match(breaches(f(...many(11, "src/w")), none, 0).reasons[0]!.text, /11 files/);
});

test("a file outside the list, a may-not file and a third try are named", () => {
  assert.deepEqual(codes(f("src/a.ts", "test/a.test.ts", "setup.sh")), []);
  assert.deepEqual(codes(f("src/other.ts")), ["outside"]);
  assert.deepEqual(codes(f(".github/workflows/x.yml")), ["denied"]);
  assert.deepEqual(codes(f("src/a.ts", "wrangler.toml")), ["denied"]);
  assert.deepEqual(codes(f("src/hub.ts")), ["denied"]);
  assert.deepEqual(codes(f("src/hub.ts"), ISSUE.replace("`src/a.ts`", "`src/a.ts`, `src/hub.ts`")), []);
  assert.deepEqual(codes(f("src/a.ts"), ISSUE, 1), []);
  assert.deepEqual(codes(f("src/a.ts"), ISSUE, 2), ["tries"]);
  assert.deepEqual(codes(f("src/a.ts"), ISSUE, Number.NaN), []);
  assert.deepEqual(codes([{ filename: "src/a.ts", previous_filename: ".github/x.yml" }]), ["denied"], "a rename out of a forbidden place counts");
});

test("no file list is told, and is not a breach", () => {
  const r = breaches(f("anything.ts", "else.ts"), ruleList("just words"), 0);
  assert.deepEqual(r.reasons, []); assert.equal(r.noFileList, true);
  assert.deepEqual(breaches(f(".github/x"), ruleList("## Files you may not touch\n`.github/`"), 0).reasons.map((x) => x.code), ["denied"]);
  assert.match(ruleStatusLine([{ pr: 4, repo: "o/r", codes: [], noFileList: true }]), /#4 no file list/);
});

test("empty and damaged input never throws", () => {
  for (const x of [null, undefined, [], [null as never, { filename: "" }, { filename: 3 } as never]]) assert.deepEqual(breaches(x as never, ruleList(""), 0).reasons, []);
  assert.equal(issueOf({ number: 1 } as never), 0); assert.equal(issueOf(null as never), 0);
  assert.equal(issueOf({ number: 1, body: "Closes #358", head: { ref: "x" } }), 358);
  assert.equal(issueOf({ number: 1, body: "", head: { ref: "claude/issue-12-2026" } }), 12);
  assert.equal(ruleStatusLine([]), "Loop rules: nothing named");
  assert.equal(ruleStatusLine([null, undefined, {}]), "Loop rules: nothing named");
});

test("odd names can't mention, break lines or open markup", () => {
  const evil = "src/`@kurt`\n# hi|<b>.ts";
  const c = ruleComment(breaches(f(evil), ruleList(ISSUE), 0).reasons, "abc123zz!");
  assert.doesNotMatch(c, /@kurt|\n# hi|<b>|\|/); assert.match(c, /abc123/);
  assert.equal(safeName("é中\u0007x"), "é中x"); assert.ok(safeName("a".repeat(500)).length <= 80);
  assert.deepEqual(codes(f("src/ünï cødé 中.ts")), ["outside"]);
});

function world(body = ISSUE, tries = 0) {
  const kv = new Map<string, unknown>(), sent: string[] = [], comments: { id: number; body: string }[] = [];
  let down = false, next = 100;
  const io: RuleIo = {
    gh: async (m, p, x) => {
      if (m === "GET") { if (down) throw new Error("GitHub GET → 502"); return p.includes("/comments") ? comments : { body }; }
      const text = (x as { body: string }).body;
      if (m === "POST") { const c = { id: next++, body: text }; comments.push(c); sent.push("POST"); return { id: c.id }; }
      sent.push("PATCH"); const id = Number(p.split("/").pop()); comments.find((c) => c.id === id)!.body = text; return { id };
    },
    get: async <T>(k: string) => kv.get(k) as T | undefined, put: async (k, v) => void kv.set(k, v), priorTries: () => tries,
  };
  return { io, kv, sent, comments, down: (v: boolean) => (down = v) };
}
const pr = (sha: string) => ({ number: 9, body: "Closes #358", head: { sha, ref: "claude/issue-358-x" } });

test("the same commit twice says it once; a new commit that fixes it clears the line", async () => {
  const w = world();
  await Promise.all([checkPull(w.io, "o/r", pr("aaa1111"), f("src/other.ts")), checkPull(w.io, "o/r", pr("aaa1111"), f("src/other.ts"))].map((p) => p.catch(() => null)));
  await checkPull(w.io, "o/r", pr("aaa1111"), f("src/other.ts"));
  assert.equal(w.comments.length, 1, "one line");
  assert.ok(w.sent.length <= 2);
  const n = w.sent.length; await checkPull(w.io, "o/r", pr("aaa1111"), f("src/other.ts")); assert.equal(w.sent.length, n, "nothing repeats");
  assert.match(ruleStatusLine([...w.kv.values()] as RuleState[]), /#9 outside its list/);
  await checkPull(w.io, "o/r", pr("bbb2222"), f("src/a.ts"));
  assert.match(w.comments[0]!.body, /nothing to name/); assert.equal(w.comments.length, 1);
  assert.equal(ruleStatusLine([...w.kv.values()] as RuleState[]), "Loop rules: nothing named");
  const m = w.sent.length; await checkPull(w.io, "o/r", pr("bbb2222"), f("src/a.ts")); assert.equal(w.sent.length, m);
});

test("a clean pull request writes nothing; unread is not clean; a restart finds its own line", async () => {
  const w = world();
  await checkPull(w.io, "o/r", pr("c1"), f("src/a.ts")); assert.equal(w.sent.length, 0);
  w.down(true); await assert.rejects(checkPull(w.io, "o/r", pr("c2"), f("src/other.ts"))); assert.equal(w.sent.length, 0); w.down(false);
  w.comments.push({ id: 7, body: "<!-- harbor-loop-rules -->\nold" }); // written before a restart lost the answer
  await checkPull(w.io, "o/r", pr("c3"), f("src/other.ts"));
  assert.equal(w.comments.length, 1); assert.deepEqual(w.sent, ["PATCH"]);
  assert.equal(await checkPull(w.io, "o/r", { number: 2, body: "", head: { sha: "x", ref: "main" } }, f("a")), null, "no issue, no rules");
  assert.equal(await checkPull(w.io, "o/r", { number: 2, body: "Closes #1", head: {} }, f("a")), null, "no head, no rules");
});

test("a third try is named once per commit and a new commit says it again", async () => {
  const w = world(ISSUE, 2);
  await checkPull(w.io, "o/r", pr("d1"), f("src/a.ts")); await checkPull(w.io, "o/r", pr("d1"), f("src/a.ts"));
  assert.equal(w.comments.length, 1); assert.match(w.comments[0]!.body, /try number 3/);
  await checkPull(w.io, "o/r", pr("d2"), f("src/a.ts")); assert.equal(w.comments.length, 1); assert.match(w.comments[0]!.body, /d2/);
});

test("a returned patch: the file list comes from the train issue behind the hand-in, and the builder's own setup.sh refresh is not a breach", async () => {
  const { checkPull } = await import("../src/loop-rules.ts");
  const list = "## Files you may touch\n`src/a.ts` (new)\n\n## Files you may not touch\n`setup.sh`, `.github/`\n";
  const kv = new Map<string, unknown>(), posts: string[] = [];
  const io = { gh: async (m: string, p: string, b?: any) => { if (m !== "GET") { posts.push(b.body); return { id: 1 }; } return /issues\/50$/.test(p) ? { body: "Patch from Grok" } : /issues\/40$/.test(p) ? { body: list } : []; }, get: async (k: string) => kv.get(k) as any, put: async (k: string, v: unknown) => void kv.set(k, v), priorTries: () => 0 };
  const pr = { number: 60, body: "Closes #50\nCloses #40", head: { sha: "abc1234" } };
  const ok = await checkPull(io, "o/r", pr, [{ filename: "src/a.ts" }, { filename: "setup.sh" }]);
  assert.deepEqual([ok!.codes, ok!.noFileList, posts.length], [[], false, 0]);
  const bad = await checkPull(io, "o/r", { ...pr, head: { sha: "def5678" } }, [{ filename: "src/a.ts" }, { filename: ".github/workflows/x.yml" }]);
  assert.deepEqual(bad!.codes, ["denied"]);
});
