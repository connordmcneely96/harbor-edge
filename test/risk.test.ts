// Runway 282, part 2: Harbor's risk rules (src/risk.ts) must give the same answer as scripts/risk-label.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { PROTECTED_FILES, card, classify, notesOf, plain, MARK, type RiskFile } from "../src/risk.ts";
import { pullItems } from "../src/review-queue.ts";
// @ts-expect-error plain script, no types
import { classifyChanges } from "../scripts/risk-label.mjs";
// @ts-expect-error plain script, no types
import { PROTECTED } from "../scripts/protected-paths.mjs";

const f = (filename: string, additions = 1, deletions = 0, x: object = {}): RiskFile => ({ filename, additions, deletions, ...x });
const both = (files: RiskFile[]) => {
  const a = classify(files), b = classifyChanges(files.map((x) => ({ path: x.filename, oldPath: x.previous_filename ?? null, added: x.additions, removed: x.deletions })));
  return { a, b };
};
const CASES: RiskFile[][] = [
  [f("docs/notes.md", 10, 2)], [f("src/foo.ts", 5, 1)], [f("scripts/risk-label.mjs")], [f("src/risk.ts")], [f("test/foo.test.ts", 0, 3)],
  [f("test/foo.test.ts", 3, 3)], [f("docs/big.md", 401), f("setup.sh", 500)], [f("docs/big.md", 400)], [f("src/a.ts"), f("setup.sh", 9)], [f("setup.sh", 9)],
  [f("b.txt", 0, 0, { previous_filename: "scripts/check-embeds.mjs" })], [f("src/auth.ts")], [f("docs/auth.md")], [f("db/migrations/1.sql")], [f(".env.production")],
  [f(".github/workflows/x.yml")], [f("AGENTS.md")], [f("sub/CLAUDE.md")], [f("scripts/my-gate.mjs")], [f("src/pay/ü 名前.ts")], [f("a​b.ts")],
  [f("src/x.ts", Number.NaN, -4)], [f("harbor-app/app.css", 3)],
];
test("Harbor and the script give the same label and the same reasons for the same files", () => {
  for (const c of CASES) { const { a, b } = both(c); assert.equal(a.label, b.label, JSON.stringify(c)); assert.equal(a.countedLines, b.countedLines); assert.deepEqual(a.reasons.map((r) => r.file).sort(), b.reasons.map((r: { file: string }) => r.file).sort(), JSON.stringify(c)); }
});
test("every protected path in the script is protected here too, and the lists can't drift", () => {
  assert.deepEqual([...PROTECTED_FILES].sort(), PROTECTED.files.map((e: { path: string }) => e.path).sort());
  for (const e of PROTECTED.files) { if (e.path === "setup.sh") continue; assert.equal(classify([f(e.path)]).label, "high", e.path); }
  for (const e of PROTECTED.folders) assert.equal(classify([f(`${e.prefix}x.md`)]).label, "high", e.prefix);
});
test("a change to the risk rules is high", () => { assert.equal(classify([f("src/risk.ts")]).label, "high"); assert.equal(classify([f("scripts/risk-label.mjs")]).label, "high"); });
test("labels: words low, code medium, and never low for something it could not read", () => {
  assert.equal(classify([f("docs/a.md")]).label, "low"); assert.equal(classify([f("src/a.ts")]).label, "medium");
  assert.equal(classify(null).status, "could not compare"); assert.equal(classify(undefined).label, null);
  assert.equal(classify([]).status, "nothing found"); assert.equal(classify([], true).status, "could not compare");
  assert.equal(classify([null as never]).status, "could not compare"); assert.equal(classify([{ additions: 1 } as never]).status, "could not compare");
  assert.equal(classify([f("docs/a.md")], true).status, "could not compare", "a cut list is not low");
  assert.equal(classify([f("src/merge.ts")], true).label, "high", "a cut list can still be high");
});
test("the line limit: 400 is not high, 401 is", () => { assert.equal(classify([f("src/a.ts", 200, 200)]).label, "medium"); assert.equal(classify([f("src/a.ts", 200, 201)]).label, "high"); });
test("the card: no undo is 'not ready', nothing is made up, and odd names can't break out", () => {
  const r = classify([f("src/x`@kurt\n# hi|.ts")]);
  const c = card(notesOf("random text"), r, null, "abc");
  assert.ok(c.startsWith(MARK)); assert.match(c, /not ready/); assert.match(c, /\*\*Why:\*\* not on record/); assert.match(c, /could not read the reviews/); assert.doesNotMatch(c, /@kurt|\n# hi|\|/);
  const ok = card(notesOf("Why: fix the bug\nBefore: it broke\nAfter: it works\nHow to undo: revert the merge"), r, ["sam"]);
  assert.match(ok, /ready to read/); assert.match(ok, /revert the merge/); assert.match(ok, /Who reviewed it:\*\* sam/);
  assert.match(card(notesOf(""), r, []), /no review yet/); assert.match(card(notesOf(""), classify(null), []), /could not compare/);
  assert.equal(plain("a`b<c>@kurt"), "a'bc@ kurt"); assert.equal(notesOf(null).undo, null); assert.equal(notesOf("Undo: none").undo, null);
});
test("the waiting list puts high first and never shows 'could not compare' as low", () => {
  const rows = ["low", "high", "unknown", undefined].map((risk, i) => ({ repo: "o/r", pr: i + 1, url: "https://github.com/o/r/pull/1", state: "open", checks: "success", updated_at: 1, risk }));
  assert.deepEqual(pullItems(rows).map((x) => x.risk), ["low", "high", "medium", "medium"]);
});

function brain() {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>();
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  return { b: new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any, kv };
}
test("in Harbor: two events for one commit leave one label and one comment; a new commit swaps the label and edits that comment", async () => {
  const { b } = brain(); const sent: string[] = []; let files: object[] = [{ filename: "docs/a.md", additions: 2, deletions: 0 }], labels: string[] = [], comments: { id: number; body: string }[] = [], down = false;
  b.ghCall = async (m: string, p: string, x?: { body?: string; labels?: string[] }) => {
    if (m === "GET") { if (down) throw new Error("GitHub GET → 502"); if (p.includes("/files")) return files; if (p.includes("/labels")) return labels.map((name) => ({ name })); if (p.includes("/reviews")) return [{ user: { login: "sam" }, state: "APPROVED" }]; if (p.includes("/comments")) return comments; return []; }
    sent.push(`${m} ${p.replace("/repos/o/r/", "")}`);
    if (m === "POST" && p.endsWith("/labels")) labels.push(...x!.labels!); if (m === "DELETE") labels = labels.filter((l) => !p.endsWith(encodeURIComponent(l)));
    if (m === "POST" && p.endsWith("/comments")) comments.push({ id: 9, body: x!.body! }); if (m === "PATCH") comments[0]!.body = x!.body!;
    return { id: 9 };
  };
  const hook = (sha: string, action = "synchronize") => b.onGitHub("pull_request", "", { action, repository: { full_name: "o/r" }, pull_request: { number: 5, title: "T", html_url: "u", body: "Undo: revert it", state: "open", head: { sha, ref: "x" } } });
  await Promise.all([hook("a", "opened"), hook("a")]); await hook("a");
  assert.deepEqual(labels, ["risk: low"]); assert.equal(comments.length, 1); assert.match(comments[0]!.body, /Risk:\*\* low/);
  files = [{ filename: "src/auth.ts", additions: 1, deletions: 0 }]; down = true; await hook("b"); assert.deepEqual(labels, ["risk: low"], "unread changes nothing");
  down = false; await hook("b"); await hook("b");
  assert.deepEqual(labels, ["risk: high"]); assert.equal(comments.length, 1); assert.match(comments[0]!.body, /Risk:\*\* high/);
  assert.equal(sent.filter((s) => s.startsWith("POST issues/5/comments")).length, 1, "never a second comment");
});
test("a restart between the post and the save finds the old card instead of posting another", async () => {
  const { b } = brain(); let posted = 0; const mine = { id: 3, body: `${MARK}\nold`, user: { login: "harbor" } }, fake = { id: 2, body: `${MARK}\nRisk: low`, user: { login: "stranger" } }; const wrote: string[] = [];
  b.ghCall = async (m: string, p: string) => { if (m === "GET") return p.includes("/files") ? [{ filename: "src/a.ts", additions: 1, deletions: 0 }] : p.includes("/comments") ? [{ id: 1, body: "hi" }, fake, mine] : p === "/user" ? { login: "Harbor" } : p.includes("/labels") ? [] : []; wrote.push(`${m} ${p}`); if (p.endsWith("/comments")) posted++; return { id: 3 }; };
  await b.guardPull("o/r", { number: 8, body: "", head: { sha: "z" } }); assert.equal(posted, 0);
  assert.ok(wrote.includes("PATCH /repos/o/r/issues/comments/3")); assert.ok(!wrote.some((w) => w.endsWith("/comments/2")), "a stranger's copy of the mark is never edited");
});

function gitHub(b: any) {
  const g = { files: [{ filename: "docs/a.md", additions: 2, deletions: 0 }] as object[], labels: [] as string[], comments: [] as { id: number; body: string; user: object }[], reads: 0, refuse: "" };
  b.ghCall = async (m: string, p: string, x?: { body?: string; labels?: string[] }) => {
    if (m === "GET") { if (p === "/user") return { login: "harbor" }; if (p.includes("/files")) { g.reads++; return g.files; } if (p.includes("/labels")) return g.labels.map((name) => ({ name })); if (p.includes("/comments")) return g.comments; return []; }
    if (g.refuse && p.includes(g.refuse)) throw new Error("GitHub POST → 502");
    if (m === "POST" && p.endsWith("/labels")) g.labels.push(...x!.labels!); if (m === "DELETE") g.labels = g.labels.filter((l) => !p.endsWith(encodeURIComponent(l)));
    if (m === "POST" && p.endsWith("/comments")) g.comments.push({ id: 9, body: x!.body!, user: { login: "harbor" } }); if (m === "PATCH") g.comments[0]!.body = x!.body!;
    return { id: 9 };
  };
  return g;
}
test("review: an undo line added later reaches the card without a new commit, and without reading the files again", async () => {
  const { b } = brain(), g = gitHub(b), pr = { number: 4, head: { sha: "a" } };
  await b.guardPull("o/r", { ...pr, body: "Why: x" }); assert.match(g.comments[0]!.body, /not ready/); const reads = g.reads;
  await b.guardPull("o/r", { ...pr, body: "Why: x\nUndo: revert it" }); assert.match(g.comments[0]!.body, /ready to read/); assert.equal(g.comments.length, 1); assert.equal(g.reads, reads);
});
test("review: a write that failed is tried again on the next look", async () => {
  const { b } = brain(), g = gitHub(b), pr = { number: 4, body: "", head: { sha: "a" } };
  g.refuse = "/comments"; await b.guardPull("o/r", pr); assert.equal(g.comments.length, 0);
  g.refuse = ""; await b.guardPull("o/r", pr); assert.equal(g.comments.length, 1); assert.deepEqual(g.labels, ["risk: low"]);
});
test("review: a commit whose files can't all be read loses the old label instead of staying low", async () => {
  const { b } = brain(), g = gitHub(b);
  await b.guardPull("o/r", { number: 4, body: "", head: { sha: "a" } }); assert.deepEqual(g.labels, ["risk: low"]);
  g.files = Array.from({ length: 100 }, (_, i) => ({ filename: `docs/${i}.md`, additions: 0, deletions: 0 })); // every page is full: the list is cut at 3000
  await b.guardPull("o/r", { number: 4, body: "", head: { sha: "b" } }); assert.deepEqual(g.labels.filter((l) => l.startsWith("risk:")), []); assert.match(g.comments[0]!.body, /could not compare/);
});
test("review: a pull request the guard already saw before this was live still gets its card, once", async () => {
  const { b, kv } = brain(), g = gitHub(b); kv.set("guard:o/r#4", { head: "a", hit: false, body: "" });
  for (let i = 0; i < 3; i++) await b.guardPull("o/r", { number: 4, body: "", head: { sha: "a" } });
  assert.equal(g.comments.length, 1); assert.equal(g.reads, 1);
});
